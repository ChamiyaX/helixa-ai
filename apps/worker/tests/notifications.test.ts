/**
 * Personal WhatsApp notifications against the local database, with a FAKE
 * WhatsApp link (no network; nothing is ever sent to a real number). Proves:
 * the code goes only to the entered number and verifies it; a handover makes
 * exactly one notification, sent once, from the workspace's own link to the
 * verified number; preferences shape the message; a closed link is retried;
 * permanent failures are recorded and can be retried by hand; the owner's
 * chat never becomes a customer conversation; and a broken notification path
 * never affects the handover.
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
import { BaileysManager } from "../src/baileys/manager";
import { sendOwnerNotification } from "../src/baileys/notify";
import { RetryLater } from "../src/baileys/send";
import { queueOwnerNotifications } from "../src/processors/owner-notify";
import { sweep } from "../src/processors/sweep";
import type { Deps } from "../src/deps";
import { freshOwner, localEnv } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);
const admin = postgres(env.adminDatabaseUrl, { max: 1, onnotice: () => {} });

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
const notifyJobs = () =>
  queued.filter((j) => j.name === "baileys.notify").map((j) => j.data as JobMap["baileys.notify"]);

let allow = true;
const limiter: RateLimiter = {
  hit: async () => ({ allowed: allow, retryAfter: allow ? 0 : 30, degraded: false }),
  peek: async () => ({ allowed: true, retryAfter: 0, degraded: false }),
  reset: async () => {},
  close: async () => {},
};

const stamp = String(Date.now()).slice(-7);
const BUSINESS = `9470${stamp}`;
const PERSONAL = `+9471${stamp}`;
const CUSTOMER = `9477${stamp}`;
const OWNER_LID = `88${stamp}00000`;

/** The fake link: records what it would send; can be closed or made to fail. */
const sent: { jid: string; text: string; id: string }[] = [];
let nextId = 0;
const link = {
  open: true,
  failNext: false,
  onWhatsApp: true as boolean | null,
  ownNumber: BUSINESS as string | null,
  newMessageId: () => `3EB0NTF${Date.now()}${nextId++}`,
  isOnWhatsApp: async () => link.onWhatsApp,
  send: async (jid: string, text: string, id: string) => {
    if (link.failNext) {
      link.failNext = false;
      throw new Error("socket closed");
    }
    sent.push({ jid, text, id });
  },
};
let sessionFor: string | null = null;
const deps = () => ({
  sql,
  log,
  limiter,
  manager: {
    session: (id: string) => {
      sessionFor = id;
      return link as never;
    },
  },
  perMinute: 20,
  perDay: 300,
  appUrl: "https://app.example.test/",
});

const manager = new BaileysManager({
  sql,
  redis: { eval: async () => 1, set: async () => "OK", del: async () => 1 } as unknown as Redis,
  keyring: createKeyring(generateKey(), 1),
  enqueue,
  log,
  maxLinks: 3,
  maxReconnects: 2,
});

let owner: SupabaseClient;
let stranger: SupabaseClient;
let tenantId: string;
let slug: string;
let connectionId: string;
let conversationId: string;
let previous: { enabled: boolean; pilot_limit: number };

const q = <T extends object>(
  fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T[]>,
) => withTenant(sql, tenantId, fn);

const notification = async (id: string) => {
  const [r] = await admin`
    select status, last_error, attempt_count, provider_message_id, payload, recipient, connection_id
      from public.owner_notifications where id = ${id}`;
  return r!;
};
const run = (id: string) => sendOwnerNotification(deps(), { tenantId, notificationId: id });

const message = (id: string, text: string, from: { pn?: string; lid?: string }, fromMe = false) =>
  ({
    key: {
      id,
      remoteJid: from.lid ? `${from.lid}@lid` : `${from.pn}@s.whatsapp.net`,
      ...(from.lid && from.pn ? { remoteJidAlt: `${from.pn}@s.whatsapp.net` } : {}),
      fromMe,
    },
    messageTimestamp: Math.floor(Date.now() / 1000),
    message: { conversation: text },
    pushName: fromMe ? undefined : "Nimal *Perera*",
  }) as WAMessage;

