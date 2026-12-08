/**
 * AI replies (Phase 6).
 *
 * `ai.reply` runs a short while after a customer message (bursts are answered
 * once, for the newest message). It answers only from the tenant's knowledge,
 * and only if, at commit time, the conversation is still AI-controlled at the
 * version it read — otherwise a human acted meanwhile and the decision is
 * recorded as superseded. Anything the grounding guard does not accept, any
 * final provider error and an exhausted usage limit hand the conversation to a
 * human instead (safe fallback). Every decision is recorded in
 * ai_usage_records; its unique trigger message makes the job idempotent.
 *
 * `ai.test` (the dashboard's test console) runs the same retrieval → model →
 * guard path for a typed question, without sending anything.
 */
import { ChatError, type ChatProvider } from "@helixa/ai/chat";
import { EmbeddingError, type EmbeddingProvider } from "@helixa/ai/embeddings";
import { DEFAULT_HANDOVER_MESSAGES, type GuardDecision } from "@helixa/ai/guard";
import { chooseReplyLanguage, detectLanguage, type Language } from "@helixa/ai/language";
import { estimateCostUsd } from "@helixa/ai/pricing";
import type { AssistantProfile, Passage, Turn } from "@helixa/ai/prompt";
import { decideReply, type ReplyOutcome } from "@helixa/ai/reply";
import type { JobMap } from "@helixa/jobs";
import { withTenant, type Tx } from "../db";
import type { Deps } from "../deps";
import { queueOwnerNotifications } from "./owner-notify";

export type AiDeps = {
  chat: ChatProvider;
  embeddings: EmbeddingProvider;
  minSimilarity: number;
  /** Passages given to the model. */
  topK: number;
};

type ConfigRow = {
  enabled: boolean;
  display_name: string;
  tone: AssistantProfile["tone"];
  reply_language_mode: "match_customer" | "fixed";
  fixed_language: Language;
  business_description: string;
  tenant_instructions: string;
  weak_context_action: "clarify" | "handover";
  send_handover_message: boolean;
  handover_message: string | null;
  assist_after_handover: boolean;
  agent_idle_minutes: number;
  monthly_reply_limit: number;
  monthly_token_limit: string;
  service_state: string;
  business_name: string;
  default_language: Language;
};

type MessageRow = {
  id: string;
  direction: "inbound" | "outbound";
  source: string;
  type: string;
  body: string | null;
};

const HISTORY_LIMIT = 12;
const MEDIA_TYPES = new Set(["image", "audio", "voice", "video", "document"]);
const BURST_LIMIT = 5;

async function loadConfig(tx: Tx): Promise<ConfigRow | null> {
  const [row] = await tx<ConfigRow[]>`
    select a.enabled, a.display_name, a.tone, a.reply_language_mode, a.fixed_language,
           a.business_description, a.tenant_instructions, a.weak_context_action,
           a.send_handover_message, a.handover_message,
           a.assist_after_handover, a.agent_idle_minutes,
           -- The lower of the assistant's platform default and the plan's limit.
           least(a.monthly_reply_limit, l.max_ai_replies_month) as monthly_reply_limit,
           least(a.monthly_token_limit, l.max_ai_tokens_month)::text as monthly_token_limit,
           app.service_state(a.tenant_id) as service_state,
           t.name as business_name,
           coalesce(s.default_language, 'en') as default_language
      from public.assistant_configurations a
      join public.tenants t on t.id = a.tenant_id
      left join public.tenant_settings s on s.tenant_id = a.tenant_id
      left join lateral app.tenant_limits(a.tenant_id) l on true
     where a.tenant_id = app.worker_tenant()
  `;
  return row ?? null;
}

function profileOf(c: ConfigRow): AssistantProfile {
  return {
    displayName: c.display_name,
    businessName: c.business_name,
    businessDescription: c.business_description,
    tone: c.tone,
    tenantInstructions: c.tenant_instructions,
    weakContextAction: c.weak_context_action,
  };
}

