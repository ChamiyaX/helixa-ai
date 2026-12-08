/**
 * Worker pipeline against the local Supabase database (RLS-bound worker role)
 * and the LOCAL MOCK Graph API. Each test file creates its own workspace, so
 * seeded data is never modified.
 * Requires: Docker + `npm run setup`.
 */
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, generateKey } from "@helixa/crypto";
import { MockEmbeddings } from "@helixa/ai/embeddings";
import { MockChat } from "@helixa/ai/chat";
import type { Enqueuer, JobMap, JobName } from "@helixa/jobs";
import { GraphClient } from "@helixa/meta/graph";
import {
  createMockGraphFetch,
  mockAccountUpdateWebhook,
  mockEchoWebhook,
  mockInboundWebhook,
  mockSignupIds,
  mockStatusWebhook,
  type MockSend,
} from "@helixa/meta/mock";
import { createSql, withTenant } from "../src/db";
import { createLogger } from "../src/logger";
import type { Deps } from "../src/deps";
import { ingestWebhook } from "../src/processors/ingest";
import { processEvent } from "../src/processors/process-event";
import { disconnectConnection, finalizeConnection } from "../src/processors/connection";
import { sendMessage } from "../src/processors/send";
import { sweep } from "../src/processors/sweep";
import { freshOwner, localEnv, withRoomForAnotherWorkspace } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);

// Capture every log line to prove secrets never reach the logs.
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

const sends: MockSend[] = [];
const appSecret = "integration-test-app-secret";
function graphWith(fetchImpl: typeof fetch) {
  return new GraphClient({ version: "v27.0", appId: "1", appSecret, fetch: fetchImpl });
}
const deps: Deps = {
  sql,
  graph: graphWith(createMockGraphFetch({ onSend: (s) => sends.push(s) })),
  keyring: createKeyring(generateKey(), 1),
  enqueue,
  log,
  mock: true,
  knowledge: {
    embeddings: new MockEmbeddings(),
    storage: { download: () => Promise.reject(new Error("unused")), remove: async () => {} },
    scan: null,
  },
  ai: { chat: new MockChat(), embeddings: new MockEmbeddings(), minSimilarity: 0.05, topK: 6 },
};

let owner: SupabaseClient;
let tenantId: string;

const made: string[] = [];
async function newTenant(client: SupabaseClient, label: string): Promise<string> {
  const { data, error } = await withRoomForAnotherWorkspace(made, () =>
    client.rpc("create_tenant", {
      p_name: `Pipeline ${label}`,
      p_slug: `itest-wa-${label}-${Date.now()}`,
    }),
  );
  if (error) throw new Error(error.message);
  const id = (data as { id: string }).id;
  made.push(id);
  return id;
}

async function beginMockConnection(client: SupabaseClient, tenant: string, ids = mockSignupIds()) {
  const { data: state, error: e1 } = await client.rpc("start_whatsapp_signup", {
    p_tenant: tenant,
  });
  if (e1) throw new Error(e1.message);
  const { data: connectionId, error: e2 } = await client.rpc("begin_whatsapp_connection", {
    p_tenant: tenant,
    p_state: state,
    p_business_id: ids.businessId,
    p_messaging_account_id: ids.accountId,
    p_phone_number_id: ids.phoneNumberId,
    p_is_mock: true,
  });
  if (e2) throw new Error(e2.message);
  return { connectionId: connectionId as string, ...ids };
}

async function deliver(payload: object): Promise<string[]> {
  const ids = await ingestWebhook(deps, JSON.stringify(payload));
  for (const id of ids) await processEvent(deps, id);
  return ids;
}

const q = <T extends object>(
  tenant: string,
  fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T[]>,
) => withTenant(sql, tenant, fn);

let conn: Awaited<ReturnType<typeof beginMockConnection>>;
const customer = { waId: "94771230001", bsuid: `LK.itest.${Date.now()}`, name: "Nimal Perera" };

