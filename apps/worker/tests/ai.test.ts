/**
 * AI replies against the local Supabase database (RLS-bound worker role), the
 * LOCAL MOCK Graph API and the LOCAL MOCK assistant/embeddings — or scripted
 * providers that misbehave on purpose. Proves: grounded answers are sent and
 * metered; a failed grounding check sends nothing and hands over; a take-over
 * during generation wins; jobs are idempotent; limits and provider outages fall
 * back to a human; tenants stay isolated.
 * Requires: Docker + `npm run setup`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, generateKey } from "@helixa/crypto";
import { MockEmbeddings } from "@helixa/ai/embeddings";
import { ChatError, MockChat, type ChatProvider } from "@helixa/ai/chat";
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
import { aiReply, aiTest, type AiDeps } from "../src/processors/ai-reply";
import { automationInbound } from "../src/processors/automation";
import { finalizeConnection } from "../src/processors/connection";
import { ingestWebhook } from "../src/processors/ingest";
import { indexKnowledgeSource } from "../src/processors/knowledge";
import { processEvent } from "../src/processors/process-event";
import { sendMessage } from "../src/processors/send";
import { sweep } from "../src/processors/sweep";
import { freshOwner, localEnv } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);
// LOCAL superuser, only to change platform-managed limits in a test.
const admin = postgres(env.adminDatabaseUrl, { max: 1, onnotice: () => {} });

const queued: { name: JobName; data: unknown }[] = [];
const enqueue: Enqueuer = {
  async add<K extends JobName>(name: K, data: JobMap[K]) {
    queued.push({ name, data });
  },
  async close() {},
};
const sends: MockSend[] = [];
const ai: AiDeps = {
  chat: new MockChat(),
  embeddings: new MockEmbeddings(),
  minSimilarity: 0.05,
  topK: 6,
};
const deps: Deps = {
  sql,
  graph: new GraphClient({
    version: "v27.0",
    appId: "1",
    appSecret: "ai-test-app-secret",
    fetch: createMockGraphFetch({ onSend: (s) => sends.push(s) }),
  }),
  keyring: createKeyring(generateKey(), 1),
  enqueue,
  log: createLogger("silent"),
  mock: true,
  knowledge: {
    embeddings: ai.embeddings,
    storage: { download: () => Promise.reject(new Error("unused")), remove: async () => {} },
    scan: null,
  },
  ai,
};

type Workspace = {
  client: SupabaseClient;
  tenantId: string;
  accountId: string;
  phoneNumberId: string;
};
let A: Workspace;
let B: Workspace;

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
  const client = await freshOwner(`ai-${label}`);
  const { id: tenantId } = await rpc<{ id: string }>(client, "create_tenant", {
    p_name: `AI ${label}`,
    p_slug: `itest-ai-${label}-${Date.now()}`,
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
  // New workspaces start with automation and the assistant on; these tests turn
  // them on themselves so each case is explicit.
  await admin`update public.automation_settings set enabled = false where tenant_id = ${tenantId}`;
  await admin`update public.assistant_configurations set enabled = false where tenant_id = ${tenantId}`;
  return { client, tenantId, accountId: ids.accountId, phoneNumberId: ids.phoneNumberId };
}

async function addFaq(w: Workspace, question: string, answer: string) {
  const sourceId = await rpc<string>(w.client, "create_faq_source", {
    p_tenant: w.tenantId,
    p_question: question,
    p_answer: answer,
  });
  const [s] = await withTenant(
    sql,
    w.tenantId,
    (tx) =>
      tx<
        { revision: number }[]
      >`select revision from public.knowledge_sources where id = ${sourceId}`,
  );
  await indexKnowledgeSource(
    deps,
    { tenantId: w.tenantId, sourceId, revision: s!.revision },
    { final: true },
  );
}

async function configure(w: Workspace, enabled: boolean, extra: Record<string, unknown> = {}) {
  await rpc(w.client, "update_assistant_configuration", {
    p_tenant: w.tenantId,
    p_enabled: enabled,
    p_display_name: "Ama",
    p_tone: "friendly",
    p_reply_language_mode: "match_customer",
    p_fixed_language: "en",
    p_business_description: "We sell rice cookers and kettles.",
    p_tenant_instructions: "",
    p_weak_context_action: "handover",
    p_send_handover_message: true,
    p_handover_message: null,
    ...extra,
  });
}

let customerSeq = 0;
/** A new customer writes; returns the queued ai.reply job for that message. */
async function customerSays(w: Workspace, text: string, waId?: string) {
  const who =
    waId ?? `9477${String(Date.now()).slice(-5)}${String(++customerSeq).padStart(2, "0")}`;
  queued.length = 0;
  const ids = await ingestWebhook(
    deps,
    JSON.stringify(
      mockInboundWebhook({
        accountId: w.accountId,
        phoneNumberId: w.phoneNumberId,
        from: { waId: who, bsuid: `LK.ai.${who}`, name: "Test Customer" },
        text,
      }),
    ),
  );
  for (const id of ids) await processEvent(deps, id);
  // Phase 7: automation runs first (off here) and clears the message for the AI.
  for (const j of queued.filter((x) => x.name === "automation.inbound")) {
    await automationInbound(deps, j.data as JobMap["automation.inbound"]);
  }
  const job = queued.find((j) => j.name === "ai.reply")?.data as JobMap["ai.reply"] | undefined;
  if (!job) throw new Error("no ai.reply job was queued");
  return { job, waId: who };
}

