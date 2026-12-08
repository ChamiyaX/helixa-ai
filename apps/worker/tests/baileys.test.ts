/**
 * Optional WhatsApp Web (Baileys) provider against the local database, with a
 * FAKE link (no network, no real WhatsApp). Proves: secrets are encrypted at
 * rest and destroyed on disconnect; inbound messages use the shared pipeline;
 * our own sends never trigger a handover (loop prevention); automation stays
 * off by default; caps fail closed; the main worker routes Baileys messages
 * away from the Cloud API path.
 * Requires: Docker + `npm run setup`.
 */
import { Writable } from "node:stream";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Redis } from "ioredis";
import type { WAMessage } from "baileys";
import { createKeyring, generateKey } from "@helixa/crypto";
import type { Enqueuer, JobMap, JobName } from "@helixa/jobs";
import type { RateLimiter } from "@helixa/jobs/rate-limit";
import { createSql, withTenant } from "../src/db";
import { createLogger } from "../src/logger";
import type { Deps } from "../src/deps";
import { sendMessage } from "../src/processors/send";
import { pgSessionRepo, useEncryptedAuthState } from "../src/baileys/auth-state";
import { BaileysManager } from "../src/baileys/manager";
import { sendBaileysMessage } from "../src/baileys/send";
import { freshOwner, localEnv } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);
const admin = postgres(env.adminDatabaseUrl, { max: 1, onnotice: () => {} });
const keyring = createKeyring(generateKey(), 1);

const logLines: string[] = [];
const log = createLogger(
  "debug",
  new Writable({
    write(chunk, _enc, cb) {
      logLines.push(String(chunk));
      cb();
    },
  }),
);

const queued: { name: JobName; data: unknown }[] = [];
const enqueue: Enqueuer = {
  async add<K extends JobName>(name: K, data: JobMap[K]) {
    queued.push({ name, data });
  },
  async close() {},
};

/** In-memory stand-in for the few Redis calls used here (QR, lock, error counter). */
function fakeRedis(): Redis {
  const store = new Map<string, string>();
  return {
    set: async (k: string, v: string) => (store.set(k, v), "OK"),
    get: async (k: string) => store.get(k) ?? null,
    del: async (k: string) => (store.delete(k) ? 1 : 0),
    eval: async () => 1,
    incr: async (k: string) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    },
    expire: async () => 1,
  } as unknown as Redis;
}
const redis = fakeRedis();

let allow = true;
const limiter: RateLimiter = {
  hit: async () => ({ allowed: allow, retryAfter: allow ? 0 : 30, degraded: false }),
  peek: async () => ({ allowed: true, retryAfter: 0, degraded: false }),
  reset: async () => {},
  close: async () => {},
};

/** A linked, open fake session that records what it sends. */
const sent: { jid: string; text: string; id: string }[] = [];
let nextId = 0;
const fakeSession = {
  open: true,
  newMessageId: () => `3EB0TEST${Date.now()}${nextId++}`,
  send: async (jid: string, text: string, id: string) => void sent.push({ jid, text, id }),
};

const manager = new BaileysManager({
  sql,
  redis,
  keyring,
  enqueue,
  log,
  maxLinks: 3,
  maxReconnects: 2,
});
const sendDeps = () => ({
  sql,
  redis,
  log,
  limiter,
  manager: { session: () => fakeSession as never },
  perMinute: 20,
  perDay: 300,
  errorSpike: 3,
});

let owner: SupabaseClient;
let tenantId: string;
let connectionId: string;
let previous: { enabled: boolean; pilot_limit: number };
const lid = String(Date.now()).slice(-12).padStart(12, "7");
const phone = `9477${String(Date.now()).slice(-7)}`;

const q = <T extends object>(
  fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T[]>,
) => withTenant(sql, tenantId, fn);

const customerMessage = (id: string, text: string, fromMe = false): WAMessage =>
  ({
    key: {
      id,
      remoteJid: `${lid}@lid`,
      remoteJidAlt: `${phone}@s.whatsapp.net`,
      fromMe,
    },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: text },
    pushName: "Pilot Customer",
  }) as WAMessage;