beforeAll(async () => {
  owner = await freshOwner("wa");
  tenantId = await newTenant(owner, "main");
  conn = await beginMockConnection(owner, tenantId);
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe("connection finalize (Embedded Signup follow-up)", () => {
  it("exchanges the code, verifies, stores the token encrypted, subscribes and syncs", async () => {
    const result = await finalizeConnection(
      deps,
      { tenantId, connectionId: conn.connectionId, code: "mock-code-ok" },
      { final: false },
    );
    expect(result).toBe("connected");

    const [row] = await q(
      tenantId,
      (tx) => tx`
      select status, subscribed_at, contacts_sync_status, history_sync_status, is_on_biz_app, sync_deadline_at
      from public.whatsapp_connections where id = ${conn.connectionId}`,
    );
    expect(row).toMatchObject({
      status: "connected",
      contacts_sync_status: "requested",
      history_sync_status: "requested",
      is_on_biz_app: true,
    });
    expect(row!.subscribed_at).toBeTruthy();
    expect(row!.sync_deadline_at).toBeTruthy();

    const [cred] = await q(
      tenantId,
      (tx) =>
        tx`select ciphertext from public.encrypted_credentials where connection_id = ${conn.connectionId} and revoked_at is null`,
    );
    expect(String(cred!.ciphertext)).toMatch(/^hx1\.1\./);
    expect(String(cred!.ciphertext)).not.toContain("mock-token");

    // Users can see the connection but never the credential.
    const visible = await owner
      .from("whatsapp_connections")
      .select("status")
      .eq("id", conn.connectionId);
    expect(visible.data).toEqual([{ status: "connected" }]);
    const secret = await owner.from("encrypted_credentials").select("ciphertext");
    expect(secret.error?.code).toBe("42501");

    const audit = await owner
      .from("audit_logs")
      .select("action")
      .eq("tenant_id", tenantId)
      .eq("action", "whatsapp.connected");
    expect(audit.data).toHaveLength(1);
    const step = await owner
      .from("onboarding_progress")
      .select("completed_at")
      .eq("tenant_id", tenantId)
      .eq("step", "whatsapp_connected")
      .single();
    expect(step.data?.completed_at).toBeTruthy();
  });

  it("is idempotent", async () => {
    expect(
      await finalizeConnection(
        deps,
        { tenantId, connectionId: conn.connectionId, code: "mock-code-ok" },
        { final: false },
      ),
    ).toBe("skipped");
  });
});

describe("webhook ingestion and processing", () => {
  it("stores an inbound message once, even when Meta redelivers it", async () => {
    const payload = mockInboundWebhook({
      accountId: conn.accountId,
      phoneNumberId: conn.phoneNumberId,
      from: customer,
      text: "ආයුබෝවන්! Do you deliver to Kandy?",
    });
    const first = await deliver(payload);
    expect(first).toHaveLength(1);
    expect(await ingestWebhook(deps, JSON.stringify(payload))).toEqual([]); // same body → deduped
    expect(await processEvent(deps, first[0]!)).toBe("skipped"); // reprocessing → no-op

    const msgs = await owner
      .from("messages")
      .select("direction, source, status, body")
      .eq("tenant_id", tenantId);
    expect(msgs.data).toEqual([
      {
        direction: "inbound",
        source: "customer",
        status: "received",
        body: "ආයුබෝවන්! Do you deliver to Kandy?",
      },
    ]);
    const contacts = await owner
      .from("contacts")
      .select("bsuid, wa_id, profile_name")
      .eq("tenant_id", tenantId);
    expect(contacts.data).toEqual([
      { bsuid: customer.bsuid, wa_id: customer.waId, profile_name: "Nimal Perera" },
    ]);
    const convo = await owner
      .from("conversations")
      .select("last_inbound_at, control_mode, last_message_preview")
      .eq("tenant_id", tenantId)
      .single();
    expect(convo.data?.last_inbound_at).toBeTruthy();
    expect(convo.data?.control_mode).toBe("ai");
  });

  it("ignores webhooks for numbers that are not connected", async () => {
    const ids = await ingestWebhook(
      deps,
      JSON.stringify(
        mockInboundWebhook({
          accountId: "1",
          phoneNumberId: "999999999",
          from: customer,
          text: "x",
        }),
      ),
    );
    expect(await processEvent(deps, ids[0]!)).toBe("ignored");
    const [row] =
      await sql`select status, last_error, tenant_id from public.webhook_events where id = ${ids[0]!}`;
    expect(row).toMatchObject({ status: "ignored", last_error: "NO_CONNECTION", tenant_id: null });
  });

  it("hands the conversation to a human when the business replies from the app", async () => {
    await deliver(
      mockEchoWebhook({
        accountId: conn.accountId,
        phoneNumberId: conn.phoneNumberId,
        to: customer,
        text: "Yes, we deliver island-wide.",
      }),
    );
    const convo = await owner
      .from("conversations")
      .select("control_mode, version")
      .eq("tenant_id", tenantId)
      .single();
    expect(convo.data).toMatchObject({ control_mode: "human", version: 1 });
    const echo = await owner
      .from("messages")
      .select("source, direction, status")
      .eq("tenant_id", tenantId)
      .eq("source", "business_app");
    expect(echo.data).toEqual([{ source: "business_app", direction: "outbound", status: "sent" }]);
    const trail = await owner.from("conversation_events").select("kind").eq("tenant_id", tenantId);
    expect(trail.data).toEqual([{ kind: "handover_business_app" }]);
  });

  it("syncs app contacts and history, and records a declined history share", async () => {
    await deliver({
      object: "whatsapp_business_account",
      entry: [
        {
          id: conn.accountId,
          changes: [
            {
              field: "smb_app_state_sync",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: conn.phoneNumberId },
                state_sync: [
                  {
                    type: "contact",
                    contact: {
                      full_name: "Kamal Silva",
                      phone_number: "94771230002",
                      user_id: "LK.itest.kamal",
                    },
                    action: "add",
                    metadata: { timestamp: "1700000000" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await deliver({
      object: "whatsapp_business_account",
      entry: [
        {
          id: conn.accountId,
          changes: [
            {
              field: "history",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: conn.phoneNumberId },
                history: [
                  {
                    metadata: { phase: 0, chunk_order: 1, progress: 100 },
                    threads: [
                      {
                        id: "94771230002",
                        context: { wa_id: "94771230002", user_id: "LK.itest.kamal" },
                        messages: [
                          {
                            from: "94771230002",
                            from_user_id: "LK.itest.kamal",
                            id: `wamid.HIST1${Date.now()}`,
                            timestamp: "1700000000",
                            type: "text",
                            text: { body: "Price?" },
                            history_context: { status: "READ" },
                          },
                          {
                            from: "94770000000",
                            id: `wamid.HIST2${Date.now()}`,
                            timestamp: "1700000060",
                            type: "text",
                            text: { body: "Rs. 2500" },
                            history_context: { status: "READ" },
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const kamal = await owner
      .from("contacts")
      .select("id, app_contact_name, in_app_contacts")
      .eq("tenant_id", tenantId)
      .eq("bsuid", "LK.itest.kamal")
      .single();
    expect(kamal.data).toMatchObject({ app_contact_name: "Kamal Silva", in_app_contacts: true });
    const history = await owner
      .from("messages")
      .select("direction, status, body")
      .eq("tenant_id", tenantId)
      .eq("source", "history")
      .order("occurred_at");
    expect(history.data).toEqual([
      { direction: "inbound", status: "received", body: "Price?" },
      { direction: "outbound", status: "read", body: "Rs. 2500" },
    ]);
    const kconvo = await owner
      .from("conversations")
      .select("last_inbound_at")
      .eq("contact_id", kamal.data!.id)
      .single();
    expect(kconvo.data?.last_inbound_at).toBeNull(); // history never opens the 24h window
    let c = await owner
      .from("whatsapp_connections")
      .select("history_sync_status, history_progress")
      .eq("id", conn.connectionId)
      .single();
    expect(c.data).toEqual({ history_sync_status: "complete", history_progress: 100 });

    await deliver({
      messaging_product: "whatsapp",
      metadata: { phone_number_id: conn.phoneNumberId },
      history: [{ errors: [{ code: 2593109, title: "History sync is turned off" }] }],
    });
    c = await owner
      .from("whatsapp_connections")
      .select("history_sync_status, history_progress")
      .eq("id", conn.connectionId)
      .single();
    expect(c.data?.history_sync_status).toBe("declined");
  });
});

describe("outbound messages", () => {
  async function queueReply(body: string, contact = customer): Promise<string> {
    const convo = await owner
      .from("conversations")
      .select("id, contacts!inner(bsuid)")
      .eq("tenant_id", tenantId)
      .eq("contacts.bsuid", contact.bsuid)
      .single();
    const { data, error } = await owner.rpc("send_text_message", {
      p_conversation: convo.data!.id,
      p_body: body,
    });
    if (error) throw new Error(`${error.code} ${error.message}`);
    return data as string;
  }
  const statusOf = async (id: string) =>
    (await owner.from("messages").select("status, error_code, wa_message_id").eq("id", id).single())
      .data!;

  it("sends a reply and applies out-of-order statuses without regressing", async () => {
    const id = await queueReply("Yes! Delivery to Kandy is Rs. 350.");
    expect(await sendMessage(deps, { tenantId, messageId: id }, { final: false })).toBe("sent");
    const sent = await statusOf(id);
    expect(sent.status).toBe("sent");
    expect(sends.at(-1)).toMatchObject({
      to: customer.waId,
      body: "Yes! Delivery to Kandy is Rs. 350.",
    });

    const wamid = sent.wa_message_id!;
    const status = (s: "sent" | "delivered" | "read") =>
      mockStatusWebhook({
        accountId: conn.accountId,
        phoneNumberId: conn.phoneNumberId,
        waMessageId: wamid,
        status: s,
        recipientWaId: customer.waId,
      });
    await deliver(status("read"));
    await deliver(status("delivered")); // late, must not regress
    await deliver(status("sent"));
    expect((await statusOf(id)).status).toBe("read");

    // Sending again is a no-op (the message is no longer pending).
    expect(await sendMessage(deps, { tenantId, messageId: id }, { final: false })).toBe("skipped");
  });

  it("applies a status that arrived before the send completed", async () => {
    const early = `wamid.EARLY${Date.now()}`;
    await deliver(
      mockStatusWebhook({
        accountId: conn.accountId,
        phoneNumberId: conn.phoneNumberId,
        waMessageId: early,
        status: "delivered",
        recipientWaId: customer.waId,
      }),
    );
    const base = createMockGraphFetch();
    const fixedId: typeof fetch = async (input, init) => {
      const res = await base(input, init);
      if (String(input).includes("/messages")) {
        return new Response(JSON.stringify({ messages: [{ id: early }] }), { status: 200 });
      }
      return res;
    };
    const id = await queueReply("Order confirmed.");
    expect(
      await sendMessage(
        { ...deps, graph: graphWith(fixedId) },
        { tenantId, messageId: id },
        { final: false },
      ),
    ).toBe("sent");
    expect(await statusOf(id)).toMatchObject({ status: "delivered", wa_message_id: early });
  });

  it("maps permanent and transient Meta errors", async () => {
    const outside = {
      waId: "94771239990",
      bsuid: `LK.itest.outside.${Date.now()}`,
      name: "Outside Window",
    };
    await deliver(
      mockInboundWebhook({
        accountId: conn.accountId,
        phoneNumberId: conn.phoneNumberId,
        from: outside,
        text: "hi",
      }),
    );
    const id = await queueReply("hello", outside);
    expect(await sendMessage(deps, { tenantId, messageId: id }, { final: false })).toBe(
      "failed:131047",
    );
    expect(await statusOf(id)).toMatchObject({ status: "failed", error_code: "131047" });

    const flaky = { waId: "94771239991", bsuid: `LK.itest.flaky.${Date.now()}`, name: "Flaky" };
    await deliver(
      mockInboundWebhook({
        accountId: conn.accountId,
        phoneNumberId: conn.phoneNumberId,
        from: flaky,
        text: "hi",
      }),
    );
    const id2 = await queueReply("hello", flaky);
    await expect(
      sendMessage(deps, { tenantId, messageId: id2 }, { final: false }),
    ).rejects.toMatchObject({ kind: "transient" });
    expect((await statusOf(id2)).status).toBe("pending"); // safe to retry
    expect(await sendMessage(deps, { tenantId, messageId: id2 }, { final: true })).toBe(
      "failed:131000",
    );
  });

  it("never resends after an ambiguous failure", async () => {
    const id = await queueReply("Are you there?");
    const timeout: typeof fetch = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    expect(
      await sendMessage(
        { ...deps, graph: graphWith(timeout) },
        { tenantId, messageId: id },
        { final: false },
      ),
    ).toBe("failed:DELIVERY_UNKNOWN");
  });

  it("the sweeper re-queues sends whose job was lost", async () => {
    const id = await queueReply("Lost job?");
    await q(
      tenantId,
      (tx) =>
        tx`update public.messages set created_at = now() - interval '5 minutes' where id = ${id} returning id`,
    );
    queued.length = 0;
    await sweep(deps);
    expect(queued).toContainEqual({ name: "message.send", data: { tenantId, messageId: id } });
    expect(await sendMessage(deps, { tenantId, messageId: id }, { final: false })).toBe("sent");
  });
});

describe("AI vs human: a take-over always wins", () => {
  // These tests drive the guard the Phase 6 AI engine will use: an AI reply is
  // created by app.ai_begin_reply() and re-checked by the send claim, both under
  // the same row lock as every human control change.
  const raceCustomer = { waId: "94771230077", bsuid: `LK.race.${Date.now()}`, name: "Race Test" };
  let conversationId: string;

  const current = async () =>
    (
      await owner
        .from("conversations")
        .select("control_mode, version")
        .eq("id", conversationId)
        .single()
    ).data!;

  async function aiBeginReply(version: number, body: string): Promise<string | null> {
    const [row] = await q(
      tenantId,
      (tx) =>
        tx<
          { id: string | null }[]
        >`select app.ai_begin_reply(${conversationId}, ${version}, ${body}) as id`,
    );
    return row!.id;
  }
  async function resumeAi(): Promise<number> {
    const { data, error } = await owner.rpc("resume_ai", { p_conversation: conversationId });
    if (error) throw new Error(error.message);
    return data as number;
  }
  /** Hold the conversation lock like a take-over in progress, then commit it. */
  async function takeOverWhile<T>(during: () => Promise<T>): Promise<T> {
    let result!: Promise<T>;
    await withTenant(sql, tenantId, async (tx) => {
      await tx`select id from public.conversations where id = ${conversationId} for update`;
      result = during();
      // Give the competing statement time to reach the lock and block on it.
      await new Promise((r) => setTimeout(r, 300));
      await tx`update public.conversations set control_mode = 'human', version = version + 1
               where id = ${conversationId}`;
      return [];
    });
    return result;
  }

  beforeAll(async () => {
    await deliver(
      mockInboundWebhook({
        accountId: conn.accountId,
        phoneNumberId: conn.phoneNumberId,
        from: raceCustomer,
        text: "Is the shop open on Poya day?",
      }),
    );
    const convo = await owner
      .from("conversations")
      .select("id, control_mode, unread_count, contacts!inner(bsuid)")
      .eq("tenant_id", tenantId)
      .eq("contacts.bsuid", raceCustomer.bsuid)
      .single();
    conversationId = convo.data!.id;
    expect(convo.data).toMatchObject({ control_mode: "ai", unread_count: 1 });
  });

  it("sends an AI reply when nobody took over", async () => {
    const { version } = await current();
    const id = await aiBeginReply(version, "Yes, we are open 9am–5pm.");
    expect(id).not.toBeNull();
    expect(await sendMessage(deps, { tenantId, messageId: id! }, { final: false })).toBe("sent");
  });

  it("discards a queued AI reply after a take-over", async () => {
    const { version } = await current();
    const id = await aiBeginReply(version, "AI reply that must not go out");
    const { error } = await owner.rpc("take_over_conversation", { p_conversation: conversationId });
    expect(error).toBeNull();
    const before = sends.length;
    expect(await sendMessage(deps, { tenantId, messageId: id! }, { final: false })).toBe(
      "failed:SUPERSEDED",
    );
    expect(sends.length).toBe(before);
    expect(sends.some((s) => s.body === "AI reply that must not go out")).toBe(false);
  });

  it("refuses an AI reply generated before a take-over", async () => {
    const stale = (await current()).version;
    await owner.rpc("take_over_conversation", { p_conversation: conversationId });
    expect(await aiBeginReply(stale, "stale")).toBeNull();
    const fresh = await resumeAi();
    expect(await aiBeginReply(stale, "still stale")).toBeNull();
    expect(await aiBeginReply(fresh, "fresh")).not.toBeNull();
  });

  it("creating an AI reply waits for a take-over in progress, then refuses", async () => {
    await owner.rpc("take_over_conversation", { p_conversation: conversationId });
    const version = await resumeAi();
    const id = await takeOverWhile(() => aiBeginReply(version, "raced reply"));
    expect(id).toBeNull();
    expect((await current()).control_mode).toBe("human");
  });

  it("the send claim waits for a take-over in progress, then does not send", async () => {
    const version = await resumeAi();
    const id = await aiBeginReply(version, "raced send");
    expect(id).not.toBeNull();
    const before = sends.length;
    const result = await takeOverWhile(() =>
      sendMessage(deps, { tenantId, messageId: id! }, { final: false }),
    );
    expect(result).toBe("failed:SUPERSEDED");
    expect(sends.length).toBe(before);
  });

  it("under concurrent take-overs and sends, a superseded reply is never sent", async () => {
    for (let i = 0; i < 8; i++) {
      const version = await resumeAi();
      const body = `concurrent reply ${i}`;
      const id = await aiBeginReply(version, body);
      expect(id).not.toBeNull();
      const [takeOver, result] = await Promise.all([
        owner.rpc("take_over_conversation", { p_conversation: conversationId }),
        sendMessage(deps, { tenantId, messageId: id! }, { final: false }),
      ]);
      expect(takeOver.error).toBeNull();
      const sentCount = sends.filter((s) => s.body === body).length;
      if (result === "sent") expect(sentCount).toBe(1);
      else {
        expect(result).toBe("failed:SUPERSEDED");
        expect(sentCount).toBe(0);
      }
    }
    expect((await current()).control_mode).toBe("human");
  });
});

describe("connection problems", () => {
  it("rejects an invalid OAuth code, a mismatched account, and a non-Business-App number", async () => {
    const t = await newTenant(owner, "bad");
    let c = await beginMockConnection(owner, t);
    expect(
      await finalizeConnection(
        deps,
        { tenantId: t, connectionId: c.connectionId, code: "mock-code-invalid" },
        { final: true },
      ),
    ).toBe("SIGNUP_FAILED");
    let row = await owner
      .from("whatsapp_connections")
      .select("status, status_reason")
      .eq("id", c.connectionId)
      .single();
    expect(row.data).toEqual({ status: "action_required", status_reason: "SIGNUP_FAILED" });

    const ids = mockSignupIds();
    c = await beginMockConnection(owner, t, { ...ids, phoneNumberId: "123456789" });
    expect(
      await finalizeConnection(
        deps,
        { tenantId: t, connectionId: c.connectionId, code: "mock-code-ok" },
        { final: false },
      ),
    ).toBe("ACCOUNT_MISMATCH");

    c = await beginMockConnection(owner, t, {
      accountId: "1234567000",
      phoneNumberId: "123456700001",
      businessId: "1",
    });
    expect(
      await finalizeConnection(
        deps,
        { tenantId: t, connectionId: c.connectionId, code: "mock-code-ok" },
        { final: false },
      ),
    ).toBe("unsupported");
    row = await owner
      .from("whatsapp_connections")
      .select("status, status_reason")
      .eq("id", c.connectionId)
      .single();
    expect(row.data).toEqual({ status: "unsupported", status_reason: "NOT_COEXISTENCE" });
  });

  it("refuses a number already connected to another workspace", async () => {
    const t = await newTenant(owner, "dup");
    const c = await beginMockConnection(owner, t, {
      accountId: conn.accountId,
      phoneNumberId: conn.phoneNumberId,
      businessId: conn.businessId,
    });
    expect(
      await finalizeConnection(
        deps,
        { tenantId: t, connectionId: c.connectionId, code: "mock-code-ok" },
        { final: false },
      ),
    ).toBe("PHONE_IN_USE");
  });

  it("refuses mock connections in a real worker", async () => {
    const t = await newTenant(owner, "mockless");
    const c = await beginMockConnection(owner, t);
    expect(
      await finalizeConnection(
        { ...deps, mock: false },
        { tenantId: t, connectionId: c.connectionId, code: "mock-code-ok" },
        { final: false },
      ),
    ).toBe("MOCK_NOT_ALLOWED");
  });

  it("disconnects when Meta reports PARTNER_REMOVED, and revokes the token", async () => {
    await deliver(
      mockAccountUpdateWebhook({
        accountId: conn.accountId,
        event: "PARTNER_REMOVED",
        reason: "PRIMARY_INACTIVITY",
      }),
    );
    const row = await owner
      .from("whatsapp_connections")
      .select("status, status_reason, disconnected_at")
      .eq("id", conn.connectionId)
      .single();
    expect(row.data).toMatchObject({ status: "disconnected", status_reason: "PRIMARY_INACTIVITY" });
    const [cred] = await q(
      tenantId,
      (tx) =>
        tx`select count(*)::int as n from public.encrypted_credentials where connection_id = ${conn.connectionId} and revoked_at is null`,
    );
    expect(cred!.n).toBe(0);
    // Messages for a disconnected number are no longer accepted.
    const ids = await ingestWebhook(
      deps,
      JSON.stringify(
        mockInboundWebhook({
          accountId: conn.accountId,
          phoneNumberId: conn.phoneNumberId,
          from: customer,
          text: "still there?",
        }),
      ),
    );
    expect(await processEvent(deps, ids[0]!)).toBe("ignored");

    await disconnectConnection(deps, { tenantId, connectionId: conn.connectionId });
    const [left] = await q(
      tenantId,
      (tx) =>
        tx`select count(*)::int as n from public.encrypted_credentials where connection_id = ${conn.connectionId} and ciphertext is not null`,
    );
    expect(left!.n).toBe(0);
  });
});

describe("secrets", () => {
  it("never writes tokens or OAuth codes to logs", () => {
    const all = logLines.join("\n");
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toMatch(/mock-token-[0-9a-f]/);
    expect(all).not.toContain("mock-code-ok");
    expect(all).not.toContain("hx1.");
  });
});
