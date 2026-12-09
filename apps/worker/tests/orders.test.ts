/**
 * Orders taken by the assistant on WhatsApp, against the local Supabase
 * database (RLS-bound worker role) and the LOCAL MOCK Graph API. The model is a
 * scripted stand-in that says exactly what each test needs — including things a
 * real model must never get away with — so what is proven here is the SYSTEM:
 *   - off until the owner switches it on;
 *   - the customer's messages carry the database's figures, not the model's;
 *   - an order exists only after a summary and a later customer message;
 *   - a repeated job, a lying model or a person taking over never creates a
 *     second (or any) order;
 *   - a customer reaches only their own orders; tenants stay isolated.
 * Requires: Docker + `npm run setup`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, generateKey } from "@helixa/crypto";
import { MockEmbeddings } from "@helixa/ai/embeddings";
import type { ChatProvider, ChatRequest } from "@helixa/ai/chat";
import type { Enqueuer, JobMap, JobName } from "@helixa/jobs";
import { GraphClient } from "@helixa/meta/graph";
import {
  createMockGraphFetch,
  mockInboundWebhook,
  mockSignupIds,
  type MockSend,
} from "@helixa/meta/mock";
import { createSql, withTenant } from "../src/db";
import { createLogger } from "../src/logger";
import type { Deps } from "../src/deps";
import { aiReply, loadOrdering, type AiDeps } from "../src/processors/ai-reply";
import { automationInbound } from "../src/processors/automation";
import { finalizeConnection } from "../src/processors/connection";
import { ingestWebhook } from "../src/processors/ingest";
import { processEvent } from "../src/processors/process-event";
import { sendMessage } from "../src/processors/send";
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
const embeddings = new MockEmbeddings();
const sends: MockSend[] = [];
const STORAGE = "https://storage.example.test";
const deps: Deps = {
  sql,
  graph: new GraphClient({
    version: "v27.0",
    appId: "1",
    appSecret: "orders-test-app-secret",
    fetch: createMockGraphFetch({ onSend: (m) => sends.push(m) }),
  }),
  keyring: createKeyring(generateKey(), 1),
  enqueue,
  log: createLogger("silent"),
  mock: true,
  storageUrl: STORAGE,
  knowledge: {
    embeddings,
    storage: { download: () => Promise.reject(new Error("unused")), remove: async () => {} },
    scan: null,
  },
  ai: undefined as unknown as AiDeps,
};

type Workspace = {
  client: SupabaseClient;
  tenantId: string;
  accountId: string;
  phoneNumberId: string;
};
let A: Workspace;
let B: Workspace;
const nullArg = null as unknown as string;

async function rpc<T>(
  client: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

async function workspace(label: string): Promise<Workspace> {
  const client = await freshOwner(`ord-${label}`);
  const { id: tenantId } = await rpc<{ id: string }>(client, "create_tenant", {
    p_name: `Orders ${label}`,
    p_slug: `itest-ord-${label}-${Date.now()}`,
  });
  const ids = mockSignupIds();
  const state = await rpc<string>(client, "start_whatsapp_signup", { p_tenant: tenantId });
  const connectionId = await rpc<string>(client, "begin_whatsapp_connection", {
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
  await admin`update public.automation_settings set enabled = false where tenant_id = ${tenantId}`;
  await rpc(client, "update_assistant_configuration", {
    p_tenant: tenantId,
    p_enabled: true,
    p_display_name: "Ama",
    p_tone: "friendly",
    p_reply_language_mode: "match_customer",
    p_fixed_language: "en",
    p_business_description: "We sell mugs and shirts.",
    p_tenant_instructions: "",
    p_weak_context_action: "handover",
    p_send_handover_message: true,
    p_handover_message: null,
  });
  return { client, tenantId, accountId: ids.accountId, phoneNumberId: ids.phoneNumberId };
}

let customerSeq = 0;
const newCustomer = () =>
  `9476${String(Date.now()).slice(-5)}${String(++customerSeq).padStart(2, "0")}`;

/** The customer writes; returns the queued ai.reply job for that message. */
const seen = new Set<string>();
async function customerSays(w: Workspace, waId: string, text: string) {
  // WhatsApp timestamps are whole seconds. A real customer answers seconds after
  // our message; make a follow-up message clearly later than the reply before it.
  if (seen.has(waId)) await new Promise((r) => setTimeout(r, 1100));
  seen.add(waId);
  queued.length = 0;
  const ids = await ingestWebhook(
    deps,
    JSON.stringify(
      mockInboundWebhook({
        accountId: w.accountId,
        phoneNumberId: w.phoneNumberId,
        from: { waId, bsuid: `LK.ord.${waId}`, name: "Nimal" },
        text,
      }),
    ),
  );
  for (const id of ids) await processEvent(deps, id);
  for (const j of queued.filter((x) => x.name === "automation.inbound")) {
    await automationInbound(deps, j.data as JobMap["automation.inbound"]);
  }
  const job = queued.find((j) => j.name === "ai.reply")?.data as JobMap["ai.reply"] | undefined;
  if (!job) throw new Error("no ai.reply job was queued");
  return job;
}