/** Put the conversation back with the AI and hand it over again. */
const handover = async (reason: string, summary: string | null = null) => {
  await admin`update public.conversations set control_mode = 'ai' where id = ${conversationId}`;
  const [r] = await q(
    (tx) => tx<{ ok: boolean }[]>`
      select app.ai_handover(${conversationId},
               (select version from public.conversations where id = ${conversationId}),
               ${reason}, null, ${summary}) as ok`,
  );
  return r!.ok;
};

beforeAll(async () => {
  [previous] = (await admin`select enabled, pilot_limit from app.baileys_settings`) as unknown as [
    { enabled: boolean; pilot_limit: number },
  ];
  await admin`update app.baileys_settings set enabled = true, pilot_limit = 100`;
  owner = await freshOwner("ntf");
  stranger = await freshOwner("ntf-other");
  slug = `itest-ntf-${Date.now()}`;
  const { data, error } = await owner.rpc("create_tenant", { p_name: "Ntf *Shop*", p_slug: slug });
  if (error) throw new Error(error.message);
  tenantId = (data as { id: string }).id;
  const started = await owner.rpc("start_baileys_connection", {
    p_tenant: tenantId,
    p_disclosure_version: "2026-12-3",
    p_ownership_confirmed: true,
    p_risk_acknowledged: true,
  });
  if (started.error) throw new Error(started.error.message);
  connectionId = started.data as string;
  await q(
    (tx) => tx`select app.baileys_set_state(${connectionId}, 'connected', 'LINKED', ${BUSINESS})`,
  );
  // A customer conversation, created through the normal inbound path.
  await manager.inbound(tenantId, connectionId, [
    message(`IN${Date.now()}`, "Mage order eka koheda? *urgent*", { pn: CUSTOMER }),
  ]);
  const [conv] = await q(
    (tx) =>
      tx<
        { id: string }[]
      >`select id from public.conversations where connection_id = ${connectionId}`,
  );
  conversationId = conv!.id;
});

afterAll(async () => {
  await admin`update app.baileys_settings set enabled = ${previous.enabled}, pilot_limit = ${previous.pilot_limit}`;
  await Promise.all([sql.end({ timeout: 5 }), admin.end({ timeout: 5 })]);
});