const state = (w: Workspace, conversationId: string) =>
  withTenant(sql, w.tenantId, async (tx) => {
    const [conv] = await tx<{ control_mode: string; version: number }[]>`
      select control_mode, version from public.conversations where id = ${conversationId}`;
    const messages = await tx<{ id: string; source: string; body: string; status: string }[]>`
      select id, source, body, status from public.messages
       where conversation_id = ${conversationId} and direction = 'outbound' order by created_at`;
    const usage = await tx<
      {
        outcome: string;
        model: string;
        mock: boolean;
        language: string;
        input_tokens: number;
        output_tokens: number;
        cost_usd: string | null;
        retrieval: { chunk_id: string; cited: boolean; similarity: number }[];
        flags: string[];
        error_code: string | null;
        reply_message_id: string | null;
      }[]
    >`select outcome, model, mock, language, input_tokens, output_tokens, cost_usd, retrieval, flags,
             error_code, reply_message_id
        from public.ai_usage_records where conversation_id = ${conversationId}
       order by created_at`;
    const events = await tx<{ kind: string; metadata: { reason?: string } }[]>`
      select kind, metadata from public.conversation_events where conversation_id = ${conversationId}`;
    return { conv: conv!, messages, usage, events };
  });

/** A provider that returns a fixed model reply (to test the guard and races). */
const scripted = (output: Record<string, unknown>, before?: () => Promise<void>): ChatProvider => ({
  model: "scripted-test",
  mock: true,
  async generate() {
    await before?.();
    return {
      output: {
        action: "answer",
        kind: "knowledge",
        language: "en",
        handover_reason: "none",
        ...output,
      },
      refusal: null,
      incomplete: false,
      usage: { inputTokens: 100, cachedTokens: 0, outputTokens: 20 },
      model: "scripted-test",
    };
  },
});

beforeAll(async () => {
  A = await workspace("a");
  B = await workspace("b");
  await addFaq(
    A,
    "How much is delivery to Kandy?",
    "Delivery to Kandy costs Rs. 350 and takes 2 working days.",
  );
  await addFaq(A, "What is the warranty?", "Every rice cooker has a one year warranty.");
});

afterAll(async () => {
  await Promise.all([sql.end({ timeout: 5 }), admin.end({ timeout: 5 })]);
});