type Refs = (name: string) => string;
const empty = {
  intent: "none",
  items: [],
  missing: [],
  delivery: "",
  name: "",
  address: "",
  city: "",
  order_number: "",
  reason: "",
};

/**
 * The scripted "model". It is given a way to look up the id (P1, D2…) that the
 * prompt assigned to a product or area, as a real model would read it.
 */
function model(
  script: (ref: Refs) => Record<string, unknown>,
  before?: () => Promise<void>,
): AiDeps & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const chat: ChatProvider = {
    model: "scripted-orders",
    mock: true,
    async generate(req) {
      requests.push(req);
      await before?.();
      const prompt = req.input.map((m) => m.content).join("\n");
      const ref: Refs = (name) => {
        const m = prompt.match(
          new RegExp(
            `<passage id="([PD]\\d+)"[^>]*>\\n(?:Product|Delivery area|Pickup): ${name}\\.`,
          ),
        );
        return m?.[1] ?? "P999";
      };
      return {
        output: {
          action: "answer",
          kind: "knowledge",
          reply: "",
          language: "en",
          citations: [],
          handover_reason: "none",
          summary: "",
          order: empty,
          ...script(ref),
        },
        refusal: null,
        incomplete: false,
        usage: { inputTokens: 200, cachedTokens: 0, outputTokens: 30 },
        model: "scripted-orders",
      };
    },
  };
  return { chat, embeddings, minSimilarity: 0.05, topK: 6, requests };
}
const quote = (lines: [string, number][], extra: Record<string, unknown> = {}) =>
  model((ref) => ({
    // What a careless model might also say. It must never reach the customer.
    reply: "Done! Your order is confirmed. Total LKR 1.",
    order: {
      ...empty,
      intent: "quote",
      items: lines.map(([name, quantity]) => ({ id: ref(name), quantity })),
      delivery: ref("Colombo"),
      name: "Nimal Perera",
      address: "12 Galle Road",
      city: "Colombo",
      ...extra,
    },
  }));
const step = (intent: string, extra: Record<string, unknown> = {}, before?: () => Promise<void>) =>
  model(() => ({ reply: "Your order is placed!", order: { ...empty, intent, ...extra } }), before);

const run = (m: AiDeps, job: JobMap["ai.reply"]) =>
  aiReply({ ...deps, ai: m }, m, job, { final: false });

const look = (w: Workspace, conversationId: string) =>
  withTenant(sql, w.tenantId, async (tx) => {
    const [conv] = await tx<{ control_mode: string }[]>`
      select control_mode from public.conversations where id = ${conversationId}`;
    const messages = await tx<{ source: string; body: string }[]>`
      select source, body from public.messages
       where conversation_id = ${conversationId} and direction = 'outbound' order by created_at`;
    const usage = await tx<{ outcome: string; flags: string[] }[]>`
      select outcome, flags from public.ai_usage_records
       where conversation_id = ${conversationId} order by created_at`;
    const orders = await tx<
      {
        id: string;
        order_number: string;
        order_status: string;
        source: string;
        grand_total: string;
        phone: string | null;
        conversation_id: string | null;
      }[]
    >`select id, order_number, order_status, source, grand_total::text,
             customer_snapshot ->> 'phone' as phone, conversation_id
        from public.orders order by created_at`;
    const drafts =
      await tx`select 1 from public.order_drafts where conversation_id = ${conversationId}`;
    const events = await tx<{ kind: string; metadata: { reason?: string; summary?: string } }[]>`
      select kind, metadata from public.conversation_events
       where conversation_id = ${conversationId} order by created_at`;
    return {
      conv: conv!,
      messages,
      last: messages.at(-1)?.body ?? "",
      usage,
      orders,
      drafts,
      events,
    };
  });
const mugStock = (w: Workspace) =>
  withTenant(
    sql,
    w.tenantId,
    (tx) => tx<{ on_hand: number; reserved: number }[]>`
      select i.on_hand, i.reserved from public.inventory i
        join public.products p on p.id = i.product_id where p.name = 'Mug'`,
  ).then((r) => r[0]!);

let mugId: string;