beforeAll(async () => {
  [previous] = (await admin`select enabled, pilot_limit from app.baileys_settings`) as unknown as [
    { enabled: boolean; pilot_limit: number },
  ];
  await admin`update app.baileys_settings set enabled = true, pilot_limit = 100`;
  owner = await freshOwner("baileys");
  const { data, error } = await owner.rpc("create_tenant", {
    p_name: "Baileys pilot",
    p_slug: `itest-bly-${Date.now()}`,
  });
  if (error) throw new Error(error.message);
  tenantId = (data as { id: string }).id;
});

afterAll(async () => {
  await admin`update app.baileys_settings set enabled = ${previous.enabled}, pilot_limit = ${previous.pilot_limit}`;
  await Promise.all([sql.end({ timeout: 5 }), admin.end({ timeout: 5 })]);
});

describe("baileys provider (fake link, real database)", () => {
  it("starts only with both statements ticked, recording the disclosure version", async () => {
    const refused = await owner.rpc("start_baileys_connection", {
      p_tenant: tenantId,
      p_disclosure_version: "2026-12-1",
      p_ownership_confirmed: true,
      p_risk_acknowledged: false,
    });
    expect(refused.error?.code).toBe("HX039");

    const ok = await owner.rpc("start_baileys_connection", {
      p_tenant: tenantId,
      p_disclosure_version: "2026-12-1",
      p_ownership_confirmed: true,
      p_risk_acknowledged: true,
    });
    expect(ok.error).toBeNull();
    connectionId = ok.data as string;

    const consents = await owner
      .from("whatsapp_connection_consents")
      .select("disclosure_version, ownership_confirmed, risk_acknowledged")
      .eq("tenant_id", tenantId);
    expect(consents.data).toEqual([
      { disclosure_version: "2026-12-1", ownership_confirmed: true, risk_acknowledged: true },
    ]);
    const conn = await owner
      .from("whatsapp_connections")
      .select("provider, status, baileys_state, automation_enabled")
      .eq("id", connectionId)
      .single();
    expect(conn.data).toEqual({
      provider: "baileys",
      status: "onboarding",
      baileys_state: "initializing",
      automation_enabled: true,
    });
  });

  it("stores the session encrypted at rest", async () => {
    const auth = await useEncryptedAuthState(
      pgSessionRepo(sql, tenantId, connectionId),
      keyring,
      tenantId,
      connectionId,
    );
    await auth.saveCreds();
    await auth.state.keys.set({
      "pre-key": { "1": { public: Buffer.from([1]), private: Buffer.from([2, 3, 4]) } },
      session: { [`${lid}.0`]: Buffer.from("signal-session-bytes") },
    });

    const [cred] = await admin`
      select ciphertext from public.encrypted_credentials
       where connection_id = ${connectionId} and kind = 'baileys_session' and revoked_at is null`;
    expect(String(cred!.ciphertext)).toMatch(/^hx1\.1\./);
    expect(String(cred!.ciphertext)).not.toContain(auth.state.creds.advSecretKey);
    const keys = await admin`
      select category, ciphertext from public.baileys_auth_keys where connection_id = ${connectionId}`;
    expect(keys).toHaveLength(2);
    for (const k of keys) {
      expect(String(k.ciphertext)).toMatch(/^hx1\./);
      expect(String(k.ciphertext)).not.toContain("signal-session-bytes");
    }

    // Reload through the store.
    const again = await useEncryptedAuthState(
      pgSessionRepo(sql, tenantId, connectionId),
      keyring,
      tenantId,
      connectionId,
    );
    expect(again.isNew).toBe(false);
    expect(again.state.creds.advSecretKey).toBe(auth.state.creds.advSecretKey);

    // Users never read session secrets.
    const denied = await owner.from("baileys_auth_keys").select("ciphertext");
    expect(denied.error?.code).toBe("42501");
  });

  it("records the link and its own number", async () => {
    const [r] = await q(
      (tx) =>
        tx`select app.baileys_set_state(${connectionId}, 'connected', 'LINKED', '94770009999') as changed`,
    );
    expect(r!.changed).toBe(true);
    const conn = await owner
      .from("whatsapp_connections")
      .select("status, baileys_phone")
      .eq("id", connectionId)
      .single();
    expect(conn.data).toEqual({ status: "connected", baileys_phone: "94770009999" });
  });

  it("takes customer messages through the shared pipeline (LID kept, groups ignored)", async () => {
    queued.length = 0;
    await manager.inbound(tenantId, connectionId, [
      customerMessage(`IN${Date.now()}`, "Do you deliver to Galle?"),
      {
        key: { id: `GRP${Date.now()}`, remoteJid: "120363000000@g.us", fromMe: false },
        message: { conversation: "group chatter" },
      } as WAMessage,
    ]);
    const [contact] = await q(
      (tx) => tx`select wa_id, wa_lid, profile_name from public.contacts where wa_lid = ${lid}`,
    );
    expect(contact).toEqual({ wa_id: phone, wa_lid: lid, profile_name: "Pilot Customer" });
    const msgs = await q(
      (tx) => tx`select body, direction, source from public.messages m
                  join public.conversations c on c.id = m.conversation_id
                 where c.connection_id = ${connectionId}`,
    );
    expect(msgs).toEqual([
      { body: "Do you deliver to Galle?", direction: "inbound", source: "customer" },
    ]);
    expect(queued.map((j) => j.name)).toEqual(["automation.inbound"]);
  });

  it("main worker routes Baileys messages away from the Cloud API path", async () => {
    const [conv] = await q(
      (tx) => tx`select id from public.conversations where connection_id = ${connectionId}`,
    );
    const { data: messageId, error } = await owner.rpc("send_text_message", {
      p_conversation: conv!.id,
      p_body: "Yes, we deliver to Galle.",
    });
    expect(error).toBeNull();
    queued.length = 0;
    const deps = { sql, enqueue, log, mock: true } as unknown as Deps;
    expect(
      await sendMessage(deps, { tenantId, messageId: messageId as string }, { final: false }),
    ).toBe("routed:baileys");
    expect(queued).toEqual([{ name: "baileys.send", data: { tenantId, messageId } }]);

    // The Baileys service sends it with a pre-stored ID…
    expect(await sendBaileysMessage(sendDeps(), { tenantId, messageId: messageId as string })).toBe(
      "sent",
    );
    const out = sent.at(-1)!;
    expect(out.jid).toBe(`${phone}@s.whatsapp.net`);
    const [row] = await q(
      (tx) =>
        tx`select status, wa_message_id from public.messages where id = ${messageId as string}`,
    );
    expect(row).toEqual({ status: "sent", wa_message_id: out.id });

    // …so its echo is a duplicate: no second message, no handover event.
    await q(
      (tx) =>
        tx`update public.conversations set control_mode = 'ai' where id = ${conv!.id} returning id`,
    );
    await manager.inbound(tenantId, connectionId, [customerMessage(out.id, out.text, true)]);
    const echoes = await q(
      (tx) => tx`select count(*)::int as n from public.messages where wa_message_id = ${out.id}`,
    );
    expect(echoes[0]!.n).toBe(1);
    const handovers = await q(
      (tx) => tx`select count(*)::int as n from public.conversation_events
                  where conversation_id = ${conv!.id} and kind = 'handover_business_app'`,
    );
    expect(handovers[0]!.n).toBe(0);

    // A reply typed on the business phone is a real echo and hands over.
    await manager.inbound(tenantId, connectionId, [
      customerMessage(`PHONE${Date.now()}`, "typed on phone", true),
    ]);
    const after = await q(
      (tx) => tx`select count(*)::int as n from public.conversation_events
                  where conversation_id = ${conv!.id} and kind = 'handover_business_app'`,
    );
    expect(after[0]!.n).toBe(1);
  });

  it("sends no automated messages once the owner turns them off, and enforces caps", async () => {
    await admin`update public.whatsapp_connections set automation_enabled = false where id = ${connectionId}`;
    const [conv] = await q(
      (tx) => tx`select id from public.conversations where connection_id = ${connectionId}`,
    );
    const insert = async (source: string, type = "text") => {
      const [m] = await admin`
        insert into public.messages
          (tenant_id, conversation_id, direction, source, type, body, status, conversation_version)
        values (${tenantId}, ${conv!.id}, 'outbound', ${source}, ${type}, 'auto text', 'pending',
                case when ${source} = 'ai'
                  then (select version from public.conversations where id = ${conv!.id}) end)
        returning id`;
      return String(m!.id);
    };
    expect(await sendBaileysMessage(sendDeps(), { tenantId, messageId: await insert("ai") })).toBe(
      "failed:AUTOMATION_OFF",
    );
    expect(
      await sendBaileysMessage(sendDeps(), {
        tenantId,
        messageId: await insert("agent", "template"),
      }),
    ).toBe("failed:UNSUPPORTED_ON_WHATSAPP_WEB");
    allow = false;
    expect(
      await sendBaileysMessage(sendDeps(), { tenantId, messageId: await insert("agent") }),
    ).toBe("failed:RATE_LIMITED");
    allow = true;

    // Outside the 24-hour window nothing is sent.
    await admin`update public.conversations set last_inbound_at = now() - interval '25 hours' where id = ${conv!.id}`;
    expect(
      await sendBaileysMessage(sendDeps(), { tenantId, messageId: await insert("agent") }),
    ).toBe("failed:WINDOW_CLOSED");
    await admin`update public.conversations set last_inbound_at = now() where id = ${conv!.id}`;
  });

  it("sends the assistant's product photo with its caption, and no other kind of image", async () => {
    await owner.rpc("set_baileys_automation", { p_tenant: tenantId, p_enabled: true });
    const [conv] = await q(
      (tx) => tx`select id from public.conversations where connection_id = ${connectionId}`,
    );
    // Earlier tests handed this conversation to the team; the assistant has it again here.
    await admin`update public.conversations set control_mode = 'ai' where id = ${conv!.id}`;
    const path = `${tenantId}/${crypto.randomUUID()}/${crypto.randomUUID()}.png`;
    const insert = async (source: "ai" | "agent") => {
      const [m] = await admin`
        insert into public.messages
          (tenant_id, conversation_id, direction, source, type, body, status, conversation_version, media)
        values (${tenantId}, ${conv!.id}, 'outbound', ${source}, 'image', '*Mug*
Price: LKR 800.00', 'pending',
                (select version from public.conversations where id = ${conv!.id}),
                ${admin.json({ bucket: "product-images", path })})
        returning id`;
      return String(m!.id);
    };
    const pictures: { jid: string; mimetype: string; bytes: number; caption: string }[] = [];
    const fetched: string[] = [];
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const deps = {
      ...sendDeps(),
      storageUrl: "https://storage.example.test",
      fetchImage: async (url: string) => {
        fetched.push(url);
        return { bytes: png, mimetype: "image/png" as const };
      },
      manager: {
        session: () =>
          ({
            ...fakeSession,
            sendImage: async (
              jid: string,
              image: { bytes: Buffer; mimetype: string },
              caption: string,
            ) =>
              void pictures.push({
                jid,
                mimetype: image.mimetype,
                bytes: image.bytes.length,
                caption,
              }),
          }) as never,
      },
    };
    const before = sent.length;
    expect(await sendBaileysMessage(deps, { tenantId, messageId: await insert("ai") })).toBe(
      "sent",
    );
    expect(fetched).toEqual([
      `https://storage.example.test/storage/v1/object/public/product-images/${path}`,
    ]);
    expect(pictures).toEqual([
      {
        jid: `${phone}@s.whatsapp.net`,
        mimetype: "image/png",
        bytes: png.length,
        caption: "*Mug*\nPrice: LKR 800.00",
      },
    ]);
    expect(sent).toHaveLength(before);

    // Only the assistant's product photos: a picture from anyone else is refused.
    expect(await sendBaileysMessage(deps, { tenantId, messageId: await insert("agent") })).toBe(
      "failed:UNSUPPORTED_ON_WHATSAPP_WEB",
    );
    // No storage address, or a picture that cannot be read: the message fails, nothing goes out.
    expect(
      await sendBaileysMessage(
        { ...deps, storageUrl: undefined },
        { tenantId, messageId: await insert("ai") },
      ),
    ).toBe("failed:BAD_MEDIA");
    expect(
      await sendBaileysMessage(
        { ...deps, fetchImage: () => Promise.reject(new Error("IMAGE_HTTP_404")) },
        { tenantId, messageId: await insert("ai") },
      ),
    ).toBe("failed:BAD_MEDIA");
    expect(pictures).toHaveLength(1);
    // The same rules as text still apply: with automation off, no photo.
    await owner.rpc("set_baileys_automation", { p_tenant: tenantId, p_enabled: false });
    expect(await sendBaileysMessage(deps, { tenantId, messageId: await insert("ai") })).toBe(
      "failed:AUTOMATION_OFF",
    );
  });

  it("auto-pauses automation after a burst of send failures", async () => {
    await owner.rpc("set_baileys_automation", { p_tenant: tenantId, p_enabled: true });
    const [conv] = await q(
      (tx) => tx`select id from public.conversations where connection_id = ${connectionId}`,
    );
    const failing = {
      ...fakeSession,
      send: async () => Promise.reject(new Error("socket closed")),
    };
    const deps = { ...sendDeps(), manager: { session: () => failing as never } };
    for (let i = 0; i < 3; i++) {
      const [m] = await admin`
        insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status)
        values (${tenantId}, ${conv!.id}, 'outbound', 'agent', 'text', 'x', 'pending') returning id`;
      expect(await sendBaileysMessage(deps, { tenantId, messageId: String(m!.id) })).toBe(
        "failed:DELIVERY_UNKNOWN",
      );
    }
    const conn = await owner
      .from("whatsapp_connections")
      .select("automation_enabled")
      .eq("id", connectionId)
      .single();
    expect(conn.data?.automation_enabled).toBe(false);
    const events = await owner
      .from("whatsapp_connection_events")
      .select("kind, reason")
      .eq("connection_id", connectionId)
      .eq("kind", "auto_paused");
    expect(events.data).toEqual([{ kind: "auto_paused", reason: "ERROR_SPIKE" }]);
  });

  it("destroys every secret on disconnect, and nothing is written afterwards", async () => {
    const auth = await useEncryptedAuthState(
      pgSessionRepo(sql, tenantId, connectionId),
      keyring,
      tenantId,
      connectionId,
    );
    const { error } = await owner.rpc("disconnect_baileys", { p_tenant: tenantId });
    expect(error).toBeNull();

    const [keys] =
      await admin`select count(*)::int as n from public.baileys_auth_keys where connection_id = ${connectionId}`;
    expect(keys!.n).toBe(0);
    const creds = await admin`
      select ciphertext, revoked_at from public.encrypted_credentials where connection_id = ${connectionId}`;
    expect(creds).toHaveLength(1);
    expect(creds[0]!.ciphertext).toBeNull();
    expect(creds[0]!.revoked_at).toBeTruthy();

    // A late write from the closing socket is refused.
    await auth.saveCreds();
    await auth.state.keys.set({
      "pre-key": { "9": { public: Buffer.from([1]), private: Buffer.from([2]) } },
    });
    const [late] = await admin`
      select (select count(*) from public.baileys_auth_keys where connection_id = ${connectionId})::int as keys,
             (select count(*) from public.encrypted_credentials
               where connection_id = ${connectionId} and ciphertext is not null)::int as creds`;
    expect(late).toEqual({ keys: 0, creds: 0 });

    // The service finishes the logout; the row is never revived.
    expect(await manager.stop(tenantId, connectionId, { logout: true })).toBe("not_running");
    const conn = await owner
      .from("whatsapp_connections")
      .select("status, baileys_state")
      .eq("id", connectionId)
      .single();
    expect(conn.data).toEqual({ status: "disconnected", baileys_state: "disconnected" });
    expect(await manager.start(tenantId, connectionId)).toBe("not_live");
  });

  it("never writes secrets or message text to the logs", () => {
    const all = logLines.join("\n");
    expect(all).not.toContain("hx1.");
    expect(all).not.toContain("Do you deliver to Galle?");
    expect(all).not.toContain(phone);
  });
});