describe("AI replies", () => {
  it("does nothing while the assistant is off", async () => {
    const { job } = await customerSays(A, "How much is delivery to Kandy?");
    expect(await aiReply(deps, ai, job, { final: false })).toBe("skipped:disabled");
    const s = await state(A, job.conversationId);
    expect(s.usage).toHaveLength(0);
    expect(s.messages).toHaveLength(0);
  });

  it("answers from the knowledge, records usage, and the send worker delivers it", async () => {
    await configure(A, true);
    const { job, waId } = await customerSays(A, "How much is delivery to Kandy?");
    expect(await aiReply(deps, ai, job, { final: false })).toBe("sent");

    const s = await state(A, job.conversationId);
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toMatchObject({ source: "ai", status: "pending" });
    expect(s.messages[0]!.body).toContain("Rs. 350");
    expect(s.usage).toHaveLength(1);
    const u = s.usage[0]!;
    expect(u).toMatchObject({
      outcome: "sent",
      model: "mock-extractive-1",
      mock: true,
      language: "en",
      reply_message_id: s.messages[0]!.id,
    });
    expect(Number(u.cost_usd)).toBe(0);
    expect(u.input_tokens).toBeGreaterThan(0);
    expect(u.retrieval.some((r) => r.cited)).toBe(true);
    expect(JSON.stringify(u.retrieval)).not.toContain("Kandy"); // references only, no text

    const send = queued.find((j) => j.name === "message.send")?.data as JobMap["message.send"];
    expect(send).toEqual({ tenantId: A.tenantId, messageId: s.messages[0]!.id });
    expect(await sendMessage(deps, send, { final: false })).toBe("sent");
    expect(sends.at(-1)).toMatchObject({ to: waId });
  });

  it("is idempotent: a repeated job never answers twice", async () => {
    const { job } = await customerSays(A, "What is the warranty?");
    expect(await aiReply(deps, ai, job, { final: false })).toBe("sent");
    expect(await aiReply(deps, ai, job, { final: false })).toBe("skipped:done");
    expect((await state(A, job.conversationId)).messages).toHaveLength(1);
  });

  it("answers a burst once, for the newest message", async () => {
    const first = await customerSays(A, "Hi there");
    const second = await customerSays(A, "What is the warranty?", first.waId);
    expect(second.job.conversationId).toBe(first.job.conversationId);
    expect(await aiReply(deps, ai, first.job, { final: false })).toBe("skipped:newer");
    expect(await aiReply(deps, ai, second.job, { final: false })).toBe("sent");
  });

  it("still answers after an automated welcome message", async () => {
    await admin`update public.automation_settings
                   set enabled = true, welcome_enabled = true, out_of_hours_enabled = false
                 where tenant_id = ${A.tenantId}`;
    try {
      const { job } = await customerSays(A, "How much is delivery to Kandy?");
      expect(await aiReply(deps, ai, job, { final: false })).toBe("sent");
      const sources = (await state(A, job.conversationId)).messages.map((m) => m.source);
      expect(sources).toEqual(["system", "ai"]);
    } finally {
      await admin`update public.automation_settings set enabled = false where tenant_id = ${A.tenantId}`;
    }
  });

  it("hands over (sending only the notice) when the knowledge has no answer", async () => {
    const { job } = await customerSays(A, "Do you sell microwave ovens?");
    expect(await aiReply(deps, ai, job, { final: false })).toBe("handover");
    const s = await state(A, job.conversationId);
    expect(s.conv.control_mode).toBe("human");
    expect(s.messages.map((m) => m.source)).toEqual(["system"]);
    expect(s.events).toEqual([
      expect.objectContaining({
        kind: "ai_handover",
        // The assistant's note for the team travels with the handover (LOCAL MOCK wording).
        metadata: {
          reason: "no_information",
          summary: "The customer wrote: Do you sell microwave ovens?",
        },
      }),
    ]);
    expect(s.usage[0]).toMatchObject({ outcome: "handover" });
    // Under human control the AI stays quiet.
    const next = await customerSays(A, "Hello?", undefined);
    expect(next.job.conversationId).not.toBe(job.conversationId);
  });

  it("sends nothing when grounding fails (an invented price) and hands over", async () => {
    const liar = {
      ...ai,
      chat: scripted({ reply: "Delivery to Kandy is Rs. 99 today only!", citations: ["K1"] }),
    };
    const { job } = await customerSays(A, "How much is delivery to Kandy?");
    expect(await aiReply(deps, liar, job, { final: false })).toBe("blocked");
    const s = await state(A, job.conversationId);
    expect(s.messages.filter((m) => m.source === "ai")).toHaveLength(0);
    expect(s.messages.map((m) => m.body).join(" ")).not.toContain("99");
    expect(s.conv.control_mode).toBe("human");
    expect(s.usage[0]).toMatchObject({ outcome: "blocked" });
    expect(s.usage[0]!.flags).toContain("unsupported_fact");
  });

  it("a take-over during generation wins: nothing is sent", async () => {
    let conversationId = "";
    const racer = {
      ...ai,
      chat: scripted({ reply: "Delivery to Kandy costs Rs. 350.", citations: ["K1"] }, async () => {
        await rpc(A.client, "take_over_conversation", { p_conversation: conversationId });
      }),
    };
    const { job } = await customerSays(A, "How much is delivery to Kandy?");
    conversationId = job.conversationId;
    expect(await aiReply(deps, racer, job, { final: false })).toBe("superseded");
    const s = await state(A, job.conversationId);
    expect(s.messages).toHaveLength(0);
    expect(s.usage[0]).toMatchObject({ outcome: "superseded" });
  });

  it("retries provider outages, then hands over on the final attempt", async () => {
    const down = {
      ...ai,
      chat: {
        model: "down",
        mock: true,
        generate: () => Promise.reject(new ChatError("quota", "AI provider quota exhausted.", 429)),
      },
    };
    const { job } = await customerSays(A, "What is the warranty?");
    const outage = {
      ...down,
      chat: { ...down.chat, generate: () => Promise.reject(new ChatError("transient", "x", 503)) },
    };
    await expect(aiReply(deps, outage, job, { final: false })).rejects.toThrow();
    expect((await state(A, job.conversationId)).usage).toHaveLength(0);
    expect(await aiReply(deps, down, job, { final: false })).toBe("error");
    const s = await state(A, job.conversationId);
    expect(s.usage[0]).toMatchObject({ outcome: "error", error_code: "AI_QUOTA" });
    expect(s.events[0]).toMatchObject({ metadata: { reason: "ai_unavailable" } });
  });

  it("hands over once the monthly reply limit is used up", async () => {
    await admin`update public.assistant_configurations set monthly_reply_limit = 0 where tenant_id = ${A.tenantId}`;
    try {
      const { job } = await customerSays(A, "How much is delivery to Kandy?");
      expect(await aiReply(deps, ai, job, { final: false })).toBe("skipped_limit");
      const s = await state(A, job.conversationId);
      expect(s.usage[0]).toMatchObject({ outcome: "skipped_limit", input_tokens: 0 });
      expect(s.messages.map((m) => m.source)).toEqual(["system"]);
    } finally {
      await admin`update public.assistant_configurations set monthly_reply_limit = 1000 where tenant_id = ${A.tenantId}`;
    }
  });

  it("never crosses tenants", async () => {
    await configure(B, true);
    const { job } = await customerSays(A, "How much is delivery to Kandy?");
    // A job claiming tenant B for tenant A's conversation finds nothing.
    expect(await aiReply(deps, ai, { ...job, tenantId: B.tenantId }, { final: false })).toBe(
      "skipped:no_conversation",
    );
    // B has no knowledge: its customers are handed over, never answered from A's.
    const b = await customerSays(B, "How much is delivery to Kandy?");
    expect(await aiReply(deps, ai, b.job, { final: false })).toBe("handover");
  });

  it("the sweeper re-queues a reply whose job was lost", async () => {
    const { job } = await customerSays(A, "What is the warranty?");
    await admin`update public.conversations set last_inbound_at = now() - interval '2 minutes' where id = ${job.conversationId}`;
    await admin`update public.messages set occurred_at = now() - interval '2 minutes' where id = ${job.messageId}`;
    queued.length = 0;
    await sweep(deps);
    expect(queued.filter((j) => j.name === "ai.reply").map((j) => j.data)).toContainEqual(job);
  });
});