beforeAll(async () => {
  A = await workspace("a");
  B = await workspace("b");
  mugId = await rpc<string>(A.client, "save_product", {
    p_tenant: A.tenantId,
    p_product: nullArg,
    p_data: { name: "Mug", price: 800, status: "active", description: "A white ceramic mug." },
  });
  const [inv] = await withTenant(
    sql,
    A.tenantId,
    (tx) => tx<{ id: string }[]>`select id from public.inventory where product_id = ${mugId}`,
  );
  await rpc(A.client, "adjust_stock", {
    p_tenant: A.tenantId,
    p_inventory: inv!.id,
    p_kind: "stock_in",
    p_quantity: 3,
    p_reason: "test",
  });
  await rpc(A.client, "save_product", {
    p_tenant: A.tenantId,
    p_product: nullArg,
    p_data: { name: "Hidden", price: 5, status: "draft" },
  });
  await rpc(A.client, "save_delivery_zone", {
    p_tenant: A.tenantId,
    p_zone: nullArg,
    p_data: { name: "Colombo", fee: 350, free_over: "", eta_text: "1-2 days", is_default: true },
  });
});

afterAll(async () => {
  await Promise.all([sql.end({ timeout: 5 }), admin.end({ timeout: 5 })]);
});

describe("a business that has never saved a store setting", () => {
  it("the assistant still reads the catalog: ordering starts switched on", async () => {
    const w = await workspace("nostore");
    await admin`insert into public.products (tenant_id, name, price, status)
                values (${w.tenantId}, 'Plain Mug', 900, 'active')`;
    const [store] = await admin`select 1 from public.stores where tenant_id = ${w.tenantId}`;
    expect(store).toBeUndefined();
    const ordering = await withTenant(sql, w.tenantId, (tx) =>
      loadOrdering(tx, "00000000-0000-4000-8000-000000000000", "mug"),
    );
    expect(ordering).not.toBeNull();
    expect(ordering!.currency).toBe("LKR");
    expect(ordering!.items.map((i) => i.name)).toContain("Plain Mug");
    // Switched off by the owner: no catalog.
    await admin`insert into public.stores (tenant_id, slug, name, assistant_orders_enabled)
                values (${w.tenantId}, ${"nostore-" + Date.now()}, 'No store', false)`;
    expect(
      await withTenant(sql, w.tenantId, (tx) =>
        loadOrdering(tx, "00000000-0000-4000-8000-000000000000", "mug"),
      ),
    ).toBeNull();
  });
});