/** Embed the question and fetch the tenant's closest passages (RLS + worker tenant filter). */
async function retrieve(
  deps: Deps,
  ai: AiDeps,
  tenantId: string,
  question: string,
): Promise<{ passages: Passage[]; embeddingTokens: number }> {
  const { vectors, tokens } = await ai.embeddings.embed([question]);
  const rows = await withTenant(
    deps.sql,
    tenantId,
    (tx) => tx<
      {
        chunk_id: string;
        source_id: string;
        content: string;
        title: string | null;
        location: string | null;
        similarity: number;
      }[]
    >`
      select chunk_id, source_id, content, title, location, similarity
        from app.match_knowledge_chunks(${JSON.stringify(vectors[0])}::extensions.vector,
                                        ${ai.topK}, ${ai.minSimilarity}, null)
    `,
  );
  return {
    embeddingTokens: tokens,
    passages: rows.map((r, i) => ({
      ref: `K${i + 1}`,
      chunkId: r.chunk_id,
      sourceId: r.source_id,
      title: r.title,
      location: r.location,
      content: r.content,
      similarity: Number(r.similarity),
    })),
  };
}

/** References only (never passage text) for the usage record. */
function retrievalRefs(outcome: ReplyOutcome | null, passages: Passage[]) {
  const cited = new Set(
    outcome?.decision.decision === "send" ? outcome.decision.citations.map((p) => p.chunkId) : [],
  );
  return passages.map((p) => ({
    chunk_id: p.chunkId,
    source_id: p.sourceId,
    similarity: Math.round(p.similarity * 1000) / 1000,
    cited: cited.has(p.chunkId),
  }));
}

function providerOf(chat: ChatProvider) {
  return chat.mock ? "mock" : "openai";
}

/** Short stored code for a provider failure (never provider text). */
function errorCode(e: unknown): { code: string; retryable: boolean } {
  if (e instanceof ChatError || e instanceof EmbeddingError) {
    return { code: `AI_${e.kind.toUpperCase()}`, retryable: e.retryable };
  }
  return { code: "AI_ERROR", retryable: true };
}

class AlreadyDecided extends Error {}

