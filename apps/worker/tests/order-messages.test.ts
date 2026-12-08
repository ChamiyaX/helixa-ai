/**
 * Order updates to the customer, against the local Supabase database
 * (RLS-bound worker role) and the LOCAL MOCK Graph API: when staff move a
 * WhatsApp order on, one fixed message goes into that conversation, in the
 * workspace's language, once; it is skipped for a customer who opted out; and
 * the sweeper is what queues the job.
 * Requires: Docker + `npm run setup`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, generateKey } from "@helixa/crypto";
import { MockEmbeddings } from "@helixa/ai/embeddings";
import type { Enqueuer, JobMap, JobName } from "@helixa/jobs";
import { GraphClient } from "@helixa/meta/graph";
import { createMockGraphFetch, mockInboundWebhook, mockSignupIds } from "@helixa/meta/mock";
import { createSql } from "../src/db";
import { createLogger } from "../src/logger";
import type { Deps } from "../src/deps";
import type { AiDeps } from "../src/processors/ai-reply";
import { finalizeConnection } from "../src/processors/connection";
import { ingestWebhook } from "../src/processors/ingest";
import { sendOrderCustomerMessage } from "../src/processors/order-message";
import { processEvent } from "../src/processors/process-event";
import { sweep } from "../src/processors/sweep";
import { freshOwner, localEnv } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);
const admin = postgres(env.adminDatabaseUrl, { max: 1, onnotice: () => {} });

const queued: { name: JobName; data: unknown }[] = [];
const enqueue: Enqueuer = {
  async add<K extends JobName>(name: K, data: JobMap[K]) {
    queued.push({ name, data });
  },
  async close() {},
};
const deps: Deps = {
  sql,
  graph: new GraphClient({
    version: "v27.0",
    appId: "1",
    appSecret: "order-messages-test-app-secret",
    fetch: createMockGraphFetch({ onSend: () => {} }),
  }),
  keyring: createKeyring(generateKey(), 1),
  enqueue,
  log: createLogger("silent"),
  mock: true,
  knowledge: {
    embeddings: new MockEmbeddings(),
    storage: { download: () => Promise.reject(new Error("unused")), remove: async () => {} },
    scan: null,
  },
  ai: undefined as unknown as AiDeps,
};

let client: SupabaseClient;
let tenantId: string;
let accountId: string;
let phoneNumberId: string;
let productId: string;
const nullArg = null as unknown as string;

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

let seq = 0;
/** A customer writes on WhatsApp; returns their conversation and contact. */
async function customer(): Promise<{ conversationId: string; contactId: string; waId: string }> {
  const waId = `9475${String(Date.now()).slice(-5)}${String(++seq).padStart(2, "0")}`;
  const ids = await ingestWebhook(
    deps,
    JSON.stringify(
      mockInboundWebhook({
        accountId,
        phoneNumberId,
        from: { waId, bsuid: `LK.ocm.${waId}`, name: "Nimal" },
        text: "hi",
      }),
    ),
  );
  for (const id of ids) await processEvent(deps, id);
  const [row] = await admin<{ id: string; contact_id: string }[]>`
    select c.id, c.contact_id from public.conversations c
      join public.contacts ct on ct.id = c.contact_id
     where c.tenant_id = ${tenantId} and ct.wa_id = ${waId}`;
  if (!row) throw new Error("no conversation was created");
  return { conversationId: row.id, contactId: row.contact_id, waId };
}

/** An order placed in that conversation, as the assistant places it. */
async function whatsappOrder(conversationId: string, waId: string) {
  const [row] = await admin<{ id: string }[]>`
    select app.place_order(${tenantId}, 'whatsapp',
      ${admin.json({ name: "Nimal Perera", phone: `+${waId}` })},
      ${admin.json([{ product_id: productId, quantity: 1 }])},
      null, ${admin.json({ line1: "12 Galle Road", city: "Colombo" })},
      'cod', null, 0, ${`ocm-${conversationId}-${++seq}`}, ${conversationId}, null) as id`;
  const [o] = await admin<{ order_number: string }[]>`
    select order_number from public.orders where id = ${row!.id}`;
  return { orderId: row!.id, orderNumber: o!.order_number };
}

const step = (orderId: string, status: string) =>
  rpc("set_order_status", {
    p_tenant: tenantId,
    p_order: orderId,
    p_status: status,
    p_reason: nullArg,
  });

async function update(orderId: string, status: string) {
  const [row] = await admin<
    { id: string; state: string; reason: string | null; body: string | null }[]
  >`
    select q.id, q.state, q.reason, m.body
      from public.order_customer_messages q left join public.messages m on m.id = q.message_id
     where q.order_id = ${orderId} and q.status = ${status}`;
  return row;
}