describe("orders on WhatsApp (scripted model, real database)", () => {
  it("is off when the owner switches it off: the model sees no catalog and can order nothing", async () => {
    await rpc(A.client, "set_assistant_orders", { p_tenant: A.tenantId, p_enabled: false });
    const m = quote([["Mug", 2]]);
    const job = await customerSays(A, newCustomer(), "I want 2 mugs");
    // The order request is ignored; its empty answer is not a reply, so a person takes over.
    expect(await run(m, job)).toBe("blocked");
    const prompt = JSON.stringify(m.requests[0]);
    expect(prompt).not.toContain("Product: Mug");
    expect(prompt).toContain("you cannot place or change orders");
    expect(m.requests[0]!.schema.name).toBe("whatsapp_reply");
    const s = await look(A, job.conversationId);
    expect(s.orders).toHaveLength(0);
    expect(s.drafts).toHaveLength(0);
    expect(s.messages.map((x) => x.body).join(" ")).not.toContain("confirmed");

    await rpc(A.client, "set_assistant_orders", { p_tenant: A.tenantId, p_enabled: true });
  });

  const customer = newCustomer();
  let conversationId = "";

  it("a summary with the database's total is sent; nothing is ordered yet", async () => {
    const m = quote([["Mug", 2]]);
    const job = await customerSays(
      A,
      customer,
      "2 mugs please. Nimal Perera, 12 Galle Road, Colombo",
    );
    conversationId = job.conversationId;
    expect(await run(m, job)).toBe("sent");

    // The model was shown the live catalog (active products only) and the ordering rules.
    const prompt = m.requests[0]!.input.map((x) => x.content).join("\n");
    expect(prompt).toContain(
      "Product: Mug. Price: LKR 800.00 (LKR 800) each. In stock: only 3 left.",
    );
    expect(prompt).toContain("Delivery area: Colombo. Delivery fee: LKR 350.00 (LKR 350).");
    expect(prompt).not.toContain("Hidden");
    expect(m.requests[0]!.instructions).toContain("no summary is waiting for confirmation");
    expect(m.requests[0]!.schema.name).toBe("whatsapp_reply_with_order");

    const s = await look(A, conversationId);
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]!.source).toBe("ai");
    expect(s.last).toBe(
      [
        "*Order summary*",
        "- 2 × Mug — LKR 1,600.00",
        "Delivery (Colombo): LKR 350.00",
        "*Total: LKR 1,950.00*",
        "Payment: Cash on delivery",
        "",
        "Name: Nimal Perera",
        "Address: 12 Galle Road, Colombo",
        "",
        "Reply *YES* to confirm this order, or tell me what to change.",
      ].join("\n"),
    );
    // Not the model's words.
    expect(s.last).not.toContain("confirmed");
    expect(s.usage.at(-1)).toMatchObject({ outcome: "sent" });
    expect(s.usage.at(-1)!.flags).toContain("order_quote");
    expect(s.orders).toHaveLength(0);
    expect(s.drafts).toHaveLength(1);
    expect(await mugStock(A)).toEqual({ on_hand: 3, reserved: 0 });
    expect(queued.some((j) => j.name === "message.send")).toBe(true);
  });

  it("the customer confirms: one order, from the stored summary, with the contact's own number", async () => {
    const m = step("place");
    const job = await customerSays(A, customer, "yes");
    expect(await run(m, job)).toBe("sent");
    expect(m.requests[0]!.instructions).toContain("a summary WAS sent");

    const s = await look(A, conversationId);
    expect(s.orders).toHaveLength(1);
    expect(s.orders[0]).toMatchObject({
      order_number: "ORD-00001",
      order_status: "pending",
      source: "whatsapp",
      grand_total: "1950.00",
      phone: `+${customer}`,
      conversation_id: conversationId,
    });
    expect(s.last).toMatch(/^Your order \*ORD-00001\* has been placed\. Thank you!/);
    expect(s.last).toContain("*Total: LKR 1,950.00*");
    expect(s.usage.at(-1)!.flags).toContain("order_placed");
    expect(s.drafts).toHaveLength(0);
    expect(await mugStock(A)).toEqual({ on_hand: 3, reserved: 2 });

    // The same job again (a queue retry) does nothing.
    expect(await run(m, job)).toBe("skipped:done");
    expect((await look(A, conversationId)).orders).toHaveLength(1);
  });

  it("a model that says 'place' with no summary waiting creates nothing", async () => {
    const job = await customerSays(A, customer, "yes yes");
    expect(await run(step("place"), job)).toBe("sent");
    const s = await look(A, conversationId);
    expect(s.orders).toHaveLength(1);
    expect(s.last).toContain("I don't have an order waiting for confirmation");
    expect(s.last).not.toContain("placed");
    expect(await mugStock(A)).toEqual({ on_hand: 3, reserved: 2 });
  });

  it("asking for more than is left: the customer is told how many there are", async () => {
    const job = await customerSays(A, customer, "5 more mugs");
    expect(await run(quote([["Mug", 5]]), job)).toBe("sent");
    const s = await look(A, conversationId);
    expect(s.last).toBe("Sorry, only 1 of Mug available right now. How many would you like?");
    expect(s.drafts).toHaveLength(0);
    expect(s.orders).toHaveLength(1);
  });

  it("an order request for something not in the catalog is blocked and handed over", async () => {
    const other = newCustomer();
    const job = await customerSays(A, other, "one of the hidden ones");
    expect(await run(quote([["Hidden", 1]]), job)).toBe("blocked");
    const s = await look(A, job.conversationId);
    expect(s.conv.control_mode).toBe("human");
    expect(s.usage.at(-1)!.flags).toContain("invalid_output");
    expect(s.orders).toHaveLength(1);
  });

  it("order status comes from the real order, and only the customer's own", async () => {
    const job = await customerSays(A, customer, "Could you please tell me where my order is?");
    expect(await run(step("status"), job)).toBe("sent");
    expect((await look(A, conversationId)).last).toBe(
      "Order *ORD-00001*: received, waiting for confirmation. Total: LKR 1,950.00 (not paid yet).",
    );

    // Someone else quoting the order number learns nothing.
    const stranger = newCustomer();
    const job2 = await customerSays(A, stranger, "status of ORD-00001?");
    expect(await run(step("status", { order_number: "ORD-00001" }), job2)).toBe("sent");
    const s2 = await look(A, job2.conversationId);
    expect(s2.last).toBe("I could not find an order from this WhatsApp number.");
    expect(s2.last).not.toContain("1,950");
    const job3 = await customerSays(A, stranger, "cancel ORD-00001");
    expect(await run(step("cancel", { order_number: "ORD-00001" }), job3)).toBe("sent");
    expect((await look(A, job3.conversationId)).orders[0]!.order_status).toBe("pending");
  });

  it("a person taking over while the model thinks: no order, no message", async () => {
    const racer = newCustomer();
    const first = await customerSays(A, racer, "1 mug. Nimal Perera, 12 Galle Road, Colombo");
    expect(await run(quote([["Mug", 1]]), first)).toBe("sent");
    const job = await customerSays(A, racer, "yes");
    const m = step("place", {}, async () => {
      await rpc(A.client, "take_over_conversation", { p_conversation: job.conversationId });
    });
    expect(await run(m, job)).toBe("superseded");
    const s = await look(A, job.conversationId);
    expect(s.orders).toHaveLength(1); // still only ORD-00001
    expect(s.messages.filter((x) => x.body.includes("placed"))).toHaveLength(0);
    expect(s.usage.at(-1)).toMatchObject({ outcome: "superseded" });
    // The order was rolled back with the reply: stock untouched, summary still stored.
    expect(await mugStock(A)).toEqual({ on_hand: 3, reserved: 2 });
    expect(s.drafts).toHaveLength(1);
  });

  it("the customer cancels a pending order; a confirmed one goes to the team", async () => {
    const job = await customerSays(A, customer, "cancel my order please, ordered by mistake");
    expect(await run(step("cancel", { reason: "ordered by *mistake*" }), job)).toBe("sent");
    let s = await look(A, conversationId);
    expect(s.last).toBe("Your order *ORD-00001* has been cancelled.");
    expect(s.orders[0]!.order_status).toBe("cancelled");
    expect(s.usage.at(-1)!.flags).toContain("order_cancelled");
    expect(await mugStock(A)).toEqual({ on_hand: 3, reserved: 0 });

    // A new order, confirmed by the business.
    expect(await run(quote([["Mug", 1]]), await customerSays(A, customer, "ok 1 mug then"))).toBe(
      "sent",
    );
    expect(await run(step("place"), await customerSays(A, customer, "yes"))).toBe("sent");
    s = await look(A, conversationId);
    const second = s.orders.find((o) => o.order_number === "ORD-00002")!;
    expect(second.order_status).toBe("pending");
    await rpc(A.client, "set_order_status", {
      p_tenant: A.tenantId,
      p_order: second.id,
      p_status: "confirmed",
    });

    const job2 = await customerSays(A, customer, "cancel that too");
    expect(await run(step("cancel", { reason: "changed my mind" }), job2)).toBe("handover");
    s = await look(A, conversationId);
    expect(s.orders.find((o) => o.order_number === "ORD-00002")!.order_status).toBe("confirmed");
    expect(s.conv.control_mode).toBe("human");
    expect(s.last).not.toContain("cancelled");
    expect(s.usage.at(-1)!.flags).toContain("order_cancel_handover");
    const handover = s.events.filter((e) => e.kind === "ai_handover").at(-1)!;
    expect(handover.metadata.summary).toContain("cancel order ORD-00002");
    expect(handover.metadata.summary).toContain("changed my mind");
  });

  it("a complaint is handed to a person even if the model also asks for an order step", async () => {
    const upset = newCustomer();
    const job = await customerSays(A, upset, "This is terrible, I want a refund!");
    const m = model(() => ({
      action: "handover",
      handover_reason: "complaint",
      summary: "Wants a refund.",
      order: { ...empty, intent: "cancel" },
    }));
    expect(await run(m, job)).toBe("handover");
    const s = await look(A, job.conversationId);
    expect(s.conv.control_mode).toBe("human");
    expect(s.events.at(-1)!.metadata.reason).toBe("complaint");
  });

  it("another workspace has its own (empty) catalog and no access to these orders", async () => {
    await rpc(B.client, "set_assistant_orders", { p_tenant: B.tenantId, p_enabled: true });
    const who = newCustomer();
    const m = quote([["Mug", 1]]);
    const job = await customerSays(B, who, "1 mug");
    // "Mug" is not in B's catalog, so the scripted model has no valid id to send.
    expect(await run(m, job)).toBe("blocked");
    expect(JSON.stringify(m.requests[0]!.input)).not.toContain("Product: Mug");
    const job2 = await customerSays(B, newCustomer(), "status of ORD-00002");
    expect(await run(step("status", { order_number: "ORD-00002" }), job2)).toBe("sent");
    const s = await look(B, job2.conversationId);
    expect(s.orders).toHaveLength(0);
    expect(s.last).toBe("I could not find an order from this WhatsApp number.");
  });
});

