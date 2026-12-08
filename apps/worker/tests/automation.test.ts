/**
 * Phase 7 automation against the local Supabase database (RLS-bound worker
 * role) and the LOCAL MOCK Graph API. Proves: STOP/START are honoured and an
 * opted-out contact never receives anything else (automation, AI, agents,
 * follow-ups, templates); welcome, keyword rules, out-of-hours replies and lead
 * capture work once each (dedupe); the AI only answers messages automation
 * clears; follow-up scheduling and sending are idempotent and re-checked at
 * send time; templates sync from Meta; Meta marketing preferences are applied.
 * Requires: Docker + `npm run setup`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, generateKey } from "@helixa/crypto";
import { MockEmbeddings } from "@helixa/ai/embeddings";
import { MockChat } from "@helixa/ai/chat";
import { OPT_IN_CONFIRMATION, OPT_OUT_CONFIRMATION } from "@helixa/core/automation";
import type { Enqueuer, JobMap, JobName } from "@helixa/jobs";
import { GraphClient } from "@helixa/meta/graph";
import {
  createMockGraphFetch,
  mockInboundWebhook,
  mockSignupIds,
  mockUserPreferencesWebhook,
  type MockSend,
} from "@helixa/meta/mock";
import { createSql, withTenant } from "../src/db";
import { createLogger } from "../src/logger";
import type { Deps } from "../src/deps";
import { aiReply } from "../src/processors/ai-reply";
import { automationInbound, sendFollowUp, syncTemplates } from "../src/processors/automation";
import { finalizeConnection } from "../src/processors/connection";
import { ingestWebhook } from "../src/processors/ingest";
import { processEvent } from "../src/processors/process-event";
import { sendMessage } from "../src/processors/send";
import { sweep } from "../src/processors/sweep";
import { freshOwner, localEnv } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);
// LOCAL superuser: only to move times into the past (due follow-ups, stale jobs).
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
    appSecret: "automation-test-app-secret",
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
  connectionId: string;
  accountId: string;
  phoneNumberId: string;
};
let W: Workspace;

async function rpc<T>(fn: string, args: Record<string, unknown>, client = W.client): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code });
  return data as T;
}

// Times in Asia/Colombo (UTC+05:30); business open 09:00–18:00 every day.
const OPEN = () => new Date("2026-12-07T06:00:00Z"); // Mon 11:30
const CLOSED_EVENING = () => new Date("2026-12-07T14:00:00Z"); // Mon 19:30
const CLOSED_NIGHT = () => new Date("2026-12-07T20:00:00Z"); // Tue 01:30, same closed period
const CLOSED_NEXT_DAY = () => new Date("2026-12-08T14:00:00Z"); // Tue 19:30, a new period
const ALL_WEEK = Object.fromEntries(
  ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, [["09:00", "18:00"]]]),
);

async function settings(over: Record<string, unknown> = {}) {
  await rpc("update_automation_settings", {
    p_tenant: W.tenantId,
    p_enabled: true,
    p_welcome_enabled: true,
    p_welcome_message: "Welcome to {{business_name}}, {{customer_name}}!",
    p_out_of_hours_enabled: true,
    p_out_of_hours_message: "We are closed. We open again {{next_opening}}.",
    p_ai_active_when: "always",
    p_business_hours: ALL_WEEK,
    p_closures: [],
    p_followups_enabled: true,
    ...over,
  });
}

let seq = 0;
const newCustomer = () => `9478${String(Date.now()).slice(-5)}${String(++seq).padStart(2, "0")}`;

/** A customer writes; automation runs (with `clock`), then queued sends are delivered. */
async function customerSays(waId: string, text: string, clock = OPEN) {
  queued.length = 0;
  const ids = await ingestWebhook(
    deps,
    JSON.stringify(
      mockInboundWebhook({
        accountId: W.accountId,
        phoneNumberId: W.phoneNumberId,
        from: { waId, bsuid: `LK.auto.${waId}`, name: "Nimal" },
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
  const outcome = await automationInbound(deps, job, clock);
  const aiJob = queued.find((j) => j.name === "ai.reply")?.data as JobMap["ai.reply"] | undefined;
  for (const j of queued.filter((x) => x.name === "message.send")) {
    await sendMessage(deps, j.data as JobMap["message.send"], { final: true });
  }
  return { job, outcome, aiJob, sent: sends.slice(before).map((s) => s.body) };
}

const contactOf = (waId: string) =>
  withTenant(sql, W.tenantId, async (tx) => {
    const [c] = await tx<
      {
        id: string;
        opted_out_at: Date | null;
        follow_up_consent_at: Date | null;
        marketing_opted_out_at: Date | null;
        conversation_id: string;
      }[]
    >`
      select ct.id, ct.opted_out_at, ct.follow_up_consent_at, ct.marketing_opted_out_at,
             c.id as conversation_id
        from public.contacts ct join public.conversations c on c.contact_id = ct.id
       where ct.wa_id = ${waId}`;
    return c!;
  });

beforeAll(async () => {
  const client = await freshOwner("automation");
  const { id: tenantId } = await rpc<{ id: string }>(
    "create_tenant",
    { p_name: "Automation Co", p_slug: `itest-auto-${Date.now()}` },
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
  // New workspaces start with automation on; these tests start from "off".
  await admin`update public.automation_settings set enabled = false where tenant_id = ${tenantId}`;
  W = {
    client,
    tenantId,
    connectionId,
    accountId: ids.accountId,
    phoneNumberId: ids.phoneNumberId,
  };
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
  await admin.end({ timeout: 5 });
});

describe("opt-out", () => {
  it("honours STOP even with automation off, and nothing else reaches the contact", async () => {
    const waId = newCustomer();
    const first = await customerSays(waId, "Hello");
    expect(first.outcome).toBe("automation_off");
    expect(first.aiJob).toBeDefined(); // automation off: the AI may decide

    const stop = await customerSays(waId, "STOP");
    expect(stop.outcome).toBe("opted_out");
    expect(stop.sent).toEqual([OPT_OUT_CONFIRMATION]);
    expect(stop.aiJob).toBeUndefined();
    const c = await contactOf(waId);
    expect(c.opted_out_at).not.toBeNull();

    // Every later path is blocked.
    await settings();
    const later = await customerSays(waId, "price please");
    expect(later.outcome).toBe("opted_out");
    expect(later.sent).toEqual([]);
    expect(later.aiJob).toBeUndefined();
    // Even a forced AI job (assistant on) decides nothing.
    await rpc("update_assistant_configuration", {
      p_tenant: W.tenantId,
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
    expect(
      await aiReply(
        deps,
        ai,
        { tenantId: W.tenantId, conversationId: c.conversation_id, messageId: later.job.messageId },
        { final: true },
      ),
    ).toBe("skipped:automation");
    await expect(
      rpc("send_text_message", { p_conversation: c.conversation_id, p_body: "hi?" }),
    ).rejects.toMatchObject({ code: "HX015" });
    await expect(
      rpc("schedule_follow_up", {
        p_conversation: c.conversation_id,
        p_send_at: new Date(Date.now() + 3600_000).toISOString(),
        p_body: "hi?",
        p_template: null,
        p_params: null,
        p_cancel_on_reply: true,
        p_request_key: `req-optout-${seq}`,
      }),
    ).rejects.toMatchObject({ code: "HX015" });
    // A message queued by any other route is refused by the send worker.
    const [m] = await admin<{ id: string }[]>`
      insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status)
      values (${W.tenantId}, ${c.conversation_id}, 'outbound', 'system', 'text', 'sneaky', 'pending')
      returning id`;
    expect(
      await sendMessage(deps, { tenantId: W.tenantId, messageId: m!.id }, { final: true }),
    ).toBe("failed:OPTED_OUT");
    const delivered = sends.filter((s) => s.to === waId).map((s) => s.body);
    expect(delivered).toEqual([OPT_OUT_CONFIRMATION]);

    // A repeated STOP is not answered again; START resumes.
    expect((await customerSays(waId, "stop")).sent).toEqual([]);
    const start = await customerSays(waId, "START");
    expect(start.outcome).toBe("opted_in");
    expect(start.sent).toEqual([OPT_IN_CONFIRMATION]);
    expect((await contactOf(waId)).opted_out_at).toBeNull();
  });
});

describe("welcome, keywords, business hours", () => {
  beforeAll(async () => {
    await settings();
    await rpc("save_keyword_rule", {
      p_tenant: W.tenantId,
      p_id: null,
      p_name: "Refunds",
      p_keywords: ["refund", "money back"],
      p_action: "reply_and_handover",
      p_reply: "Sorry to hear that, {{customer_name}}. A team member will help you.",
      p_enabled: true,
      p_position: 0,
    });
  });

  it("welcomes a new customer once, then lets the AI answer", async () => {
    const waId = newCustomer();
    const a = await customerSays(waId, "Hi there");
    expect(a.sent).toEqual(["Welcome to Automation Co, Nimal!"]);
    expect(a.aiJob).toBeDefined();
    const b = await customerSays(waId, "Do you deliver?");
    expect(b.sent).toEqual([]);
    expect(b.aiJob).toBeDefined();
  });

  it("a rule that only hands over still tells the customer a person will be in touch", async () => {
    await rpc("save_keyword_rule", {
      p_tenant: W.tenantId,
      p_id: null,
      p_name: "Manager",
      p_keywords: ["manager"],
      p_action: "handover",
      p_reply: null,
      p_enabled: true,
      p_position: 1,
    });
    const waId = newCustomer();
    await customerSays(waId, "Hello");
    const r = await customerSays(waId, "Can I talk to the manager please?");
    expect(r.outcome).toBe("keyword_handover");
    expect(r.sent).toEqual([
      "A member of our team will contact you about this. If there is anything else you would like to know, just ask.",
    ]);
    expect(r.aiJob).toBeUndefined();
  });

  it("a keyword rule replies, hands over and keeps the AI out", async () => {
    const waId = newCustomer();
    await customerSays(waId, "Hello");
    const r = await customerSays(waId, "I want my MONEY BACK!");
    expect(r.outcome).toBe("keyword_reply_and_handover");
    expect(r.sent).toEqual(["Sorry to hear that, Nimal. A team member will help you."]);
    expect(r.aiJob).toBeUndefined();
    const [conv] = await admin<{ control_mode: string }[]>`
      select control_mode from public.conversations where id = ${(await contactOf(waId)).conversation_id}`;
    expect(conv!.control_mode).toBe("human");
    // With a person in charge, rules stay quiet.
    expect((await customerSays(waId, "refund?")).sent).toEqual([]);
  });

  it("sends the out-of-hours reply once per closed period", async () => {
    const waId = newCustomer();
    const first = await customerSays(waId, "hello", CLOSED_EVENING);
    expect(first.sent).toEqual([
      "Welcome to Automation Co, Nimal!",
      "We are closed. We open again Tuesday 9:00 am.",
    ]);
    expect((await customerSays(waId, "anyone?", CLOSED_NIGHT)).sent).toEqual([]);
    expect((await customerSays(waId, "hello again", OPEN)).sent).toEqual([]);
    expect((await customerSays(waId, "still there?", CLOSED_NEXT_DAY)).sent).toEqual([
      "We are closed. We open again Wednesday 9:00 am.",
    ]);
  });

  it("treats a day marked Closed and a closed date as closed (saved from the settings page)", async () => {
    // Monday ticked "Closed" on the page → saved as no opening range.
    await settings({ p_welcome_enabled: false, p_business_hours: { ...ALL_WEEK, mon: [] } });
    expect((await customerSays(newCustomer(), "hello", OPEN)).sent).toEqual([
      "We are closed. We open again Tuesday 9:00 am.",
    ]);
    // A holiday on an otherwise open Monday.
    await settings({ p_welcome_enabled: false, p_closures: ["2026-12-07"] });
    expect((await customerSays(newCustomer(), "hello", OPEN)).sent).toEqual([
      "We are closed. We open again Tuesday 9:00 am.",
    ]);
    await settings();
    expect((await customerSays(newCustomer(), "hello", OPEN)).sent).toEqual([
      "Welcome to Automation Co, Nimal!",
    ]);
  });

  it("keeps the AI to the configured hours", async () => {
    await settings({ p_ai_active_when: "outside_hours", p_welcome_enabled: false });
    const waId = newCustomer();
    expect((await customerSays(waId, "question", OPEN)).aiJob).toBeUndefined();
    expect((await customerSays(waId, "question", CLOSED_EVENING)).aiJob).toBeDefined();
    await settings();
  });

  it("is idempotent: a duplicate job sends nothing", async () => {
    const waId = newCustomer();
    const r = await customerSays(waId, "refund please");
    expect(r.sent).toHaveLength(2); // welcome + rule
    const before = sends.length;
    expect(await automationInbound(deps, r.job, OPEN)).toBe("skipped:done");
    expect(sends.length).toBe(before);
  });
});

describe("lead capture", () => {
  it("collects validated answers and asks for follow-up consent", async () => {
    await rpc("update_lead_capture", {
      p_tenant: W.tenantId,
      p_enabled: true,
      p_fields: [
        {
          key: "city",
          label: "City",
          question: "Which city are you in?",
          type: "choice",
          options: ["Colombo", "Kandy"],
          required: true,
        },
        {
          key: "phone",
          label: "Phone",
          question: "Your phone number?",
          type: "phone",
          options: [],
          required: true,
        },
      ],
      p_intro: "Happy to help with a quote!",
      p_done_message: "Thanks {{customer_name}}, we will call you.",
      p_ask_consent: true,
    });
    await rpc("save_keyword_rule", {
      p_tenant: W.tenantId,
      p_id: null,
      p_name: "Quotes",
      p_keywords: ["quote"],
      p_action: "start_lead",
      p_reply: "",
      p_enabled: true,
      p_position: 1,
    });
    const waId = newCustomer();
    await customerSays(waId, "Hi");
    const start = await customerSays(waId, "Can I get a quote?");
    expect(start.sent).toEqual([
      "Happy to help with a quote!\n\nWhich city are you in?\n1. Colombo\n2. Kandy",
    ]);
    expect(start.aiJob).toBeUndefined();
    expect((await customerSays(waId, "2")).sent).toEqual(["Your phone number?"]);
    expect((await customerSays(waId, "call me")).sent[0]).toContain("Please send a phone number");
    expect((await customerSays(waId, "077 123 4567")).sent).toEqual([
      "May we follow up with you on WhatsApp about this? Reply YES or NO.",
    ]);
    const done = await customerSays(waId, "yes");
    expect(done.sent).toEqual(["Thanks Nimal, we will call you."]);
    const [lead] = await admin<{ answers: Record<string, string>; capture_status: string }[]>`
      select answers, capture_status from public.leads where contact_id = ${(await contactOf(waId)).id}`;
    expect(lead).toMatchObject({
      capture_status: "complete",
      answers: { city: "Kandy", phone: "0771234567" },
    });
    expect((await contactOf(waId)).follow_up_consent_at).not.toBeNull();
    // Afterwards the conversation is back to normal (AI may answer).
    expect((await customerSays(waId, "thanks")).aiJob).toBeDefined();
  });
});

describe("follow-ups and templates", () => {
  it("syncs templates from Meta", async () => {
    expect(await syncTemplates(deps, { tenantId: W.tenantId, connectionId: W.connectionId })).toBe(
      "synced:3",
    );
    expect(await syncTemplates(deps, { tenantId: W.tenantId, connectionId: W.connectionId })).toBe(
      "synced:3",
    );
    const rows = await withTenant(
      sql,
      W.tenantId,
      (tx) =>
        tx<
          { name: string; status: string }[]
        >`select name, status from public.whatsapp_templates order by name`,
    );
    expect(rows.map((r) => `${r.name}:${r.status}`)).toEqual([
      "order_follow_up:APPROVED",
      "pending_review:PENDING",
      "seasonal_offer:APPROVED",
    ]);
  });

  it("schedules idempotently and sends at most once", async () => {
    const waId = newCustomer();
    await customerSays(waId, "Hi");
    const { conversation_id } = await contactOf(waId);
    const args = {
      p_conversation: conversation_id,
      p_send_at: new Date(Date.now() + 3600_000).toISOString(),
      p_body: "Just checking in!",
      p_template: null,
      p_params: null,
      p_cancel_on_reply: false,
      p_request_key: `req-${waId}-1`,
    };
    const id = await rpc<string>("schedule_follow_up", args);
    expect(await rpc<string>("schedule_follow_up", args)).toBe(id);
    await admin`update public.scheduled_messages set send_at = now() - interval '1 minute' where id = ${id}`;

    queued.length = 0;
    await sweep(deps);
    const job = queued.find(
      (j) =>
        j.name === "automation.followup" && (j.data as { followUpId: string }).followUpId === id,
    );
    expect(job).toBeDefined();
    queued.length = 0;
    expect(await sendFollowUp(deps, { tenantId: W.tenantId, followUpId: id })).toBe("sent");
    expect(await sendFollowUp(deps, { tenantId: W.tenantId, followUpId: id })).toBe("noop");
    const sendJobs = queued.filter((j) => j.name === "message.send");
    expect(sendJobs).toHaveLength(1);
    await sendMessage(deps, sendJobs[0]!.data as JobMap["message.send"], { final: true });
    expect(sends.at(-1)).toMatchObject({ to: waId, body: "Just checking in!" });
  });

  it("sends an approved template only with consent, and honours Meta marketing stops", async () => {
    const waId = newCustomer();
    await customerSays(waId, "Hi");
    const { id: contactId, conversation_id } = await contactOf(waId);
    const [tpl] = await admin<{ id: string }[]>`
      select id from public.whatsapp_templates where tenant_id = ${W.tenantId} and name = 'order_follow_up'`;
    const [promo] = await admin<{ id: string }[]>`
      select id from public.whatsapp_templates where tenant_id = ${W.tenantId} and name = 'seasonal_offer'`;
    const at = new Date(Date.now() + 2 * 86400_000).toISOString();
    const schedule = (template: string, params: string[], key: string) =>
      rpc<string>("schedule_follow_up", {
        p_conversation: conversation_id,
        p_send_at: at,
        p_body: null,
        p_template: template,
        p_params: params,
        p_cancel_on_reply: false,
        p_request_key: key,
      });
    await expect(schedule(tpl!.id, ["Nimal", "kettle"], `req-${waId}-t0`)).rejects.toMatchObject({
      code: "HX025",
    });
    await rpc("record_follow_up_consent", {
      p_contact: contactId,
      p_granted: true,
      p_note: "Customer agreed at the shop counter",
    });
    const id = await schedule(tpl!.id, ["Nimal", "kettle"], `req-${waId}-t1`);
    const promoId = await schedule(promo!.id, ["Nimal"], `req-${waId}-t2`);

    // Meta tells us the customer stopped marketing messages.
    const ids = await ingestWebhook(
      deps,
      JSON.stringify(
        mockUserPreferencesWebhook({
          accountId: W.accountId,
          phoneNumberId: W.phoneNumberId,
          who: { waId, bsuid: `LK.auto.${waId}` },
          value: "stop",
        }),
      ),
    );
    for (const e of ids) await processEvent(deps, e);
    expect((await contactOf(waId)).marketing_opted_out_at).not.toBeNull();
    const [p] = await admin<{ status: string; reason: string }[]>`
      select status, reason from public.scheduled_messages where id = ${promoId}`;
    expect(p).toEqual({ status: "cancelled", reason: "MARKETING_OPTED_OUT" });

    // The utility template still goes out — after its window closed, by template.
    await admin`update public.conversations set last_inbound_at = now() - interval '3 days' where id = ${conversation_id}`;
    await admin`update public.scheduled_messages set send_at = now() where id = ${id}`;
    queued.length = 0;
    expect(await sendFollowUp(deps, { tenantId: W.tenantId, followUpId: id })).toBe("sent");
    const job = queued.find((j) => j.name === "message.send")!.data as JobMap["message.send"];
    expect(await sendMessage(deps, job, { final: true })).toBe("sent");
    expect(sends.at(-1)).toMatchObject({ to: waId, body: "[template order_follow_up]" });
  });

  it("re-checks at send time: withdrawn consent and closed windows skip the send", async () => {
    const waId = newCustomer();
    await customerSays(waId, "Hi");
    const { id: contactId, conversation_id } = await contactOf(waId);
    await rpc("record_follow_up_consent", {
      p_contact: contactId,
      p_granted: true,
      p_note: "Agreed by phone",
    });
    const [tpl] = await admin<{ id: string }[]>`
      select id from public.whatsapp_templates where tenant_id = ${W.tenantId} and name = 'order_follow_up'`;
    const textId = await rpc<string>("schedule_follow_up", {
      p_conversation: conversation_id,
      p_send_at: new Date(Date.now() + 3600_000).toISOString(),
      p_body: "Text inside the window",
      p_template: null,
      p_params: null,
      p_cancel_on_reply: false,
      p_request_key: `req-${waId}-x1`,
    });
    const tplId = await rpc<string>("schedule_follow_up", {
      p_conversation: conversation_id,
      p_send_at: new Date(Date.now() + 2 * 86400_000).toISOString(),
      p_body: null,
      p_template: tpl!.id,
      p_params: ["Nimal", "kettle"],
      p_cancel_on_reply: false,
      p_request_key: `req-${waId}-x2`,
    });
    await rpc("record_follow_up_consent", { p_contact: contactId, p_granted: false, p_note: "" });
    const [t] = await admin<{ status: string; reason: string }[]>`
      select status, reason from public.scheduled_messages where id = ${tplId}`;
    expect(t).toEqual({ status: "cancelled", reason: "CONSENT_WITHDRAWN" });

    await admin`update public.conversations set last_inbound_at = now() - interval '25 hours' where id = ${conversation_id}`;
    await admin`update public.scheduled_messages set send_at = now() where id = ${textId}`;
    expect(await sendFollowUp(deps, { tenantId: W.tenantId, followUpId: textId })).toBe(
      "skipped:WINDOW_CLOSED",
    );
  });

  it("the sweeper re-queues automation whose job was lost", async () => {
    const waId = newCustomer();
    queued.length = 0;
    const ids = await ingestWebhook(
      deps,
      JSON.stringify(
        mockInboundWebhook({
          accountId: W.accountId,
          phoneNumberId: W.phoneNumberId,
          from: { waId, bsuid: `LK.auto.${waId}` },
          text: "lost job",
        }),
      ),
    );
    for (const id of ids) await processEvent(deps, id);
    const job = queued.find((j) => j.name === "automation.inbound")!
      .data as JobMap["automation.inbound"];
    await admin`update public.messages set created_at = now() - interval '2 minutes' where id = ${job.messageId}`;
    queued.length = 0;
    await sweep(deps);
    expect(queued.filter((j) => j.name === "automation.inbound").map((j) => j.data)).toContainEqual(
      job,
    );
  });
});
