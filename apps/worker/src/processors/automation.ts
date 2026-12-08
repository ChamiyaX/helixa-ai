/**
 * Automation (Phase 7).
 *
 * `automation.inbound` runs once per customer message, before the AI, under a
 * per-conversation lock, in one transaction:
 *   1. STOP / START (always honoured, even with automation off)
 *   2. nothing else for an opted-out contact
 *   3. an answer to an active lead capture
 *   4. welcome message (once per contact, on their very first message)
 *   5. keyword rules (AI-controlled conversations only; first match wins)
 *   6. out-of-hours reply (once per conversation per closed period)
 *   7. whether the AI may answer (ai_active_when, and nothing above consumed it)
 * Every decision is written to automation_runs with a unique dedupe key, so a
 * retried or duplicated job never sends anything twice. Automated texts are
 * queued with app.automation_message(), which refuses outside the 24-hour window
 * and for opted-out contacts.
 *
 * `automation.followup` sends one due follow-up via app.claim_follow_up(), which
 * re-checks opt-out, consent, window and template under the follow-up's row lock.
 *
 * `templates.sync` refreshes the connection's templates from Meta.
 */
import {
  firstMatchingRule,
  LEAD_CONSENT_QUESTION,
  leadFieldsSchema,
  leadQuestionText,
  OPT_IN_CONFIRMATION,
  OPT_OUT_CONFIRMATION,
  optCommand,
  renderText,
  validateLeadAnswer,
  yesNo,
  type LeadField,
} from "@helixa/core/automation";
import {
  closedSince,
  formatOpening,
  isOpen,
  nextOpening,
  weeklyHoursSchema,
  WEEKDAYS,
  type HoursConfig,
} from "@helixa/core/hours";
import { decrypt } from "@helixa/crypto";
import { DEFAULT_HANDOVER_MESSAGES } from "@helixa/ai/guard";
import { chooseReplyLanguage, detectLanguage, type Language } from "@helixa/ai/language";
import { GraphApiError } from "@helixa/meta/graph";
import type { JobMap } from "@helixa/jobs";
import { withTenant, type Tx } from "../db";
import { safeError, tokenContext, type Deps } from "../deps";
import { changeConnectionState } from "./handlers";
import { queueOwnerNotifications } from "./owner-notify";

export const DEFAULT_LEAD_DONE = "Thank you! Our team will get back to you soon.";
const MAX_INVALID_ANSWERS = 3;

type SettingsRow = {
  enabled: boolean;
  welcome_enabled: boolean;
  welcome_message: string;
  out_of_hours_enabled: boolean;
  out_of_hours_message: string;
  business_hours: unknown;
  closures: string[];
  ai_active_when: "always" | "outside_hours" | "business_hours";
  lead_capture_enabled: boolean;
  lead_fields: unknown;
  lead_intro: string;
  lead_done_message: string;
  lead_ask_consent: boolean;
};

type ContextRow = {
  conversation_id: string;
  contact_id: string;
  control_mode: string;
  opted_out: boolean;
  has_consent: boolean;
  customer_name: string | null;
  business_name: string;
  timezone: string;
  service_state: string;
  default_language: Language;
  handover_message: string | null;
};

type LeadRow = {
  id: string;
  fields: unknown;
  answers: Record<string, string | null>;
  capture_status: "collecting" | "awaiting_consent";
  capture_step: number;
  invalid_attempts: number;
};

type RuleRow = {
  id: string;
  keywords: string[];
  action: "reply" | "handover" | "reply_and_handover" | "start_lead";
  reply: string;
  enabled: boolean;
};

/** Hours config from stored settings; null if unusable (then hours are ignored). */
export function hoursConfig(s: SettingsRow, timezone: string): HoursConfig | null {
  const raw = (s.business_hours ?? {}) as Record<string, unknown>;
  const filled = Object.fromEntries(WEEKDAYS.map((d) => [d, raw[d] ?? []]));
  const parsed = weeklyHoursSchema.safeParse(filled);
  if (!parsed.success) return null;
  return { hours: parsed.data, closures: s.closures ?? [], timezone };
}