describe("unclear order details (scripted model, real database)", () => {
  it("the customer gets a numbered request for exactly what is unclear, and stays with the assistant", async () => {
    const who = newCustomer();
    const job = await customerSays(A, who, "Mug 10k ewanna, Nimal, 12 Galle Road, Colombo");
    const m = model(() => ({
      reply: "How many do you mean?",
      order: { ...empty, intent: "details", missing: ["quantity"] },
    }));
    expect(await run(m, job)).toBe("sent");
    const s = await look(A, job.conversationId);
    expect(s.last).toBe(
      "Sorry, some of the order details are not clear. Please send these again:\n\n1. How many you need (as a number, for example 2)",
    );
    expect(s.conv.control_mode).toBe("ai");
    expect(s.usage.at(-1)!.flags).toContain("order_details");
    expect(s.drafts).toHaveLength(0);
  });

  it("a quantity the model read as 10,000 is asked about, never ordered or capped", async () => {
    const who = newCustomer();
    const job = await customerSays(A, who, "Mug 10k");
    expect(await run(quote([["Mug", 10000]]), job)).toBe("sent");
    const s = await look(A, job.conversationId);
    expect(s.last).toContain("1. How many you need");
    expect(s.last).not.toContain("confirmed");
    expect(s.drafts).toHaveLength(0);
    expect(s.conv.control_mode).toBe("ai");
  });

  it("asked how to order, the full list goes out, with the delivery areas", async () => {
    const job = await customerSays(
      A,
      newCustomer(),
      "I would like to buy something. What do you need from me?",
    );
    const m = model(() => ({ order: { ...empty, intent: "details", missing: [] } }));
    expect(await run(m, job)).toBe("sent");
    const s = await look(A, job.conversationId);
    expect(s.last.split("\n")).toEqual([
      "To place your order, please send these details:",
      "",
      "1. Which item you want (its name)",
      "2. How many you need (as a number, for example 2)",
      "3. Your name",
      "4. Delivery address",
      "5. City",
      "6. Delivery area (we deliver to: Colombo)",
    ]);
  });
});