export async function aiReply(
  deps: Deps,
  ai: AiDeps,
  job: JobMap["ai.reply"],
  opts: { final: boolean },
): Promise<string> {
  const { tenantId, conversationId, messageId } = job;

  // 1. Read state: is there anything for the AI to do?
  const state = await withTenant(deps.sql, tenantId, async (tx) => {
    const config = await loadConfig(tx);
    const [conv] = await tx<
      {
        version: number;
        control_mode: string;
        status: string;
        recent: boolean;
        connection_status: string;
        opted_out: boolean;
        baileys_automation_off: boolean;
        agent_idle_seconds: number | null;
        customer_name: string | null;
      }[]
    >`
      select c.version, c.control_mode, c.status,
             extract(epoch from now() - app.last_agent_activity(c.id))::float8 as agent_idle_seconds,
             coalesce(c.last_inbound_at > now() - interval '24 hours', false) as recent,
             w.status as connection_status, ct.opted_out_at is not null as opted_out,
             coalesce(ct.app_contact_name, ct.profile_name) as customer_name,
             (w.provider = 'baileys' and not w.automation_enabled) as baileys_automation_off
        from public.conversations c
        join public.whatsapp_connections w on w.id = c.connection_id
        join public.contacts ct on ct.id = c.contact_id
       where c.id = ${conversationId}
    `;
    const [decided] = await tx`
      select 1 from public.ai_usage_records
       where kind = 'reply' and trigger_message_id = ${messageId}
    `;
    // Phase 7: automation decides first (opt-out, keywords, leads, business hours).
    const [gate] = await tx<{ ai_allowed: boolean }[]>`
      select ai_allowed from public.automation_runs where dedupe_key = ${`inbound:${messageId}`}
    `;
    const recent = await tx<(MessageRow & { occurred_at: Date })[]>`
      select id, direction, source, type, body, occurred_at from public.messages
       where conversation_id = ${conversationId}
         and (direction = 'inbound' or status <> 'failed')
       order by occurred_at desc, created_at desc
       limit ${HISTORY_LIMIT + BURST_LIMIT}
    `;
    const [prev] = await tx<{ language: Language | null }[]>`
      select language from public.ai_usage_records
       where conversation_id = ${conversationId} and language is not null
       order by created_at desc limit 1
    `;
    return {
      config,
      conv,
      decided: !!decided,
      gate: gate?.ai_allowed ?? null,
      recent,
      previousLanguage: prev?.language ?? null,
    };
  });

  const { config, conv } = state;
  if (!config?.enabled) return "skipped:disabled";
  // Suspended workspace or lapsed subscription: no AI replies.
  if (config.service_state !== "active") return `skipped:service_${config.service_state}`;
  if (!conv) return "skipped:no_conversation";
  if (state.decided) return "skipped:done";
  if (state.gate === null) return "skipped:no_automation_decision";
  if (!state.gate) return "skipped:automation";
  if (conv.status === "resolved") return "skipped:human";
  // With the team: the AI may still answer (assist) when nobody on the team has
  // acted for agent_idle_minutes. It never answers over an active person.
  const assist = conv.control_mode !== "ai";
  if (assist) {
    if (!config.assist_after_handover) return "skipped:human";
    if (
      conv.agent_idle_seconds !== null &&
      conv.agent_idle_seconds < config.agent_idle_minutes * 60
    )
      return "skipped:human";
  }
  if (conv.opted_out) return "skipped:opted_out";
  if (!conv.recent) return "skipped:window_closed";
  if (conv.connection_status !== "connected") return "skipped:not_connected";
  // Optional WhatsApp Web (Baileys) link: no AI replies unless the owner switched automation on.
  if (conv.baileys_automation_off) return "skipped:automation_off";
  const latestInbound = state.recent.find((m) => m.direction === "inbound");
  // A newer customer message has its own job: answer the burst once, there.
  if (latestInbound?.id !== messageId || latestInbound.source !== "customer")
    return "skipped:newer";

  // The burst: the customer's messages since the last business message.
  // Automated messages (welcome, out-of-hours) do not answer the customer's
  // question, so they do not end the burst.
  const burst: MessageRow[] = [];
  for (const m of state.recent) {
    if (m.direction === "outbound" && m.source === "system") continue;
    if (m.direction !== "inbound" || burst.length >= BURST_LIMIT) break;
    burst.unshift(m);
  }
  const customerText = burst
    .map((m) => m.body?.trim() ?? "")
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
  const history: Turn[] = state.recent
    .slice(0, HISTORY_LIMIT)
    .reverse()
    .filter((m) => m.body && m.type === "text")
    .map((m) => ({
      role: m.direction === "inbound" ? "customer" : "business",
      text: m.body!.slice(0, 1000),
    }));

  const detected = detectLanguage(customerText);
  const language = chooseReplyLanguage({
    detected,
    previous: state.previousLanguage,
    fallback: config.default_language,
    mode: config.reply_language_mode,
    fixed: config.fixed_language,
  });
  const notice = config.send_handover_message
    ? (config.handover_message ?? DEFAULT_HANDOVER_MESSAGES[language])
    : null;

  const pending: string[] = [];
  // Record the decision and apply it atomically; on a duplicate, roll back everything.
  type Decision = {
    outcome: string;
    passages: Passage[];
    result: ReplyOutcome | null;
    embeddingTokens: number;
    flags: string[];
    errorCode?: string;
  };
  const commit = async (
    rec: Decision,
    act: (tx: Tx) => Promise<{ outcome?: string; messageId?: string | null }>,
  ): Promise<string> => {
    try {
      return await withTenant(deps.sql, tenantId, async (tx) => {
        const applied = await act(tx);
        const outcome = applied.outcome ?? rec.outcome;
        const usage = rec.result?.usage ?? { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
        const chatCost = rec.result ? estimateCostUsd(rec.result.model, usage, ai.chat.mock) : 0;
        const embedCost = estimateCostUsd(
          ai.embeddings.model,
          { inputTokens: rec.embeddingTokens },
          ai.embeddings.mock,
        );
        const cost = chatCost === null || embedCost === null ? null : chatCost + embedCost;
        const inserted = await tx`
          insert into public.ai_usage_records
            (tenant_id, kind, conversation_id, trigger_message_id, reply_message_id, provider, model,
             embedding_model, mock, outcome, language, input_tokens, cached_tokens, output_tokens,
             embedding_tokens, latency_ms, cost_usd, retrieval, flags, error_code)
          values (${tenantId}, 'reply', ${conversationId}, ${messageId}, ${applied.messageId ?? null},
                  ${providerOf(ai.chat)}, ${rec.result?.model ?? ai.chat.model}, ${ai.embeddings.model},
                  ${ai.chat.mock || ai.embeddings.mock}, ${outcome}, ${language},
                  ${usage.inputTokens}, ${usage.cachedTokens}, ${usage.outputTokens},
                  ${rec.embeddingTokens}, ${rec.result?.latencyMs ?? null}, ${cost},
                  ${tx.json(retrievalRefs(rec.result, rec.passages))}, ${rec.flags.slice(0, 20)}::text[],
                  ${rec.errorCode ?? null})
          on conflict (tenant_id, trigger_message_id) where kind = 'reply' do nothing
          returning id
        `;
        if (inserted.length === 0) throw new AlreadyDecided();
        if (applied.messageId) {
          // After commit (below) the send job delivers it; the sweeper covers a lost enqueue.
          pending.push(applied.messageId);
        }
        return outcome;
      });
    } catch (e) {
      if (e instanceof AlreadyDecided) return "duplicate";
      throw e;
    } finally {
      for (const id of pending.splice(0)) {
        await deps.enqueue
          .add("message.send", { tenantId, messageId: id })
          .catch((err: unknown) => deps.log.warn({ err: String(err) }, "send enqueue failed"));
      }
    }
  };

  const handover = (rec: Decision, reason: string, summary: string | null = null) =>
    assist
      ? // Already with the team: record the decision, send nothing, change nothing.
        commit(rec, async () => ({}))
      : handToTeam(rec, reason, summary);
  const handToTeam = async (rec: Decision, reason: string, summary: string | null) => {
    const outcome = await commitHandover(rec, reason, summary);
    // The handover is committed. Telling the owner is separate and best-effort:
    // it can never fail or delay the handover (the sweeper covers a lost job).
    await queueOwnerNotifications(deps, tenantId, conversationId);
    return outcome;
  };
  const commitHandover = (rec: Decision, reason: string, summary: string | null) =>
    commit(rec, async (tx) => {
      const [row] = await tx<{ ok: boolean }[]>`
        select app.ai_handover(${conversationId}, ${conv.version}, ${reason}, ${notice},
                               ${summary}) as ok
      `;
      if (!row?.ok) return { outcome: "superseded" };
      const [sys] = notice
        ? await tx<{ id: string }[]>`
            select id from public.messages
             where conversation_id = ${conversationId} and source = 'system' and status = 'pending'
               and purpose is null
             order by created_at desc limit 1`
        : [];
      return { messageId: sys?.id ?? null };
    });

  // Start the knowledge search now, alongside the limit check below (it is the
  // slow network step). Its result is only used once the checks pass.
  const retrieveStarted = Date.now();
  const retrieval = customerText
    ? retrieve(deps, ai, tenantId, customerText).then((r) => ({
        ...r,
        ms: Date.now() - retrieveStarted,
      }))
    : null;
  retrieval?.catch(() => {}); // handled where it is awaited

  // 2. Limits (platform-managed): over the limit → a human takes it.
  const [used] = await withTenant(
    deps.sql,
    tenantId,
    (tx) => tx<{ replies: string; tokens: string }[]>`
      select replies::text, tokens::text from app.ai_month_usage(${tenantId})
    `,
  );
  if (
    Number(used?.replies ?? 0) >= config.monthly_reply_limit ||
    Number(used?.tokens ?? 0) >= Number(config.monthly_token_limit)
  ) {
    return handover(
      {
        outcome: "skipped_limit",
        passages: [],
        result: null,
        embeddingTokens: 0,
        flags: ["limit_reached"],
      },
      "limit_reached",
    );
  }

  // 3. Media without text: the AI cannot read it, so a person should look.
  //    Reactions, stickers and the like need no answer.
  if (!customerText) {
    if (!MEDIA_TYPES.has(latestInbound.type)) return "skipped:no_text";
    return handover(
      {
        outcome: "handover",
        passages: [],
        result: null,
        embeddingTokens: 0,
        flags: ["unsupported_message_type"],
      },
      "other",
    );
  }

  // 4. Retrieve and decide.
  let passages: Passage[] = [];
  let embeddingTokens = 0;
  let result: ReplyOutcome;
  try {
    let retrieveMs: number;
    ({ passages, embeddingTokens, ms: retrieveMs } = await retrieval!);
    result = await decideReply({
      chat: ai.chat,
      profile: profileOf(config),
      language,
      passages,
      history,
      customerText,
      customerName: conv.customer_name,
    });
    deps.log.info(
      { tenantId, conversationId, retrieve_ms: retrieveMs, model_ms: result.latencyMs },
      "ai reply timing",
    );
  } catch (e) {
    const { code, retryable } = errorCode(e);
    if (retryable && !opts.final) throw e;
    deps.log.warn({ tenantId, conversationId, code }, "AI unavailable; handing over");
    return handover(
      { outcome: "error", passages, result: null, embeddingTokens, flags: [], errorCode: code },
      "ai_unavailable",
    );
  }

  const d: GuardDecision = result.decision;
  const flags = [...result.inputFlags, ...d.flags];
  const rec: Decision = { outcome: "", passages, result, embeddingTokens, flags };
  if (d.decision === "handover") {
    return handover(
      { ...rec, outcome: d.reason === "guard_blocked" ? "blocked" : "handover" },
      d.reason,
      d.summary,
    );
  }
  return commit({ ...rec, outcome: d.action === "clarify" ? "clarify" : "sent" }, async (tx) => {
    const [row] = assist
      ? await tx<{ id: string | null }[]>`
          select app.ai_assist_reply(${conversationId}, ${conv.version}, ${d.reply},
                                     ${config.agent_idle_minutes}) as id
        `
      : await tx<{ id: string | null }[]>`
          select app.ai_begin_reply(${conversationId}, ${conv.version}, ${d.reply}) as id
        `;
    return row?.id ? { messageId: row.id } : { outcome: "superseded" };
  });
}

export type AiTestResult = {
  mock: boolean;
  model: string;
  language: Language;
  detected: string;
  decision: "send" | "handover";
  action: string | null;
  reason: string | null;
  reply: string | null;
  flags: string[];
  passages: {
    ref: string;
    title: string | null;
    similarity: number;
    cited: boolean;
    excerpt: string;
  }[];
  latencyMs: number;
  error: string | null;
};

/** Test console: same path as a reply, nothing is sent. Usage is recorded as kind 'test'. */
export async function aiTest(
  deps: Deps,
  ai: AiDeps,
  job: JobMap["ai.test"],
): Promise<AiTestResult> {
  const { tenantId, userId } = job;
  const question = job.question.trim().slice(0, 1000);
  const config: ConfigRow =
    (await withTenant(deps.sql, tenantId, loadConfig)) ??
    // Not configured yet: test with the defaults.
    (await withTenant(
      deps.sql,
      tenantId,
      (tx) => tx<ConfigRow[]>`
        select false as enabled, 'Assistant' as display_name, 'friendly' as tone,
               'match_customer' as reply_language_mode, 'en' as fixed_language,
               '' as business_description, '' as tenant_instructions,
               'handover' as weak_context_action, true as send_handover_message,
               null as handover_message, true as assist_after_handover, 10 as agent_idle_minutes,
               0 as monthly_reply_limit, '0' as monthly_token_limit,
               t.name as business_name, coalesce(s.default_language, 'en') as default_language
          from public.tenants t left join public.tenant_settings s on s.tenant_id = t.id
         where t.id = app.worker_tenant()`,
    ).then((r) => r[0]!));

  const detected = detectLanguage(question);
  const language = chooseReplyLanguage({
    detected,
    fallback: config.default_language,
    mode: config.reply_language_mode,
    fixed: config.fixed_language,
  });

  let passages: Passage[] = [];
  let embeddingTokens = 0;
  let result: ReplyOutcome | null = null;
  let error: string | null = null;
  try {
    ({ passages, embeddingTokens } = await retrieve(deps, ai, tenantId, question));
    result = await decideReply({
      chat: ai.chat,
      profile: profileOf(config),
      language,
      passages,
      history: [{ role: "customer", text: question }],
      customerText: question,
    });
  } catch (e) {
    error = errorCode(e).code;
  }

  const usage = result?.usage ?? { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
  const chatCost = result ? estimateCostUsd(result.model, usage, ai.chat.mock) : 0;
  const embedCost = estimateCostUsd(
    ai.embeddings.model,
    { inputTokens: embeddingTokens },
    ai.embeddings.mock,
  );
  await withTenant(
    deps.sql,
    tenantId,
    (tx) => tx`
      insert into public.ai_usage_records
        (tenant_id, kind, actor_user_id, provider, model, embedding_model, mock, outcome, language,
         input_tokens, cached_tokens, output_tokens, embedding_tokens, latency_ms, cost_usd,
         retrieval, flags, error_code)
      values (${tenantId}, 'test', ${userId}, ${providerOf(ai.chat)}, ${result?.model ?? ai.chat.model},
              ${ai.embeddings.model}, ${ai.chat.mock || ai.embeddings.mock}, 'test', ${language},
              ${usage.inputTokens}, ${usage.cachedTokens}, ${usage.outputTokens}, ${embeddingTokens},
              ${result?.latencyMs ?? null},
              ${chatCost === null || embedCost === null ? null : chatCost + embedCost},
              ${tx.json(retrievalRefs(result, passages))},
              ${result ? [...result.inputFlags, ...result.decision.flags] : []}::text[], ${error})
    `,
  );

  const d = result?.decision;
  const cited = new Set(d?.decision === "send" ? d.citations.map((p) => p.chunkId) : []);
  return {
    mock: ai.chat.mock || ai.embeddings.mock,
    model: result?.model ?? ai.chat.model,
    language,
    detected: detected.language,
    decision: d?.decision ?? "handover",
    action: d?.decision === "send" ? d.action : null,
    reason: d?.decision === "handover" ? d.reason : error ? "ai_unavailable" : null,
    reply: d?.decision === "send" ? d.reply : null,
    flags: result ? [...result.inputFlags, ...result.decision.flags] : [],
    passages: (result?.passages ?? passages).map((p) => ({
      ref: p.ref,
      title: p.title,
      similarity: Math.round(p.similarity * 1000) / 1000,
      cited: cited.has(p.chunkId),
      excerpt: p.content.slice(0, 300),
    })),
    latencyMs: result?.latencyMs ?? 0,
    error,
  };
}
