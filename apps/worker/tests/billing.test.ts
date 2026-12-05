/**
 * Phase 8 service gates against the local Supabase database (RLS-bound worker
 * role) and the LOCAL MOCK Graph API. Proves: a lapsed subscription stops the AI,
 * automation and follow-ups while STOP and people's replies still work; a
 * suspended workspace sends nothing at all; the plan's AI reply limit applies.
 * Requires: Docker + `npm run setup`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, generateKey } from "@helixa/crypto";
import { MockEmbeddings } from "@helixa/ai/embeddings";
import { MockChat } from "@helixa/ai/chat";
import { OPT_OUT_CONFIRMATION } from "@helixa/core/automation";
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
import { aiReply } from "../src/processors/ai-reply";
import { automationInbound, sendFollowUp } from "../src/processors/automation";
import { finalizeConnection } from "../src/processors/connection";
import { ingestWebhook } from "../src/processors/ingest";
import { processEvent } from "../src/processors/process-event";
import { sendMessage } from "../src/processors/send";
import { freshOwner, localEnv } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);
// LOCAL superuser: only to change subscription dates, plans and workspace status.
const admin = postgres(env.adminDatabaseUrl, { max: 1, onnotice: () => {} });

const queued: { name: JobName; data: unknown }[] = [];
const enqueue: Enqueuer = {
  async add<K extends JobName>(name: K, data: JobMap[K]) {
    queued.push({ name, data });
  },
  async close() {},
};
const sends: MockSend[] = [];
const ai = { chat: new MockChat(), embeddings: new MockEmbeddings(), minSimilarity: 0.05, topK: 6 };
const deps: Deps = {
  sql,
  graph: new GraphClient({
    version: "v27.0",
    appId: "1",
    appSecret: "billing-test-app-secret",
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

let W: { client: SupabaseClient; tenantId: string; accountId: string; phoneNumberId: string };

async function rpc<T>(fn: string, args: Record<string, unknown>, client = W.client): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code });
  return data as T;
}

let seq = 0;
const newCustomer = () => `9479${String(Date.now()).slice(-5)}${String(++seq).padStart(2, "0")}`;

/** A customer writes; automation runs; queued sends are delivered. */
async function customerSays(waId: string, text: string) {
  queued.length = 0;
  const ids = await ingestWebhook(
    deps,
    JSON.stringify(
      mockInboundWebhook({
        accountId: W.accountId,
        phoneNumberId: W.phoneNumberId,
        from: { waId, bsuid: `LK.bill.${waId}`, name: "Nimal" },
        text,
      }),
    ),
  );
  for (const id of ids) await processEvent(deps, id);
  const job = queued.find((j) => j.name === "automation.inbound")?.data as
    JobMap["automation.inbound"] | undefined;
  if (!job) throw new Error("no automation job was queued");
  queued.length = 0;
  const before = sends.length;
  const outcome = await automationInbound(deps, job);
  const aiJob = queued.find((j) => j.name === "ai.reply")?.data as JobMap["ai.reply"] | undefined;
  for (const j of queued.filter((x) => x.name === "message.send")) {
    await sendMessage(deps, j.data as JobMap["message.send"], { final: true });
  }
  const conversationId = await withTenant(sql, W.tenantId, async (tx) => {
    const [m] = await tx<{ conversation_id: string }[]>`
      select conversation_id from public.messages where id = ${job.messageId}`;
    return m!.conversation_id;
  });
  return { job, outcome, aiJob, conversationId, sent: sends.slice(before).map((s) => s.body) };
}

const lapse = () =>
  admin`update public.subscriptions set status = 'trialing', trial_ends_at = now() - interval '1 hour',
          current_period_end = null where tenant_id = ${W.tenantId}`;
const restore = async () => {
  await admin`update public.subscriptions set status = 'trialing', trial_ends_at = now() + interval '10 days',
                plan_id = 'trial', current_period_end = null where tenant_id = ${W.tenantId}`;
  await admin`update public.tenants set status = 'active' where id = ${W.tenantId}`;
};

beforeAll(async () => {
  const client = await freshOwner("billing");
  const { id: tenantId } = await rpc<{ id: string }>(
    "create_tenant",
    { p_name: "Billing Co", p_slug: `itest-bill-${Date.now()}` },
    client,
  );
  const ids = mockSignupIds();
  const state = await rpc<string>("start_whatsapp_signup", { p_tenant: tenantId }, client);
  const connectionId = await rpc<string>(
    "begin_whatsapp_connection",
    {
      p_tenant: tenantId,
      p_state: state,
      p_business_id: ids.businessId,
      p_messaging_account_id: ids.accountId,
      p_phone_number_id: ids.phoneNumberId,
      p_is_mock: true,
    },
    client,
  );
  expect(
    await finalizeConnection(
      deps,
      { tenantId, connectionId, code: "mock-code-ok" },
      { final: false },
    ),
  ).toBe("connected");
  W = { client, tenantId, accountId: ids.accountId, phoneNumberId: ids.phoneNumberId };

  // Automation (welcome, follow-ups) and the assistant are on.
  await rpc("update_automation_settings", {
    p_tenant: tenantId,
    p_enabled: true,
    p_welcome_enabled: true,
    p_welcome_message: "Welcome to {{business_name}}!",
    p_out_of_hours_enabled: false,
    p_out_of_hours_message: "",
    p_ai_active_when: "always",
    p_business_hours: Object.fromEntries(
      ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["00:00", "24:00"]]]),
    ),
    p_closures: [],
    p_followups_enabled: true,
  });
  await rpc("update_assistant_configuration", {
    p_tenant: tenantId,
    p_enabled: true,
    p_display_name: "Ama",
    p_tone: "friendly",
    p_reply_language_mode: "match_customer",
    p_fixed_language: "en",
    p_business_description: "",
    p_tenant_instructions: "",
    p_weak_context_action: "handover",
    p_send_handover_message: false,
    p_handover_message: "",
  });
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await admin.end({ timeout: 5 });
});