describe("after a handover (assist)", () => {
  let C: Workspace;
  beforeAll(async () => {
    C = await workspace("assist");
    await addFaq(
      C,
      "How much is delivery to Kandy?",
      "Delivery to Kandy costs Rs. 350 and takes 2 working days.",
    );
    await configure(C, true);
  });

  /** The mock webhook time is whole seconds: move what happened so far back in time. */
  const earlier = (conversationId: string, by: string) =>
    admin`update public.messages
             set occurred_at = occurred_at - ${by}::interval, created_at = created_at - ${by}::interval
           where conversation_id = ${conversationId}`;

  /** Hand a fresh customer's conversation to the team with an unanswerable question. */
  async function handedOver() {
    const first = await customerSays(C, "Do you sell microwave ovens?");
    expect(await aiReply(deps, ai, first.job, { final: false })).toBe("handover");
    await earlier(first.job.conversationId, "5 seconds");
    return first;
  }

  it("is on by default with 10 idle minutes", async () => {
    const [row] = await withTenant(
      sql,
      C.tenantId,
      (tx) => tx<{ assist_after_handover: boolean; agent_idle_minutes: number }[]>`
        select assist_after_handover, agent_idle_minutes from public.assistant_configurations`,
    );
    expect(row).toEqual({ assist_after_handover: true, agent_idle_minutes: 10 });
  });

  it("answers a known question while nobody on the team has replied; the team keeps it", async () => {
    const first = await handedOver();
    const next = await customerSays(C, "How much is delivery to Kandy?", first.waId);
    expect(next.job.conversationId).toBe(first.job.conversationId);
    expect(await aiReply(deps, ai, next.job, { final: false })).toBe("sent");

    const s = await state(C, next.job.conversationId);
    expect(s.conv.control_mode).toBe("human");
    const reply = s.messages.find((m) => m.source === "ai")!;
    expect(reply.body).toContain("Rs. 350");
    const send = queued.find((j) => j.name === "message.send")?.data as JobMap["message.send"];
    expect(send.messageId).toBe(reply.id);
    expect(await sendMessage(deps, send, { final: false })).toBe("sent");
    expect(sends.at(-1)).toMatchObject({ to: first.waId });
  });

  it("when it is not sure, the customer is told again that someone will reply, not more than once in 10 minutes", async () => {
    // The owner gets personal WhatsApp alerts (a verified test number).
    await admin`insert into public.owner_notification_settings (tenant_id, phone_e164, verified_at)
                values (${C.tenantId}, '+94770000999', now())
                on conflict (tenant_id) do update set phone_e164 = excluded.phone_e164,
                                                       verified_at = excluded.verified_at, enabled = true`;
    const alerts = async (conversationId: string) =>
      admin<{ status: string; reason: string | null }[]>`
        select status, payload ->> 'reason' as reason from public.owner_notifications
         where conversation_id = ${conversationId} order by created_at`;
    const first = await handedOver();
    const conversationId = first.job.conversationId;
    expect(await alerts(conversationId)).toHaveLength(1); // the handover itself
    const before = (await state(C, conversationId)).messages.length;
    // Right after the handover notice: not repeated.
    const soon = await customerSays(C, "Do you sell toasters?", first.waId);
    expect(await aiReply(deps, ai, soon.job, { final: false })).toBe("handover");
    let s = await state(C, conversationId);
    expect(s.messages).toHaveLength(before);
    expect(s.events.filter((e) => e.kind === "ai_handover")).toHaveLength(1);
    expect(await alerts(conversationId)).toHaveLength(1); // no new alert either

    // A quarter of an hour later the customer writes again and still gets an answer.
    await earlier(conversationId, "15 minutes");
    const later = await customerSays(C, "Hello? Do you sell kettles?", first.waId);
    expect(await aiReply(deps, ai, later.job, { final: false })).toBe("handover");
    s = await state(C, conversationId);
    const notice = s.messages.at(-1)!;
    expect(notice.source).toBe("ai");
    expect(notice.body).toBe(
      "A member of our team will contact you about this. If there is anything else you would like to know, just ask.",
    );
    expect(s.conv.control_mode).toBe("human");
    expect(s.events.filter((e) => e.kind === "ai_handover")).toHaveLength(1);
    const send = queued.find((j) => j.name === "message.send")?.data as JobMap["message.send"];
    expect(send.messageId).toBe(notice.id);
    expect(await sendMessage(deps, send, { final: false })).toBe("sent");
    // The owner is told the customer is still waiting, once, and it is queued for delivery.
    const after = await alerts(conversationId);
    expect(after).toHaveLength(2);
    expect(after[1]).toEqual({ status: "queued", reason: "customer_waiting" });
    expect(queued.filter((j) => j.name === "baileys.notify").length).toBeGreaterThan(0);

    // While a team member is active the assistant says nothing at all.
    await earlier(conversationId, "15 minutes");
    await rpc(C.client, "send_text_message", {
      p_conversation: conversationId,
      p_body: "One moment.",
    });
    const busy = await customerSays(C, "And blenders?", first.waId);
    expect(await aiReply(deps, ai, busy.job, { final: false })).toBe("skipped:human");
    expect(await alerts(conversationId)).toHaveLength(2);
    await admin`delete from public.owner_notification_settings where tenant_id = ${C.tenantId}`;
  });

  it("never answers while a team member is active, and resumes after the idle time", async () => {
    const first = await handedOver();
    const conversationId = first.job.conversationId;
    await rpc(C.client, "send_text_message", {
      p_conversation: conversationId,
      p_body: "Let me check for you.",
    });
    const busy = await customerSays(C, "How much is delivery to Kandy?", first.waId);
    expect(await aiReply(deps, ai, busy.job, { final: false })).toBe("skipped:human");

    // The agent went quiet 15 minutes ago (idle time 10).
    await earlier(conversationId, "15 minutes");
    const later = await customerSays(C, "And delivery to Kandy?", first.waId);
    expect(await aiReply(deps, ai, later.job, { final: false })).toBe("sent");
  });

  it("drops an assist reply when a team member replies before it is sent", async () => {
    const first = await handedOver();
    const next = await customerSays(C, "How much is delivery to Kandy?", first.waId);
    expect(await aiReply(deps, ai, next.job, { final: false })).toBe("sent");
    const send = queued.find((j) => j.name === "message.send")?.data as JobMap["message.send"];
    await rpc(C.client, "send_text_message", {
      p_conversation: next.job.conversationId,
      p_body: "It is Rs. 350.",
    });
    expect(await sendMessage(deps, send, { final: false })).toBe("failed:SUPERSEDED");
  });

  it("stays silent after a handover when the owner turns it off", async () => {
    await rpc(C.client, "set_assistant_assist", {
      p_tenant: C.tenantId,
      p_enabled: false,
      p_idle_minutes: 10,
    });
    const first = await handedOver();
    const next = await customerSays(C, "How much is delivery to Kandy?", first.waId);
    expect(await aiReply(deps, ai, next.job, { final: false })).toBe("skipped:human");
  });
});