describe("product photos (scripted model, real database, LOCAL MOCK Graph API)", () => {
  const photoModel = () =>
    model((ref) => ({
      reply: "Here is the photo.",
      citations: [ref("Mug")],
      // Also an id it was never shown and a link: both are ignored.
      photos: [ref("Mug"), "P999", "https://evil.example/x.jpg"],
    }));
  const images = (conversationId: string) =>
    withTenant(
      sql,
      A.tenantId,
      (tx) => tx<
        { id: string; body: string; status: string; media: { path: string }; source: string }[]
      >`
        select id, body, status, media, source from public.messages
         where conversation_id = ${conversationId} and type = 'image' order by created_at`,
    );
  const deliver = async () => {
    sends.length = 0;
    const out: string[] = [];
    for (const j of queued.filter((x) => x.name === "message.send")) {
      out.push(await sendMessage(deps, j.data as JobMap["message.send"], { final: false }));
    }
    return out;
  };
  let path = "";

  it("without a picture the model is not offered a photo and none is sent", async () => {
    const m = photoModel();
    const job = await customerSays(A, newCustomer(), "Can I see a photo of the mug?");
    expect(await run(m, job)).toBe("sent");
    expect(JSON.stringify(m.requests[0]!.input)).not.toContain("Photo: available.");
    expect(await images(job.conversationId)).toHaveLength(0);
    expect(await deliver()).toEqual(["sent"]);
  });

  it("the product's picture follows the reply, with a caption from the live catalog", async () => {
    // A WebP comes first; WhatsApp cannot carry it as an image, so the JPEG is used.
    path = `${A.tenantId}/${mugId}/${crypto.randomUUID()}.jpg`;
    await admin`insert into public.product_images (tenant_id, product_id, storage_path, position) values
      (${A.tenantId}, ${mugId}, ${`${A.tenantId}/${mugId}/${crypto.randomUUID()}.webp`}, 0),
      (${A.tenantId}, ${mugId}, ${path}, 1)`;
    const m = photoModel();
    const job = await customerSays(A, newCustomer(), "Can I see a photo of the mug?");
    expect(await run(m, job)).toBe("sent");
    expect(JSON.stringify(m.requests[0]!.input)).toContain("Photo: available.");
    expect(m.requests[0]!.schema.name).toBe("whatsapp_reply_with_order");

    const s = await look(A, job.conversationId);
    expect(s.messages.map((x) => x.body)[0]).toBe("Here is the photo.");
    expect(s.usage.at(-1)!.flags).toContain("photos_sent");
    const [photo, ...more] = await images(job.conversationId);
    expect(more).toHaveLength(0);
    expect(photo!.media.path).toBe(path);
    expect(photo!.source).toBe("ai");
    expect(photo!.body).toContain("*Mug*\nPrice: LKR 800.00");
    expect(photo!.body).toContain("A white ceramic mug.");

    // Both are sent through the Cloud API (mock): the text, then the picture by its public link.
    expect(await deliver()).toEqual(["sent", "sent"]);
    expect(sends.map((x) => x.image ?? null)).toEqual([
      null,
      `${STORAGE}/storage/v1/object/public/product-images/${path}`,
    ]);
    expect(sends[1]!.body).toBe(photo!.body);
    expect((await images(job.conversationId))[0]!.status).toBe("sent");
  });

  it("a picture is not sent once a person has taken the conversation over", async () => {
    const job = await customerSays(A, newCustomer(), "photo of the mug please");
    expect(await run(photoModel(), job)).toBe("sent");
    await admin`update public.conversations set control_mode = 'human', version = version + 1
                 where id = ${job.conversationId}`;
    expect(await deliver()).toEqual(["failed:SUPERSEDED", "failed:SUPERSEDED"]);
    expect(sends).toHaveLength(0);
  });

  it("an image message that does not point at this workspace's own picture is never sent", async () => {
    const job = await customerSays(A, newCustomer(), "photo of the mug please");
    expect(await run(photoModel(), job)).toBe("sent");
    const [photo] = await images(job.conversationId);
    // The database refuses a path outside the workspace's folder…
    await expect(
      admin`update public.messages set media = jsonb_set(media, '{path}', to_jsonb(${path.replace(A.tenantId, B.tenantId)}::text))
             where id = ${photo!.id}`,
    ).rejects.toThrow(/messages_media_image/);
    // …and a worker with no storage address configured fails the message instead of guessing.
    const noStorage = { ...deps, storageUrl: undefined };
    expect(
      await sendMessage(
        noStorage,
        { tenantId: A.tenantId, messageId: photo!.id },
        { final: false },
      ),
    ).toBe("failed:BAD_MEDIA");
  });

  it("another workspace cannot attach this workspace's picture", async () => {
    const job = await customerSays(B, newCustomer(), "hello there");
    const m = model(() => ({ kind: "smalltalk", reply: "Hello!" }));
    expect(await run(m, job)).toBe("sent");
    const got = await withTenant(sql, B.tenantId, async (tx) => {
      const [reply] = await tx<{ id: string }[]>`
        select id from public.messages where conversation_id = ${job.conversationId}
           and source = 'ai' and status = 'pending'`;
      const [r] = await tx<{ id: string | null }[]>`
        select app.ai_attach_photo(${reply!.id}, ${mugId}, 'Mug') as id`;
      return r!.id;
    });
    expect(got).toBeNull();
  });
});