beforeAll(async () => {
  client = await freshOwner("ocm");
  ({ id: tenantId } = await rpc<{ id: string }>("create_tenant", {
    p_name: "Order messages",
    p_slug: `itest-ocm-${Date.now()}`,
  }));
  const ids = mockSignupIds();
  accountId = ids.accountId;
  phoneNumberId = ids.phoneNumberId;
  const state = await rpc<string>("start_whatsapp_signup", { p_tenant: tenantId });
  const connectionId = await rpc<string>("begin_whatsapp_connection", {
    p_tenant: tenantId,
    p_state: state,
    p_business_id: ids.businessId,
    p_messaging_account_id: ids.accountId,
    p_phone_number_id: ids.phoneNumberId,
    p_is_mock: true,
  });
  expect(
    await finalizeConnection(
      deps,
      { tenantId, connectionId, code: "mock-code-ok" },
      { final: false },
    ),
  ).toBe("connected");
  productId = await rpc<string>("save_product", {
    p_tenant: tenantId,
    p_product: nullArg,
    p_data: { name: "Mug", price: 800, status: "active", track_inventory: false },
  });
  await rpc("save_delivery_zone", {
    p_tenant: tenantId,
    p_zone: nullArg,
    p_data: { name: "Colombo", fee: 350, is_default: true },
  });
}, 60_000);

afterAll(async () => {
  await Promise.all([sql.end({ timeout: 5 }), admin.end({ timeout: 5 })]);
});

describe("order updates to the customer", () => {
  it("sends nothing while the switch is off", async () => {
    // A new store starts with order updates on; this owner switched them off.
    await rpc("set_customer_order_messages", { p_tenant: tenantId, p_enabled: false });
    const c = await customer();
    const o = await whatsappOrder(c.conversationId, c.waId);
    await step(o.orderId, "confirmed");
    expect(await update(o.orderId, "confirmed")).toBeUndefined();
  });

  it("tells the customer once, in the conversation the order came from", async () => {
    await rpc("set_customer_order_messages", { p_tenant: tenantId, p_enabled: true });
    const c = await customer();
    const o = await whatsappOrder(c.conversationId, c.waId);
    await step(o.orderId, "confirmed");
    const row = await update(o.orderId, "confirmed");
    expect(row?.state).toBe("queued");

    queued.length = 0;
    const job = { tenantId, id: row!.id };
    expect(await sendOrderCustomerMessage(deps, job)).toBe("sent");
    const sent = await update(o.orderId, "confirmed");
    expect(sent?.state).toBe("sent");
    expect(sent?.body).toBe(`Your order *${o.orderNumber}* has been confirmed. Thank you!`);
    const sends = queued.filter((j) => j.name === "message.send");
    expect(sends).toHaveLength(1);
    const [message] = await admin<{ conversation_id: string; status: string; purpose: string }[]>`
      select conversation_id, status, purpose from public.messages
       where id = ${(sends[0]!.data as JobMap["message.send"]).messageId}`;
    expect(message).toEqual({
      conversation_id: c.conversationId,
      status: "pending",
      purpose: "order_update",
    });

    // The same job again (a retry) does nothing.
    queued.length = 0;
    expect(await sendOrderCustomerMessage(deps, job)).toBe("noop");
    expect(queued).toHaveLength(0);
    const [count] = await admin<{ n: number }[]>`
      select count(*)::int as n from public.messages
       where conversation_id = ${c.conversationId} and purpose = 'order_update'`;
    expect(count?.n).toBe(1);
  });

  it("uses the workspace's language and is queued by the sweeper", async () => {
    await admin`update public.tenant_settings set default_language = 'si' where tenant_id = ${tenantId}`;
    const c = await customer();
    const o = await whatsappOrder(c.conversationId, c.waId);
    await step(o.orderId, "confirmed");
    await step(o.orderId, "ready_to_ship");
    await step(o.orderId, "shipped");
    const shipped = await update(o.orderId, "shipped");

    queued.length = 0;
    await sweep(deps);
    const jobs = queued
      .filter((j) => j.name === "order.customer_message")
      .map((j) => j.data as JobMap["order.customer_message"])
      .filter((j) => j.tenantId === tenantId);
    expect(jobs.map((j) => j.id)).toContain(shipped!.id);

    // "Confirmed" is out of date by now: only the current step is sent.
    const outcomes: Record<string, string> = {};
    for (const j of jobs) outcomes[j.id] = await sendOrderCustomerMessage(deps, j);
    expect(outcomes[shipped!.id]).toBe("sent");
    expect((await update(o.orderId, "confirmed"))?.reason).toBe("SUPERSEDED");
    expect((await update(o.orderId, "shipped"))?.body).toBe(
      `ඔබගේ ඇණවුම *${o.orderNumber}* දැන් එවලා තියෙන්නේ.`,
    );
    await admin`update public.tenant_settings set default_language = 'en' where tenant_id = ${tenantId}`;
  });

  it("is skipped for a customer who opted out", async () => {
    const c = await customer();
    const o = await whatsappOrder(c.conversationId, c.waId);
    await admin`update public.contacts set opted_out_at = now() where id = ${c.contactId}`;
    await step(o.orderId, "confirmed");
    const row = await update(o.orderId, "confirmed");
    queued.length = 0;
    expect(await sendOrderCustomerMessage(deps, { tenantId, id: row!.id })).toBe(
      "skipped:OPTED_OUT",
    );
    expect(queued).toHaveLength(0);
    expect((await update(o.orderId, "confirmed"))?.body).toBeNull();
  });
});