describe("the language of a chat", () => {
  let L: Workspace;
  beforeAll(async () => {
    L = await workspace("lang");
    await configure(L, true);
  });
  const languageOf = async (conversationId: string) =>
    (await state(L, conversationId)).usage.at(-1)!.language;

  it("is chosen from the customer's first clear message and kept when they switch", async () => {
    const first = await customerSays(L, "Kandy walata delivery kiyada?");
    await aiReply(deps, ai, first.job, { final: false });
    expect(await languageOf(first.job.conversationId)).toBe("singlish");

    const next = await customerSays(L, "How much is the delivery to Kandy please?", first.waId);
    await aiReply(deps, ai, next.job, { final: false });
    expect(await languageOf(next.job.conversationId)).toBe("singlish");
  });

  it("a greeting does not decide it: the first real message does", async () => {
    const hello = await customerSays(L, "Hi");
    await aiReply(deps, ai, hello.job, { final: false });
    const real = await customerSays(L, "ඩිලිවරි එකට කීයද?", hello.waId);
    await aiReply(deps, ai, real.job, { final: false });
    expect(await languageOf(real.job.conversationId)).toBe("si");
    const english = await customerSays(L, "Okay, and how long does it take to arrive?", hello.waId);
    await aiReply(deps, ai, english.job, { final: false });
    expect(await languageOf(english.job.conversationId)).toBe("si");
  });
});