describe("service gates", () => {
  it("a new workspace is on the trial and in service", async () => {
    const [s] = await admin<{ plan_id: string; status: string; state: string }[]>`
      select plan_id, status, app.service_state(tenant_id) as state
        from public.subscriptions where tenant_id = ${W.tenantId}`;
    expect(s).toEqual({ plan_id: "trial", status: "trialing", state: "active" });
    const first = await customerSays(newCustomer(), "Hello");
    expect(first.sent).toEqual(["Welcome to Billing Co!"]);
    expect(first.aiJob).toBeDefined();
  });

  it("a lapsed subscription stops AI and automation; STOP and people's replies still work", async () => {
    await lapse();
    try {
      const waId = newCustomer();
      const r = await customerSays(waId, "Hello, price?");
      expect(r.outcome).toBe("service_paused");
      expect(r.sent).toEqual([]);
      expect(r.aiJob).toBeUndefined();
      // Even a forced AI job does nothing.
      expect(
        await aiReply(
          deps,
          ai,
          { tenantId: W.tenantId, conversationId: r.conversationId, messageId: r.job.messageId },
          { final: true },
        ),
      ).toBe("skipped:service_paused");

      // A person can still reply.
      const messageId = await rpc<string>("send_text_message", {
        p_conversation: r.conversationId,
        p_body: "Hi, a person here.",
      });
      expect(await sendMessage(deps, { tenantId: W.tenantId, messageId }, { final: true })).toBe(
        "sent",
      );

      // STOP still opts out and confirms once.
      const stop = await customerSays(waId, "STOP");
      expect(stop.outcome).toBe("opted_out");
      expect(stop.sent).toEqual([OPT_OUT_CONFIRMATION]);
    } finally {
      await restore();
    }
  });

  it("follow-ups due while the subscription has lapsed are skipped, not sent", async () => {
    const r = await customerSays(newCustomer(), "Hello");
    const id = await rpc<string>("schedule_follow_up", {
      p_conversation: r.conversationId,
      p_send_at: new Date(Date.now() + 3_600_000).toISOString(),
      p_body: "Checking in",
      p_template: null,
      p_params: null,
      p_cancel_on_reply: false,
      p_request_key: `bill-fu-${Date.now()}`,
    });
    await admin`update public.scheduled_messages set send_at = now() - interval '1 minute' where id = ${id}`;
    await lapse();
    try {
      const before = sends.length;
      expect(await sendFollowUp(deps, { tenantId: W.tenantId, followUpId: id })).toBe(
        "skipped:SERVICE_PAUSED",
      );
      expect(sends.length).toBe(before);
      const [f] = await admin<{ status: string; reason: string }[]>`
        select status, reason from public.scheduled_messages where id = ${id}`;
      expect(f).toEqual({ status: "skipped", reason: "SERVICE_PAUSED" });
    } finally {
      await restore();
    }
  });

  it("a suspended workspace sends nothing at all (opt-outs are still recorded)", async () => {
    const waId = newCustomer();
    const hello = await customerSays(waId, "Hello");
    await admin`update public.tenants set status = 'suspended' where id = ${W.tenantId}`;
    try {
      const r = await customerSays(waId, "Anyone there?");
      expect(r.outcome).toBe("service_suspended");
      expect(r.sent).toEqual([]);

      // A message already waiting is not sent.
      const [m] = await admin<{ id: string }[]>`
        insert into public.messages (tenant_id, conversation_id, direction, source, body, status)
        values (${W.tenantId}, ${hello.conversationId}, 'outbound', 'agent', 'queued before', 'pending')
        returning id`;
      expect(
        await sendMessage(deps, { tenantId: W.tenantId, messageId: m!.id }, { final: true }),
      ).toBe("failed:SUSPENDED");

      const stop = await customerSays(waId, "STOP");
      expect(stop.outcome).toBe("opted_out");
      expect(stop.sent).toEqual([]);
      const [c] = await admin<{ opted_out_at: Date | null }[]>`
        select opted_out_at from public.contacts where tenant_id = ${W.tenantId} and wa_id = ${waId}`;
      expect(c!.opted_out_at).not.toBeNull();
    } finally {
      await restore();
    }
  });

  it("the plan's monthly AI reply limit applies", async () => {
    await admin`insert into public.plans (id, name, max_ai_replies_month, is_public)
                values ('itest_no_ai', 'No AI replies (test)', 0, false) on conflict (id) do nothing`;
    await admin`update public.subscriptions set plan_id = 'itest_no_ai' where tenant_id = ${W.tenantId}`;
    try {
      const r = await customerSays(newCustomer(), "How much is delivery?");
      expect(r.aiJob).toBeDefined();
      expect(await aiReply(deps, ai, r.aiJob!, { final: false })).toBe("skipped_limit");
    } finally {
      await restore();
    }
  });
});