export async function automationInbound(
  deps: Deps,
  job: JobMap["automation.inbound"],
  clock: () => Date = () => new Date(),
): Promise<string> {
  const { tenantId, messageId } = job;
  const sends: string[] = [];
  let aiFor: { conversationId: string } | null = null;
  let handedOver: string | null = null;

  const outcome = await withTenant(deps.sql, tenantId, async (tx) => {
    const [msg] = await tx<
      { conversation_id: string; direction: string; source: string; body: string | null }[]
    >`
      select conversation_id, direction, source, body from public.messages where id = ${messageId}
    `;
    if (!msg || msg.direction !== "inbound" || msg.source !== "customer")
      return "skipped:not_customer";
    // One customer message at a time per conversation, in arrival order.
    await tx`select pg_advisory_xact_lock(hashtext(${`auto:${msg.conversation_id}`}))`;
    const [done] = await tx`
      select 1 from public.automation_runs where dedupe_key = ${`inbound:${messageId}`}
    `;
    if (done) return "skipped:done";

    const [ctx] = await tx<ContextRow[]>`
      select c.id as conversation_id, c.contact_id, c.control_mode,
             ct.opted_out_at is not null as opted_out,
             ct.follow_up_consent_at is not null as has_consent,
             coalesce(ct.app_contact_name, ct.profile_name) as customer_name,
             t.name as business_name, coalesce(s.timezone, 'UTC') as timezone,
             app.service_state(c.tenant_id) as service_state,
             coalesce(s.default_language, 'en') as default_language,
             (select a.handover_message from public.assistant_configurations a
               where a.tenant_id = c.tenant_id) as handover_message
        from public.conversations c
        join public.contacts ct on ct.id = c.contact_id
        join public.tenants t on t.id = c.tenant_id
        left join public.tenant_settings s on s.tenant_id = c.tenant_id
       where c.id = ${msg.conversation_id}
    `;
    if (!ctx) return "skipped:no_conversation";
    const conv = ctx.conversation_id;
    const text = msg.body ?? "";
    const now = clock();

    /** Record a decision once; false if it was already made. */
    const record = async (
      key: string,
      kind: string,
      result: string,
      aiAllowed: boolean | null = null,
    ): Promise<boolean> => {
      const rows = await tx`
        insert into public.automation_runs (tenant_id, dedupe_key, kind, conversation_id, message_id, outcome, ai_allowed)
        values (${tenantId}, ${key}, ${kind}, ${conv}, ${messageId}, ${result.slice(0, 64)}, ${aiAllowed})
        on conflict (tenant_id, dedupe_key) do nothing
        returning id
      `;
      return rows.length > 0;
    };
    const say = async (body: string, purpose: string): Promise<void> => {
      const [row] = await tx<{ id: string | null }[]>`
        select app.automation_message(${conv}, ${body}, ${purpose}) as id
      `;
      if (row?.id) sends.push(row.id);
    };
    const finish = async (result: string, aiAllowed: boolean): Promise<string> => {
      await record(`inbound:${messageId}`, "inbound", result, aiAllowed);
      if (aiAllowed) aiFor = { conversationId: conv };
      return result;
    };

    // 1. STOP / START: always on.
    const command = optCommand(text);
    if (command === "opt_out") {
      const [r] = await tx<{ changed: boolean }[]>`
        select app.worker_set_opt_out(${ctx.contact_id}, true, 'customer_keyword', ${messageId}) as changed
      `;
      // A suspended workspace sends nothing (the opt-out is still recorded).
      if (
        r?.changed &&
        (await record(`optout:${messageId}`, "opt_out", "opted_out")) &&
        ctx.service_state !== "suspended"
      ) {
        await say(OPT_OUT_CONFIRMATION, "opt_out_confirmation");
      }
      return finish("opted_out", false);
    }
    if (command === "opt_in" && ctx.opted_out) {
      await tx`select app.worker_set_opt_out(${ctx.contact_id}, false, 'customer_keyword', ${messageId})`;
      if (
        (await record(`optin:${messageId}`, "opt_in", "opted_in")) &&
        ctx.service_state !== "suspended"
      ) {
        await say(OPT_IN_CONFIRMATION, "opt_in_confirmation");
      }
      return finish("opted_in", false);
    }

    // 2. Nothing else ever goes to an opted-out contact (the AI included).
    if (ctx.opted_out) return finish("opted_out", false);

    // 3. Suspended workspace or lapsed subscription: no automation and no AI.
    if (ctx.service_state !== "active") return finish(`service_${ctx.service_state}`, false);

    const [settings] = await tx<SettingsRow[]>`
      select enabled, welcome_enabled, welcome_message, out_of_hours_enabled, out_of_hours_message,
             business_hours, closures::text[] as closures, ai_active_when, lead_capture_enabled,
             lead_fields, lead_intro, lead_done_message, lead_ask_consent
        from public.automation_settings
    `;
    const active = settings?.enabled === true;
    const hours = settings ? hoursConfig(settings, ctx.timezone) : null;
    const open = hours ? isOpen(hours, now) : true;
    const opening = hours && !open ? nextOpening(hours, now) : null;
    const values = {
      business_name: ctx.business_name,
      customer_name: ctx.customer_name,
      next_opening: opening ? formatOpening(opening, ctx.timezone) : null,
    };
    const leadDone = () =>
      renderText(settings?.lead_done_message || DEFAULT_LEAD_DONE, values) || DEFAULT_LEAD_DONE;

    // 3. An active lead capture takes the answer.
    const [lead] = await tx<LeadRow[]>`
      select id, fields, answers, capture_status, capture_step, invalid_attempts from public.leads
       where conversation_id = ${conv} and capture_status in ('collecting', 'awaiting_consent')
       for update
    `;
    if (lead) {
      const consumed = await continueLead(tx, lead, {
        text,
        enabled: active && settings!.lead_capture_enabled,
        askConsent: settings?.lead_ask_consent ?? true,
        hasConsent: ctx.has_consent,
        contactId: ctx.contact_id,
        messageId,
        say,
        done: leadDone,
      });
      if (consumed) {
        await record(`lead:${messageId}`, "lead", consumed);
        return finish(`lead_${consumed}`, false);
      }
    }

    if (!active) return finish("automation_off", true);
    const outcomes: string[] = [];
    let consumed = false;

    // 4. Welcome: the contact's very first message (not for history/app contacts).
    if (settings.welcome_enabled && settings.welcome_message) {
      const [prior] = await tx<{ n: number }[]>`
        select count(*)::int as n from public.messages m
          join public.conversations c on c.id = m.conversation_id
         where c.contact_id = ${ctx.contact_id} and m.id <> ${messageId}
      `;
      if (prior?.n === 0 && (await record(`welcome:${ctx.contact_id}`, "welcome", "sent"))) {
        await say(renderText(settings.welcome_message, values), "welcome");
        outcomes.push("welcome");
      }
    }

    // 5. Keyword rules: only while automation (not a person) handles the conversation.
    if (ctx.control_mode === "ai" && text) {
      const rules = await tx<RuleRow[]>`
        select id, keywords, action, reply, enabled from public.keyword_rules
         where enabled order by position, created_at
      `;
      const fields = leadFieldsSchema.safeParse(settings.lead_fields);
      const usable = rules.filter(
        (r) =>
          r.action !== "start_lead" ||
          (settings.lead_capture_enabled && fields.success && fields.data.length > 0),
      );
      const rule = firstMatchingRule(text, usable);
      if (rule && (await record(`kw:${rule.id}:${messageId}`, "keyword", rule.action))) {
        consumed = true;
        outcomes.push(`keyword_${rule.action}`);
        if ((rule.action === "reply" || rule.action === "reply_and_handover") && rule.reply) {
          await say(renderText(rule.reply, values), "keyword");
        }
        // A rule that only hands over still tells the customer: never silently.
        if (rule.action === "handover" || (rule.action === "reply_and_handover" && !rule.reply)) {
          const language = chooseReplyLanguage({
            detected: detectLanguage(text),
            fallback: ctx.default_language,
            mode: "match_customer",
          });
          await say(ctx.handover_message ?? DEFAULT_HANDOVER_MESSAGES[language], "keyword");
        }
        if (rule.action === "handover" || rule.action === "reply_and_handover") {
          await tx`select app.automation_handover(${conv}, ${rule.id})`;
          handedOver = conv;
        }
        if (rule.action === "start_lead" && fields.success) {
          await startLead(tx, {
            tenantId,
            contactId: ctx.contact_id,
            conversationId: conv,
            fields: fields.data,
            intro: renderText(settings.lead_intro, values),
            say,
          });
        }
      }
    }

    // 6. Out of hours: once per conversation per closed period.
    if (hours && !open && settings.out_of_hours_enabled && settings.out_of_hours_message) {
      const since = closedSince(hours, now);
      const key = `ooh:${conv}:${since ? since.toISOString() : "none"}`;
      if (await record(key, "out_of_hours", "sent")) {
        await say(renderText(settings.out_of_hours_message, values), "out_of_hours");
        outcomes.push("out_of_hours");
      }
    }

    // 7. May the AI answer?
    const hoursAllow =
      settings.ai_active_when === "always" ||
      (settings.ai_active_when === "outside_hours" ? !open : open);
    const aiAllowed = !consumed && hoursAllow;
    if (!hoursAllow) outcomes.push("ai_hours");
    return finish(outcomes.join(",") || "none", aiAllowed);
  });

  // A keyword rule handed the conversation over: tell the owner (best-effort).
  if (handedOver) await queueOwnerNotifications(deps, tenantId, handedOver);

  // After commit, in order: automated replies, then (maybe) the AI.
  for (const id of sends) {
    await deps.enqueue
      .add("message.send", { tenantId, messageId: id })
      .catch((e: unknown) => deps.log.warn({ err: safeError(e) }, "send enqueue failed"));
  }
  const ai = aiFor as { conversationId: string } | null;
  if (ai) {
    await deps.enqueue
      .add("ai.reply", { tenantId, conversationId: ai.conversationId, messageId })
      .catch((e: unknown) => deps.log.warn({ err: safeError(e) }, "ai.reply enqueue failed"));
  }
  return outcome;
}