describe("test console", () => {
  it("answers without sending and records test usage", async () => {
    const before = sends.length;
    const r = await aiTest(deps, ai, {
      tenantId: A.tenantId,
      userId: (await A.client.auth.getUser()).data.user!.id,
      question: "Kandy walata delivery kiyada?",
      requestId: "t1",
    });
    expect(r).toMatchObject({
      mock: true,
      decision: "send",
      language: "singlish",
      detected: "singlish",
    });
    expect(r.reply).toContain("Rs. 350");
    expect(r.passages.some((p) => p.cited)).toBe(true);
    expect(sends.length).toBe(before);
    const [row] = await withTenant(
      sql,
      A.tenantId,
      (tx) =>
        tx<
          { n: number }[]
        >`select count(*)::int as n from public.ai_usage_records where kind = 'test'`,
    );
    expect(row!.n).toBe(1);
  });
});

describe("reply timing and quick follow-ups", () => {
  it("records where the time went, without any message text", async () => {
    await configure(A, true);
    const { job } = await customerSays(A, "What is the warranty?");
    expect(await aiReply(deps, ai, job, { final: false })).toBe("sent");
    const send = queued.find((j) => j.name === "message.send")?.data as JobMap["message.send"];
    expect(await sendMessage(deps, send, { final: false })).toBe("sent");
    const [u] = await admin<{ timings: Record<string, number> }[]>`
      select timings from public.ai_usage_records where trigger_message_id = ${job.messageId}`;
    for (const key of [
      "queue_ms",
      "conversation_load_ms",
      "retrieval_ms",
      "embedding_ms",
      "vector_search_ms",
      "prompt_build_ms",
      "openai_total_ms",
      "processing_ms",
      "whatsapp_send_ms",
      "end_to_end_ms",
    ]) {
      expect(u!.timings[key], key).toBeGreaterThanOrEqual(0);
    }
    expect(Object.values(u!.timings).every((v) => typeof v === "number")).toBe(true);
    expect(JSON.stringify(u!.timings)).not.toMatch(/warranty|9477/i);

    // Another workspace's worker cannot touch this record.
    await withTenant(sql, B.tenantId, (tx) => tx`select app.ai_reply_sent(${send.messageId}, 5)`);
    const [again] = await admin<{ timings: Record<string, number> }[]>`
      select timings from public.ai_usage_records where trigger_message_id = ${job.messageId}`;
    expect(again!.timings).toEqual(u!.timings);
  });

  it("answers a customer who writes in the same second as the previous reply", async () => {
    await configure(A, true);
    const first = await customerSays(A, "What is the warranty?");
    expect(await aiReply(deps, ai, first.job, { final: false })).toBe("sent");
    // WhatsApp times customer messages in whole seconds; our reply is timed to
    // the millisecond. Place the reply just inside the current second, so the
    // next customer message is stamped earlier than it although it came later.
    await admin`
      update public.messages set occurred_at = date_trunc('second', clock_timestamp()) + interval '1 millisecond'
       where conversation_id = ${first.job.conversationId} and direction = 'outbound'`;
    const second = await customerSays(A, "How much is delivery to Kandy?", first.waId);
    expect(second.job.conversationId).toBe(first.job.conversationId);
    expect(await aiReply(deps, ai, second.job, { final: false })).toBe("sent");
    const s = await state(A, second.job.conversationId);
    expect(s.messages.at(-1)!.body).toContain("Rs. 350");
  });
});