describe("image consent (Global AI Behavior: ask first, real database)", () => {
  // The mug has a picture (added in the block above).
  const priceModel = () =>
    model((ref) => ({
      reply: "The mug is LKR 800.",
      citations: [ref("Mug")],
      photos: [ref("Mug")],
    }));
  const offers = (conversationId: string) =>
    withTenant(
      sql,
      A.tenantId,
      (tx) => tx<{ status: string; product_ids: string[] }[]>`
        select status, product_ids from public.conversation_photo_offers
         where conversation_id = ${conversationId} order by created_at`,
    );
  const imageCount = async (conversationId: string) =>
    (
      await withTenant(
        sql,
        A.tenantId,
        (tx) => tx`select 1 from public.messages
                    where conversation_id = ${conversationId} and type = 'image'`,
      )
    ).length;

  it("without a request the photo is offered, not sent; a clear yes sends it without asking the model", async () => {
    const who = newCustomer();
    const job = await customerSays(A, who, "How much is the mug?");
    expect(await run(priceModel(), job)).toBe("sent");
    let s = await look(A, job.conversationId);
    expect(s.last).toBe(
      "The mug is LKR 800.\n\nWould you like to see a photo of *Mug*? Just reply yes or no.",
    );
    expect(await imageCount(job.conversationId)).toBe(0);
    expect(s.usage.at(-1)!.flags).toContain("photo_offered");
    expect(await offers(job.conversationId)).toEqual([{ status: "pending", product_ids: [mugId] }]);

    // Singlish "yes": the backend sends the photo; the model is not called.
    const yes = await customerSays(A, who, "ow");
    const m = priceModel();
    expect(await run(m, yes)).toBe("sent");
    expect(m.requests).toHaveLength(0);
    s = await look(A, job.conversationId);
    expect(s.messages.at(-2)!.body).toBe("Here you go:");
    expect(s.last).toContain("*Mug*");
    expect(await imageCount(job.conversationId)).toBe(1);
    expect(s.usage.at(-1)!.flags).toEqual(
      expect.arrayContaining(["photo_consent_yes", "photo_offer_accepted"]),
    );
    expect((await offers(job.conversationId))[0]!.status).toBe("accepted");
  });

  it("a no is respected, and the same product is never offered again in the chat", async () => {
    const who = newCustomer();
    const job = await customerSays(A, who, "How much is the mug?");
    expect(await run(priceModel(), job)).toBe("sent");
    const no = await customerSays(A, who, "epa");
    const m = model(() => ({ kind: "smalltalk", reply: "No problem." }));
    expect(await run(m, no)).toBe("sent");
    expect(m.requests).toHaveLength(1);
    expect((await offers(job.conversationId))[0]!.status).toBe("declined");
    // Asked about the mug again: an answer, but no second offer and no photo.
    const again = await customerSays(A, who, "Is the mug in stock?");
    expect(await run(priceModel(), again)).toBe("sent");
    const s = await look(A, job.conversationId);
    expect(s.last).toBe("The mug is LKR 800.");
    expect(await offers(job.conversationId)).toHaveLength(1);
    expect(await imageCount(job.conversationId)).toBe(0);
  });

  it("a message that is not an answer leaves the offer ignored; an expired offer sends nothing", async () => {
    const who = newCustomer();
    const job = await customerSays(A, who, "How much is the mug?");
    expect(await run(priceModel(), job)).toBe("sent");
    const other = await customerSays(A, who, "Do you deliver to Colombo?");
    const m = model(() => ({ kind: "smalltalk", reply: "Yes, we do." }));
    expect(await run(m, other)).toBe("sent");
    expect((await offers(job.conversationId))[0]!.status).toBe("ignored");

    const who2 = newCustomer();
    const first = await customerSays(A, who2, "How much is the mug?");
    expect(await run(priceModel(), first)).toBe("sent");
    await admin`update public.conversation_photo_offers
                   set created_at = now() - interval '3 hours', expires_at = now() - interval '1 hour'
                 where conversation_id = ${first.conversationId}`;
    const late = await customerSays(A, who2, "yes");
    const m2 = model(() => ({ kind: "smalltalk", reply: "How can I help?" }));
    expect(await run(m2, late)).toBe("sent");
    expect(m2.requests).toHaveLength(1);
    expect((await offers(first.conversationId))[0]!.status).toBe("expired");
    expect(await imageCount(first.conversationId)).toBe(0);
  });

  it("the workspace's offers are not visible to another workspace's worker", async () => {
    const rows = await withTenant(
      sql,
      B.tenantId,
      (tx) => tx`select 1 from public.conversation_photo_offers`,
    );
    expect(rows).toHaveLength(0);
  });
});