describe("personal WhatsApp notifications (fake link, real database)", () => {
  it("sends the code only to the entered number, from the workspace's own link", async () => {
    const denied = await stranger.rpc("set_owner_notification_number", {
      p_tenant: tenantId,
      p_phone: PERSONAL,
      p_consent: true,
    });
    expect(denied.error?.code).toBe("HX003");
    const same = await owner.rpc("set_owner_notification_number", {
      p_tenant: tenantId,
      p_phone: `+${BUSINESS}`,
      p_consent: true,
    });
    expect(same.error?.code).toBe("HX046");

    const set = await owner.rpc("set_owner_notification_number", {
      p_tenant: tenantId,
      p_phone: PERSONAL,
      p_consent: true,
    });
    expect(set.error).toBeNull();
    const id = set.data as string;

    // Entered, not verified: a handover now tells nobody.
    expect(await handover("other")).toBe(true);
    expect(await queueOwnerNotifications({ sql, enqueue, log }, tenantId, conversationId)).toBe(0);

    expect(await run(id)).toBe("sent");
    expect(sessionFor).toBe(connectionId);
    const out = sent.at(-1)!;
    expect(out.jid).toBe(`${PERSONAL.slice(1)}@s.whatsapp.net`);
    const code = /\*([0-9]{6})\*/.exec(out.text)?.[1];
    expect(code).toBeTruthy();
    const row = await notification(id);
    expect(row).toMatchObject({
      status: "sent",
      provider_message_id: out.id,
      connection_id: connectionId,
    });
    expect(row.payload).not.toHaveProperty("code"); // the code is not kept after sending

    // The same job again (a queue retry) sends nothing more.
    expect(await run(id)).toBe("skipped");
    expect(sent.filter((s) => s.id === out.id)).toHaveLength(1);

    const wrong = await owner.rpc("verify_owner_notification_number", {
      p_tenant: tenantId,
      p_code: code === "000000" ? "111111" : "000000",
    });
    expect(wrong.data).toBe(false);
    const ok = await owner.rpc("verify_owner_notification_number", {
      p_tenant: tenantId,
      p_code: code!,
    });
    expect(ok.data).toBe(true);
  });

  it("a handover makes exactly one notification with the customer's details", async () => {
    sent.length = 0;
    queued.length = 0;
    expect(await handover("customer_request", "Asks where the order is.")).toBe(true);
    expect(await queueOwnerNotifications({ sql, enqueue, log }, tenantId, conversationId)).toBe(1);
    // Queued twice (worker + sweeper): still one row, one job identity, one message.
    await queueOwnerNotifications({ sql, enqueue, log }, tenantId, conversationId);
    const jobs = notifyJobs();
    expect(new Set(jobs.map((j) => j.notificationId)).size).toBe(1);

    expect(await run(jobs[0]!.notificationId)).toBe("sent");
    expect(await run(jobs[1]!.notificationId)).toBe("skipped");
    expect(sent).toHaveLength(1);
    const { jid, text } = sent[0]!;
    expect(jid).toBe(`${PERSONAL.slice(1)}@s.whatsapp.net`);
    expect(text).toContain("Human Handover");
    expect(text).toContain(`*Customer WhatsApp:* +${CUSTOMER}`);
    expect(text).toContain("*Reason:* The customer asked for a person");
    expect(text).toContain("*AI summary:* Asks where the order is.");
    expect(text).toContain(`https://app.example.test/t/${slug}/inbox/${conversationId}`);
    // Customer and business text cannot add formatting or lines of their own.
    expect(text).not.toContain("*urgent*");
    expect(text).not.toContain("*Perera*");
    expect(text).not.toContain("*Shop*");
    expect(text.replace(/\u200B/g, "")).toContain(
      "*Last message:* Mage order eka koheda? *urgent*",
    );

    const rows = await admin`
      select count(*)::int as n from public.owner_notifications
       where conversation_id = ${conversationId} and event_type = 'human_handover'`;
    expect(rows[0]!.n).toBe(1);
  });

  it("an order notifies the owner with the order's own figures, only if asked for", async () => {
    sent.length = 0;
    const nullArg = null as unknown as string;
    const product = await owner.rpc("save_product", {
      p_tenant: tenantId,
      p_product: nullArg,
      p_data: { name: "Tea *pot*", price: 2500, status: "active", track_inventory: false },
    });
    expect(product.error).toBeNull();
    const place = (key: string) =>
      owner.rpc("create_manual_order", {
        p_tenant: tenantId,
        p_customer: { name: "Sunil", phone: "+94771230000" },
        p_items: [{ product_id: product.data, variant_id: null, quantity: 2 }],
        p_zone: nullArg,
        p_address: { line1: "7 Temple Road", city: "Kandy", instructions: "Ring twice" },
        p_payment_method: "cod",
        p_note: "",
        p_discount: 500,
        p_idempotency_key: key,
      });

    // Off by default: an order makes no notification.
    const quiet = await place(`ntf-order-${stamp}-0`);
    expect(quiet.error).toBeNull();
    const none = await admin`
      select count(*)::int as n from public.owner_notifications
       where tenant_id = ${tenantId} and event_type like 'order%'`;
    expect(none[0]!.n).toBe(0);

    const on = await owner.rpc("save_owner_order_notification_settings", {
      p_tenant: tenantId,
      p_new_orders: true,
      p_status_changes: false,
    });
    expect(on.error).toBeNull();
    const created = await place(`ntf-order-${stamp}-1`);
    expect(created.error).toBeNull();
    // The same request again: same order, no second notification.
    expect((await place(`ntf-order-${stamp}-1`)).data).toBe(created.data);
    const rows = await admin<{ id: string }[]>`
      select id from public.owner_notifications
       where tenant_id = ${tenantId} and event_type = 'order_created'`;
    expect(rows).toHaveLength(1);

    expect(await run(rows[0]!.id)).toBe("sent");
    expect(sent).toHaveLength(1);
    const { jid, text } = sent[0]!;
    expect(jid).toBe(`${PERSONAL.slice(1)}@s.whatsapp.net`);
    expect(text).toContain("New order");
    expect(text).toContain("*Order:* ORD-00002");
    expect(text).toContain("2 × Tea");
    expect(text).not.toContain("*pot*");
    expect(text).toContain("*Subtotal:* LKR 5000.00");
    expect(text).toContain("*Discount:* LKR 500.00");
    expect(text).toContain("*Total:* LKR 4500.00");
    expect(text).toContain("*Payment method:* Cash on delivery");
    expect(text).toContain("*Customer WhatsApp:* +94771230000");
    expect(text).toContain("*Delivery address:* 7 Temple Road, Kandy");
    expect(text).toContain(`https://app.example.test/t/${slug}/orders/${created.data}`);

    // Status changes were not asked for.
    const confirmed = await owner.rpc("set_order_status", {
      p_tenant: tenantId,
      p_order: created.data,
      p_status: "confirmed",
    });
    expect(confirmed.error).toBeNull();
    const status = await admin`
      select count(*)::int as n from public.owner_notifications
       where tenant_id = ${tenantId} and event_type = 'order_status'`;
    expect(status[0]!.n).toBe(0);
  });

  it("respects what the owner chose to include, and marks complaints urgent", async () => {
    const saved = await owner.rpc("save_owner_notification_settings", {
      p_tenant: tenantId,
      p_enabled: true,
      p_human_handover: true,
      p_customer_details: false,
      p_conversation_summary: false,
      p_last_customer_message: false,
      p_urgent: true,
    });
    expect(saved.error).toBeNull();
    sent.length = 0;
    queued.length = 0;
    expect(await handover("complaint", "Angry about a late delivery.")).toBe(true);
    await queueOwnerNotifications({ sql, enqueue, log }, tenantId, conversationId);
    expect(await run(notifyJobs()[0]!.notificationId)).toBe("sent");
    const text = sent[0]!.text;
    expect(text).toContain("Urgent handover");
    expect(text).not.toContain(CUSTOMER);
    expect(text).not.toContain("Nimal");
    expect(text).not.toContain("Last message");
    expect(text).not.toContain("AI summary");
    await owner.rpc("save_owner_notification_settings", {
      p_tenant: tenantId,
      p_enabled: true,
      p_human_handover: true,
      p_customer_details: true,
      p_conversation_summary: true,
      p_last_customer_message: true,
      p_urgent: false,
    });
  });

  it("waits while the link is down, then delivers once it is back", async () => {
    sent.length = 0;
    queued.length = 0;
    expect(await handover("no_information")).toBe(true);
    await queueOwnerNotifications({ sql, enqueue, log }, tenantId, conversationId);
    const id = notifyJobs()[0]!.notificationId;
    link.open = false;
    await expect(run(id)).rejects.toBeInstanceOf(RetryLater);
    expect(await notification(id)).toMatchObject({ status: "queued", attempt_count: 0 });
    expect(sent).toHaveLength(0);

    // The job was lost meanwhile: the sweeper queues it again.
    await admin`alter table public.owner_notifications disable trigger owner_notifications_touch`;
    await admin`update public.owner_notifications set updated_at = now() - interval '1 minute' where id = ${id}`;
    await admin`alter table public.owner_notifications enable trigger owner_notifications_touch`;
    queued.length = 0;
    await sweep({ sql, enqueue, log } as unknown as Deps);
    expect(notifyJobs().map((j) => j.notificationId)).toContain(id);

    link.open = true;
    expect(await run(id)).toBe("sent");
    expect(sent).toHaveLength(1);
  });

  it("records permanent failures, never resends by itself, and lets the owner retry", async () => {
    sent.length = 0;
    const test = async () => {
      const r = await owner.rpc("send_owner_test_notification", { p_tenant: tenantId });
      expect(r.error).toBeNull();
      return r.data as string;
    };

    // Over the link's sending cap.
    allow = false;
    const capped = await test();
    expect(await run(capped)).toBe("failed:RATE_LIMITED");
    allow = true;

    // The personal number turns out to be the linked business number.
    link.ownNumber = PERSONAL.slice(1);
    const same = await test();
    expect(await run(same)).toBe("failed:SAME_AS_BUSINESS");
    link.ownNumber = BUSINESS;

    // WhatsApp did not confirm the send: unknown, so it is not sent again.
    link.failNext = true;
    const unknown = await test();
    expect(await run(unknown)).toBe("failed:DELIVERY_UNKNOWN");
    expect(await run(unknown)).toBe("skipped");
    expect(sent).toHaveLength(0);
    expect(await notification(unknown)).toMatchObject({
      status: "failed",
      last_error: "DELIVERY_UNKNOWN",
      attempt_count: 1,
    });

    const denied = await stranger.rpc("retry_owner_notification", {
      p_tenant: tenantId,
      p_notification: unknown,
    });
    expect(denied.error?.code).toBe("HX003");
    const retried = await owner.rpc("retry_owner_notification", {
      p_tenant: tenantId,
      p_notification: unknown,
    });
    expect(retried.error).toBeNull();
    expect(await run(unknown)).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("Test notification");
    expect(await notification(unknown)).toMatchObject({ status: "sent", last_error: null });
  });

  it("keeps the owner's chat out of the customer inbox", async () => {
    const before = await admin`
      select count(*)::int as n from public.conversations where tenant_id = ${tenantId}`;
    queued.length = 0;
    const last = sent.at(-1)!;
    await manager.inbound(tenantId, connectionId, [
      // The echo of our own notification, addressed by LID.
      message(last.id, last.text, { lid: OWNER_LID, pn: PERSONAL.slice(1) }, true),
      // The owner answers from the personal phone, by number and later by LID only.
      message(`OWN1${Date.now()}`, "ok thanks", { pn: PERSONAL.slice(1) }),
      message(`OWN2${Date.now()}`, "on it", { lid: OWNER_LID }),
    ]);
    const after = await admin`
      select count(*)::int as n from public.conversations where tenant_id = ${tenantId}`;
    expect(after[0]!.n).toBe(before[0]!.n);
    expect(queued.filter((j) => j.name === "automation.inbound")).toHaveLength(0);
    const contacts = await admin`
      select count(*)::int as n from public.contacts
       where tenant_id = ${tenantId} and (wa_id = ${PERSONAL.slice(1)} or wa_lid = ${OWNER_LID})`;
    expect(contacts[0]!.n).toBe(0);

    // Real customers are untouched.
    await manager.inbound(tenantId, connectionId, [
      message(`IN2${Date.now()}`, "hello again", { pn: CUSTOMER }),
    ]);
    expect(queued.filter((j) => j.name === "automation.inbound")).toHaveLength(1);
  });

  it("a notification that cannot be queued never affects the handover", async () => {
    const broken: Enqueuer = {
      add: async () => {
        throw new Error("redis down");
      },
      close: async () => {},
    };
    expect(await handover("other")).toBe(true);
    expect(
      await queueOwnerNotifications({ sql, enqueue: broken, log }, tenantId, conversationId),
    ).toBe(0);
    const [conv] = await admin`
      select control_mode from public.conversations where id = ${conversationId}`;
    expect(conv!.control_mode).toBe("human");
  });

  it("sends nothing after the number is removed or the workspace is someone else's", async () => {
    sent.length = 0;
    queued.length = 0;
    expect(await handover("other")).toBe(true);
    await queueOwnerNotifications({ sql, enqueue, log }, tenantId, conversationId);
    const waiting = notifyJobs().map((j) => j.notificationId);
    expect(waiting.length).toBeGreaterThan(0);

    // A job carrying another workspace's ID finds nothing (RLS + worker tenant).
    const other = await stranger.rpc("create_tenant", {
      p_name: "Other",
      p_slug: `itest-ntf-o-${Date.now()}`,
    });
    const otherTenant = (other.data as { id: string }).id;
    expect(
      await sendOwnerNotification(deps(), { tenantId: otherTenant, notificationId: waiting[0]! }),
    ).toBe("skipped");

    const removed = await owner.rpc("remove_owner_notification_number", { p_tenant: tenantId });
    expect(removed.error).toBeNull();
    for (const id of waiting) expect(await run(id)).toBe("skipped");
    expect(sent).toHaveLength(0);
    expect(await notification(waiting[0]!)).toMatchObject({
      status: "failed",
      last_error: "NUMBER_REMOVED",
    });
  });

  it("never logs numbers, codes or message text", () => {
    const all = logLines.join("\n");
    expect(all).not.toContain(PERSONAL.slice(1));
    expect(all).not.toContain(CUSTOMER);
    expect(all).not.toContain("Mage order eka");
    expect(all).not.toMatch(/Your code is/);
  });
});