async function startLead(
  tx: Tx,
  a: {
    tenantId: string;
    contactId: string;
    conversationId: string;
    fields: LeadField[];
    intro: string;
    say: (body: string, purpose: string) => Promise<void>;
  },
): Promise<void> {
  await tx`
    insert into public.leads (tenant_id, contact_id, conversation_id, fields)
    values (${a.tenantId}, ${a.contactId}, ${a.conversationId}, ${tx.json(a.fields)})
  `;
  const first = leadQuestionText(a.fields[0]!);
  await a.say(a.intro ? `${a.intro}\n\n${first}` : first, "lead");
}

/** Apply one customer message to an active capture. Returns what happened, or null if not consumed. */
async function continueLead(
  tx: Tx,
  lead: LeadRow,
  a: {
    text: string;
    enabled: boolean;
    askConsent: boolean;
    hasConsent: boolean;
    contactId: string;
    messageId: string;
    say: (body: string, purpose: string) => Promise<void>;
    done: () => string;
  },
): Promise<string | null> {
  const abandon = async () => {
    await tx`update public.leads set capture_status = 'abandoned' where id = ${lead.id}`;
    return null;
  };
  const complete = async () => {
    await tx`
      update public.leads set capture_status = 'complete', completed_at = now() where id = ${lead.id}
    `;
    await a.say(a.done(), "lead");
    return "complete";
  };
  const parsed = leadFieldsSchema.safeParse(lead.fields);
  if (!a.enabled || !parsed.success || parsed.data.length === 0) return abandon();
  const fields = parsed.data;

  if (lead.capture_status === "awaiting_consent") {
    const answer = yesNo(a.text);
    if (answer === null && lead.invalid_attempts < 1) {
      await tx`update public.leads set invalid_attempts = invalid_attempts + 1 where id = ${lead.id}`;
      await a.say(LEAD_CONSENT_QUESTION, "lead");
      return "consent_asked_again";
    }
    if (answer === "yes") {
      await tx`
        select app.worker_set_follow_up_consent(${a.contactId}, true,
                                                ${`lead ${lead.id}, message ${a.messageId}`})
      `;
    }
    return complete();
  }

  const field = fields[Math.min(lead.capture_step, fields.length - 1)]!;
  const result = validateLeadAnswer(field, a.text);
  if (!result.ok) {
    if (lead.invalid_attempts + 1 >= MAX_INVALID_ANSWERS) return abandon();
    await tx`update public.leads set invalid_attempts = invalid_attempts + 1 where id = ${lead.id}`;
    await a.say(`${result.hint}\n\n${leadQuestionText(field)}`, "lead");
    return "invalid_answer";
  }
  const answers = { ...lead.answers, [field.key]: result.value };
  const step = lead.capture_step + 1;
  if (step < fields.length) {
    await tx`
      update public.leads set answers = ${tx.json(answers)}, capture_step = ${step}, invalid_attempts = 0
       where id = ${lead.id}
    `;
    await a.say(leadQuestionText(fields[step]!), "lead");
    return "answered";
  }
  if (a.askConsent && !a.hasConsent) {
    await tx`
      update public.leads set answers = ${tx.json(answers)}, capture_step = ${step}, invalid_attempts = 0,
                              capture_status = 'awaiting_consent'
       where id = ${lead.id}
    `;
    await a.say(LEAD_CONSENT_QUESTION, "lead");
    return "consent_asked";
  }
  await tx`update public.leads set answers = ${tx.json(answers)}, capture_step = ${step} where id = ${lead.id}`;
  return complete();
}