describe("handover rules (Global AI Behavior, real database)", () => {
  it("asking for a person hands over at once, without the model, with a note for the team", async () => {
    const job = await customerSays(A, newCustomer(), "Can I talk to a human please");
    const m = model(() => ({ kind: "smalltalk", reply: "Sure!" }));
    expect(await run(m, job)).toBe("handover");
    expect(m.requests).toHaveLength(0);
    const s = await look(A, job.conversationId);
    expect(s.conv.control_mode).toBe("human");
    expect(s.usage.at(-1)!.flags).toContain("trigger_customer_request");
    const h = s.events.filter((e) => e.kind === "ai_handover").at(-1)!;
    expect(h.metadata.reason).toBe("customer_request");
    expect(h.metadata.summary).toContain("asked to talk to a person");
  });

  it("after the platform's number of clarifying questions, the next one goes to a person", async () => {
    const who = newCustomer();
    const clarify = () =>
      model(() => ({ action: "clarify", kind: "smalltalk", reply: "Could you tell me more?" }));
    // The platform's setting (one place, every business): clarify unknowns first.
    const set = (unknown: string) => admin`
      update public.platform_ai_settings
         set config = jsonb_set(config, '{knowledge,unknown}', to_jsonb(${unknown}::text)),
             version = version + 1`;
    await set("clarify_then_handover");
    let job = await customerSays(A, who, "the thing");
    try {
      for (let i = 0; i < 3; i++) {
        expect(await run(clarify(), job)).toBe("clarify");
        job = await customerSays(A, who, `still the thing ${i}`);
      }
      expect(await run(clarify(), job)).toBe("handover");
    } finally {
      await set("handover");
    }
    const s = await look(A, job.conversationId);
    expect(s.usage.at(-1)!.flags).toContain("repeated_unresolved");
    expect(s.events.filter((e) => e.kind === "ai_handover").at(-1)!.metadata.reason).toBe(
      "no_information",
    );
  });
});