export async function sendFollowUp(
  deps: Deps,
  job: JobMap["automation.followup"],
): Promise<string> {
  const row = await withTenant(deps.sql, job.tenantId, async (tx) => {
    const [svc] = await tx<{ state: string }[]>`select app.service_state(${job.tenantId}) as state`;
    if (svc?.state !== "active") {
      // Not sent while the workspace is suspended or its subscription has lapsed.
      const reason = svc?.state === "suspended" ? "SUSPENDED" : "SERVICE_PAUSED";
      const skipped = await tx`
        update public.scheduled_messages set status = 'skipped', reason = ${reason}, processed_at = now()
         where id = ${job.followUpId} and status = 'scheduled' and send_at <= now() + interval '30 seconds'
        returning id
      `;
      return { outcome: skipped.length ? `skipped:${reason}` : "noop", message_id: null };
    }
    const [r] = await tx<{ outcome: string; message_id: string | null }[]>`
      select outcome, message_id from app.claim_follow_up(${job.followUpId})
    `;
    return r;
  });
  if (row?.message_id) {
    await deps.enqueue.add("message.send", { tenantId: job.tenantId, messageId: row.message_id });
  }
  return row?.outcome ?? "noop";
}

export async function syncTemplates(deps: Deps, job: JobMap["templates.sync"]): Promise<string> {
  const { sql, graph, keyring } = deps;
  const conn = await withTenant(sql, job.tenantId, async (tx) => {
    const [r] = await tx<
      {
        id: string;
        status: string;
        is_mock: boolean;
        messaging_account_id: string | null;
        ciphertext: string | null;
      }[]
    >`
      select w.id, w.status, w.is_mock, w.messaging_account_id,
             (select k.ciphertext from public.encrypted_credentials k
               where k.connection_id = w.id and k.kind = 'meta_business_token' and k.revoked_at is null
               order by k.created_at desc limit 1) as ciphertext
        from public.whatsapp_connections w where w.id = ${job.connectionId}
    `;
    return r;
  });
  if (!conn || conn.status !== "connected" || !conn.messaging_account_id || !conn.ciphertext) {
    return "skipped:not_connected";
  }
  if (conn.is_mock !== deps.mock) return "skipped:mock_mismatch";
  let token: string;
  try {
    token = decrypt(keyring, conn.ciphertext, tokenContext(job.tenantId, conn.id));
  } catch {
    return "skipped:no_token";
  }

  let templates;
  try {
    templates = await graph.listTemplates(token, conn.messaging_account_id);
  } catch (e) {
    if (e instanceof GraphApiError && e.kind === "auth") {
      await withTenant(sql, job.tenantId, (tx) =>
        changeConnectionState(
          tx,
          { tenantId: job.tenantId, connectionId: conn.id },
          { type: "token_invalid" },
        ),
      );
      return "failed:auth";
    }
    throw e;
  }

  return withTenant(sql, job.tenantId, async (tx) => {
    const keep: string[] = [];
    for (const t of templates.slice(0, 500)) {
      const [row] = await tx<{ id: string }[]>`
        insert into public.whatsapp_templates
          (tenant_id, connection_id, meta_template_id, name, language, category, status, body, param_count, supported, synced_at)
        values (${job.tenantId}, ${conn.id}, ${t.id}, ${t.name}, ${t.language}, ${t.category}, ${t.status},
                ${t.body}, ${t.paramCount}, ${t.supported}, now())
        on conflict (tenant_id, connection_id, name, language) do update set
          meta_template_id = excluded.meta_template_id, category = excluded.category,
          status = excluded.status, body = excluded.body, param_count = excluded.param_count,
          supported = excluded.supported, synced_at = now()
        returning id
      `;
      keep.push(row!.id);
    }
    // Templates deleted in Meta: scheduled follow-ups using them will be skipped.
    await tx`
      delete from public.whatsapp_templates
       where connection_id = ${conn.id} and not (id = any(${keep}::uuid[]))
    `;
    return `synced:${keep.length}`;
  });
}
