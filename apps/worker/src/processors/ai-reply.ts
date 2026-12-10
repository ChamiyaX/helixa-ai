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
import {
  handoverTrigger,
  resolvePhotoOffer,
  type CompiledBehavior,
  type OfferResolution,
} from "@helixa/ai/behavior";
import { DEFAULT_HANDOVER_MESSAGES, type GuardDecision } from "@helixa/ai/guard";
import {
  chooseReplyLanguage,
  detectLanguage,
  firstClearLanguage,
  type Language,
} from "@helixa/ai/language";
import {
  formatOrderCancelled,
  formatOrderDetailsRequest,
  formatOrderPlaced,
  formatOrderProblem,
  formatOrderStatus,
  formatProductCaption,
  formatQuote,
  photoIntro,
  type CatalogItem,
  type OrderingContext,
  type OrderProblem,
  type OrderRequest,
  type OrderStatusRow,
  type Quote,
} from "@helixa/ai/orders";
import { estimateCostUsd } from "@helixa/ai/pricing";
import type { AssistantProfile, Passage, Turn } from "@helixa/ai/prompt";
import { decideReply, type ReplyOutcome } from "@helixa/ai/reply";
import { wordTokens } from "@helixa/ai/text";
import type { JobMap } from "@helixa/jobs";
import { activeBehavior } from "../behavior";
import { withTenant, type Tx } from "../db";
import { safeError, type Deps } from "../deps";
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
  tone: string;
  reply_language_mode: "match_customer" | "fixed";
  fixed_language: Language;
  business_description: string;
  tenant_instructions: string;
  weak_context_action: "clarify" | "handover";
  handover_message: string | null;
  assist_after_handover: boolean;
  agent_idle_minutes: number;
  monthly_reply_limit: number;
  monthly_token_limit: string;
  service_state: string;
  business_name: string;
  default_language: Language;
  /** The active Global AI Behavior version (platform-wide; the same for every business). */
  behavior_version: number | null;
  /** Verified business details from the business profile (stores). */
  business_category: string | null;
  address: string | null;
  website: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  social_links: Record<string, string> | null;
};

type MessageRow = {
  id: string;
  direction: "inbound" | "outbound";
  source: string;
  type: string;
  body: string | null;
};

/** Most conversation turns read; the Global AI Behavior chooses how many are used (4–20). */
const HISTORY_LIMIT = 20;
const MEDIA_TYPES = new Set(["image", "audio", "voice", "video", "document"]);
const BURST_LIMIT = 5;
/**
 * With the team already, and the assistant cannot answer: the customer is told
 * again that someone will reply, at most once in this many minutes.
 */
const WAIT_NOTICE_MINUTES = 10;
/** How many of a chat's first customer messages are read to find its language. */
const OPENING_MESSAGES = 10;

/**
 * Newest first, by when each message really happened.
 *
 * WhatsApp gives a customer message's time in whole seconds, while our own
 * messages are timed to the millisecond. A customer who writes in the same
 * second as (but after) our reply would sort BEFORE it and look already
 * answered. A customer message really happened somewhere between its stated
 * second and the moment we stored it, so the later end of that range is used.
 */
export function newestFirst<
  T extends { direction: "inbound" | "outbound"; occurred_at: Date; created_at: Date },
>(rows: T[]): T[] {
  const at = (m: T) =>
    m.direction === "inbound"
      ? Math.min(m.occurred_at.getTime() + 999, m.created_at.getTime())
      : m.occurred_at.getTime();
  return [...rows].sort((a, b) => at(b) - at(a) || b.created_at.getTime() - a.created_at.getTime());
}

async function loadConfig(tx: Tx): Promise<ConfigRow | null> {
  const [row] = await tx<ConfigRow[]>`
    select a.enabled, a.display_name, a.tone, a.reply_language_mode, a.fixed_language,
           a.business_description, a.tenant_instructions, a.weak_context_action,
           a.handover_message,
           a.assist_after_handover, a.agent_idle_minutes,
           -- The lower of the assistant's platform default and the plan's limit.
           least(a.monthly_reply_limit, l.max_ai_replies_month) as monthly_reply_limit,
           least(a.monthly_token_limit, l.max_ai_tokens_month)::text as monthly_token_limit,
           app.service_state(a.tenant_id) as service_state,
           t.name as business_name,
           coalesce(s.default_language, 'en') as default_language,
           (select g.version from public.platform_ai_settings g where g.id) as behavior_version,
           st.business_category, st.address, st.website, st.contact_phone, st.contact_email,
           st.social_links
      from public.assistant_configurations a
      join public.tenants t on t.id = a.tenant_id
      left join public.tenant_settings s on s.tenant_id = a.tenant_id
      left join public.stores st on st.tenant_id = a.tenant_id
      left join lateral app.tenant_limits(a.tenant_id) l on true
     where a.tenant_id = app.worker_tenant()
  `;
  return row ?? null;
}

/**
 * The business's own data plus the platform's behaviour. Tone, language mode
 * and what to do without an answer come from the Global AI Behavior only; the
 * business's older settings for them are not used (businesses cannot override).
 */
function profileOf(c: ConfigRow, behavior: CompiledBehavior): AssistantProfile {
  return {
    displayName: c.display_name,
    businessName: c.business_name,
    businessDescription: c.business_description,
    tenantInstructions: c.tenant_instructions,
    weakContextAction:
      behavior.config.knowledge.unknown === "clarify_then_handover" ? "clarify" : "handover",
    behavior,
  };
}

/** The reply language, under the Global AI Behavior's language settings. */
function replyLanguage(
  behavior: CompiledBehavior,
  c: ConfigRow,
  detected: ReturnType<typeof detectLanguage>,
  previous: Language | null,
  chat: Language | null,
): Language {
  const l = behavior.config.language;
  return chooseReplyLanguage({
    detected,
    // Switching allowed: each message's own clear language wins over the chat's first one.
    previous: l.allowSwitching ? null : previous,
    chat: l.allowSwitching ? null : chat,
    fallback: c.default_language,
    mode: l.mode === "business_default" ? "fixed" : "match_customer",
    fixed: c.default_language,
  });
}

/**
 * The business's own verified details (profile: category, address, phone,
 * email, website, social pages) as one citable passage, read fresh for every
 * reply from this business's row only. Empty when nothing is filled in.
 */
export function businessPassage(c: ConfigRow): Passage[] {
  const lines = [
    c.business_category ? `Type of business: ${c.business_category}` : null,
    c.address ? `Address: ${c.address}` : null,
    c.contact_phone ? `Phone: ${c.contact_phone}` : null,
    c.contact_email ? `Email: ${c.contact_email}` : null,
    c.website ? `Website: ${c.website}` : null,
    ...Object.entries(c.social_links ?? {}).map(([k, v]) => `${k} page: ${v}`),
  ].filter((l): l is string => !!l);
  if (lines.length === 0) return [];
  return [
    {
      ref: "B1",
      chunkId: "business-profile",
      sourceId: "business-profile",
      title: `${c.business_name} — business details`,
      location: null,
      content: lines.join("\n"),
      similarity: 1,
    },
  ];
}

/** Embed the question and fetch the tenant's closest passages (RLS + worker tenant filter). */
async function retrieve(
  deps: Deps,
  ai: AiDeps,
  tenantId: string,
  question: string,
): Promise<{
  passages: Passage[];
  embeddingTokens: number;
  embeddingMs: number;
  searchMs: number;
}> {
  const started = Date.now();
  const { vectors, tokens } = await ai.embeddings.embed([question]);
  const embedded = Date.now();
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
    embeddingMs: embedded - started,
    searchMs: Date.now() - embedded,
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

/** Most catalog entries a model is shown at once; a larger catalog is narrowed to the best matches. */
const CATALOG_LIMIT = 60;

/**
 * The live catalog and delivery areas, when this workspace lets the assistant
 * take orders (stores.assistant_orders_enabled). Read fresh for every reply, so
 * prices and stock are never remembered from an earlier message.
 */
export async function loadOrdering(
  tx: Tx,
  conversationId: string,
  conversationText: string,
): Promise<OrderingContext | null> {
  // No store row yet (nobody has saved a store setting): the defaults apply,
  // and both switches start on (see 20261227100000_store_settings_default_on).
  const [store] = await tx<{ currency: string }[]>`
    select currency from public.stores
     where tenant_id = app.worker_tenant() and assistant_orders_enabled and cod_enabled
    union all
    select 'LKR' where not exists (select 1 from public.stores where tenant_id = app.worker_tenant())`;
  if (!store) return null;
  const [rows, zones, [draft]] = await Promise.all([
    tx<
      {
        product_id: string;
        variant_id: string | null;
        name: string;
        variant_name: string | null;
        description: string;
        price: string;
        track_inventory: boolean;
        available: number | null;
        photo: boolean;
      }[]
    >`
    select p.id as product_id, v.id as variant_id, p.name, v.name as variant_name, p.description,
           coalesce(v.price_override, p.price)::text as price, p.track_inventory,
           (i.on_hand - i.reserved) as available,
           -- A picture WhatsApp can carry as an image (JPEG or PNG, not WebP).
           exists (select 1 from public.product_images g
                    where g.product_id = p.id and g.storage_path ~ '[.](jpg|jpeg|png)$') as photo
      from public.products p
      left join public.product_variants v on v.product_id = p.id and v.active
      left join public.inventory i on i.product_id = p.id and i.variant_id is not distinct from v.id
     where p.status = 'active'
     order by p.featured desc, p.name, v.position
     limit 500`,
    tx<
      {
        id: string;
        name: string;
        method: "home_delivery" | "pickup";
        fee: string;
        free_over: string | null;
        eta_text: string | null;
      }[]
    >`
    select id, name, method, fee::text, free_over::text, eta_text from public.delivery_zones
     where active order by name limit 30`,
    tx`
    select 1 from public.order_drafts
     where conversation_id = ${conversationId} and expires_at > now()`,
  ]);
  let chosen = [...rows];
  if (rows.length > CATALOG_LIMIT) {
    const asked = new Set(wordTokens(conversationText).filter((w) => w.length > 2));
    const score = (r: (typeof rows)[number]) =>
      wordTokens(`${r.name} ${r.variant_name ?? ""}`).filter((w) => asked.has(w)).length;
    chosen = rows
      .map((r, i) => ({ r, i, s: score(r) }))
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .slice(0, CATALOG_LIMIT)
      .sort((a, b) => a.i - b.i)
      .map((x) => x.r);
  }
  return {
    currency: store.currency,
    items: chosen.map((r, i) => ({
      ref: `P${i + 1}`,
      productId: r.product_id,
      variantId: r.variant_id,
      name: r.variant_name ? `${r.name} (${r.variant_name})` : r.name,
      description: r.description,
      price: Number(r.price),
      available: r.track_inventory ? Math.max(r.available ?? 0, 0) : null,
      photo: r.photo,
      productName: r.name,
      variantName: r.variant_name,
    })),
    zones: zones.map((z, i) => ({
      ref: `D${i + 1}`,
      id: z.id,
      name: z.name,
      method: z.method,
      fee: Number(z.fee),
      freeOver: z.free_over === null ? null : Number(z.free_over),
      eta: z.eta_text,
    })),
    awaitingConfirmation: !!draft,
  };
}

type SqlResult =
  | ({ ok: true } & Quote & { order_number?: string; orders?: OrderStatusRow[] })
  | ({ ok: false } & OrderProblem & { order_number?: string });

/** The reply could not be made by the system: a person should take the conversation. */
class NeedsPerson extends Error {
  constructor(readonly summary: string | null) {
    super("needs person");
  }
}
class Superseded extends Error {}

/**
 * Carry out one order step in the database and return the message for the
 * customer. Every figure in it comes from the database's answer.
 */
async function runOrderStep(
  tx: Tx,
  conversationId: string,
  language: Language,
  order: OrderRequest,
  ordering: OrderingContext | null,
): Promise<{ text: string; flag: string }> {
  if (order.intent === "details") {
    // Nothing to do in the database: ask for what is missing, one detail per line.
    return {
      text: formatOrderDetailsRequest(language, order.missing, ordering?.zones ?? []),
      flag: "order_details",
    };
  }
  const one = async (q: ReturnType<Tx>): Promise<SqlResult> =>
    ((await q) as unknown as { r: SqlResult }[])[0]!.r;
  const problem = (r: OrderProblem, flag: string, summary: string) => {
    const text = formatOrderProblem(language, r);
    if (text === null) throw new NeedsPerson(summary);
    return { text, flag };
  };
  if (order.intent === "quote") {
    const items = order.items.map((l) => ({
      product_id: l.item.productId,
      variant_id: l.item.variantId,
      quantity: l.quantity,
    }));
    const r = await one(tx`
      select app.assistant_quote(${conversationId}, ${tx.json(items)}, ${order.zone?.id ?? null},
                                 ${order.name}, ${tx.json({ line1: order.address, city: order.city })},
                                 null) as r`);
    if (r.ok) return { text: formatQuote(language, r), flag: "order_quote" };
    return problem(
      r,
      "order_quote_problem",
      "The customer wants to order; the assistant could not prepare the summary.",
    );
  }
  if (order.intent === "place") {
    const r = await one(tx`select app.assistant_place(${conversationId}) as r`);
    if (r.ok && r.order_number) {
      return { text: formatOrderPlaced(language, r.order_number, r), flag: "order_placed" };
    }
    if (!r.ok && r.code === "changed") {
      // Price or delivery fee changed since the summary: show the new one, place nothing.
      const again = await one(tx`
        select app.assistant_quote(d.conversation_id, d.items, d.zone_id, d.customer_name, d.address, d.note) as r
          from public.order_drafts d where d.conversation_id = ${conversationId}`);
      if (again.ok)
        return { text: formatQuote(language, again, { changed: true }), flag: "order_requote" };
    }
    return problem(
      r as OrderProblem,
      "order_place_problem",
      "The customer confirmed an order; the assistant could not place it.",
    );
  }
  if (order.intent === "status") {
    const r = await one(
      tx`select app.assistant_orders(${conversationId}, ${order.orderNumber}) as r`,
    );
    if (!r.ok) throw new NeedsPerson("The customer asks about the status of an order.");
    return { text: formatOrderStatus(language, r.orders ?? []), flag: "order_status" };
  }
  const r = await one(tx`
    select app.assistant_cancel(${conversationId}, ${order.orderNumber}, ${order.reason}) as r`);
  if (r.ok && r.order_number) {
    return { text: formatOrderCancelled(language, r.order_number), flag: "order_cancelled" };
  }
  return problem(
    r as OrderProblem,
    "order_cancel_problem",
    `The customer asks to cancel order ${r.order_number ?? order.orderNumber ?? "(number not given)"}${
      order.reason ? `. Reason given: ${order.reason}` : ""
    }. It is already confirmed, so a person must decide.`,
  );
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
  const jobStarted = Date.now();
  // Stage durations in milliseconds (never message text or contact details).
  const timings: Record<string, number> = {};

  // 1. Read state: is there anything for the AI to do?
  // The reads do not depend on each other, so they are sent together and
  // answered in one round trip instead of one each.
  const state = await withTenant(deps.sql, tenantId, async (tx) => {
    const [config, [conv], [decided], [gate], recent, [prev], [used], opening, offers, outcomes] =
      await Promise.all([
        loadConfig(tx),
        tx<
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
            provider: string;
            queue_ms: number | null;
          }[]
        >`
      select c.version, c.control_mode, c.status,
             extract(epoch from now() - app.last_agent_activity(c.id))::float8 as agent_idle_seconds,
             coalesce(c.last_inbound_at > now() - interval '24 hours', false) as recent,
             w.status as connection_status, ct.opted_out_at is not null as opted_out,
             coalesce(ct.app_contact_name, ct.profile_name) as customer_name,
             (w.provider = 'baileys' and not w.automation_enabled) as baileys_automation_off,
             w.provider,
             (select round(extract(epoch from clock_timestamp() - m.created_at) * 1000)::integer
                from public.messages m where m.id = ${messageId}) as queue_ms
        from public.conversations c
        join public.whatsapp_connections w on w.id = c.connection_id
        join public.contacts ct on ct.id = c.contact_id
       where c.id = ${conversationId}
    `,
        tx`
      select 1 from public.ai_usage_records
       where kind = 'reply' and trigger_message_id = ${messageId}
    `,
        // Phase 7: automation decides first (opt-out, keywords, leads, business hours).
        tx<{ ai_allowed: boolean }[]>`
      select ai_allowed from public.automation_runs where dedupe_key = ${`inbound:${messageId}`}
    `,
        tx<(MessageRow & { occurred_at: Date; created_at: Date })[]>`
      select id, direction, source, type, body, occurred_at, created_at from public.messages
       where conversation_id = ${conversationId}
         and (direction = 'inbound' or status <> 'failed')
       order by occurred_at desc, created_at desc
       limit ${HISTORY_LIMIT + BURST_LIMIT}
    `,
        tx<{ language: Language | null }[]>`
      select language from public.ai_usage_records
       where conversation_id = ${conversationId} and language is not null
       order by created_at desc limit 1
    `,
        // This month's usage, for the platform-managed limits below.
        tx<{ replies: string; tokens: string }[]>`
      select replies::text, tokens::text from app.ai_month_usage(${tenantId})
    `,
        // How this chat began: the customer's first messages of the last 24 hours.
        // The language of the first clear one is kept for the whole chat.
        tx<{ body: string }[]>`
      select left(body, 500) as body from public.messages
       where conversation_id = ${conversationId} and direction = 'inbound' and source = 'customer'
         and body is not null and occurred_at > now() - interval '24 hours'
       order by occurred_at, created_at
       limit ${OPENING_MESSAGES}
    `,
        // Image consent (Global AI Behavior): the open offer, if any, and every
        // product already offered in this chat (never offered twice).
        tx<{ id: string; product_ids: string[]; status: string; live: boolean }[]>`
      select id, product_ids, status, expires_at > now() as live
        from public.conversation_photo_offers
       where conversation_id = ${conversationId}
       order by created_at desc
       limit 50
    `,
        // The assistant's latest outcomes here, newest first (repeated clarifications).
        tx<{ outcome: string }[]>`
      select outcome from public.ai_usage_records
       where conversation_id = ${conversationId} and kind = 'reply'
       order by created_at desc limit 6
    `,
      ]);
    return {
      config,
      conv,
      used,
      decided: !!decided,
      gate: gate?.ai_allowed ?? null,
      recent: newestFirst(recent),
      previousLanguage: prev?.language ?? null,
      chatLanguage: firstClearLanguage(opening.map((m) => m.body)),
      openOffer: offers.find((o) => o.status === "pending") ?? null,
      offeredProductIds: [...new Set(offers.flatMap((o) => o.product_ids))],
      outcomes: outcomes.map((o) => o.outcome),
    };
  });

  const { config, conv } = state;
  timings.conversation_load_ms = Date.now() - jobStarted;
  if (conv?.queue_ms != null) timings.queue_ms = Math.max(0, conv.queue_ms);
  if (!config?.enabled) return "skipped:disabled";
  // Suspended workspace or lapsed subscription: no AI replies.
  if (config.service_state !== "active") return `skipped:service_${config.service_state}`;
  if (!conv) return "skipped:no_conversation";
  if (state.decided) return "skipped:done";
  if (state.gate === null) return "skipped:no_automation_decision";
  if (!state.gate) return "skipped:automation";
  if (conv.status === "resolved") return "skipped:human";
  // The platform's behaviour, the same for every business (cached by version).
  const behavior = await activeBehavior(deps.sql, config.behavior_version, deps.log);
  const rules = behavior.config;
  // With the team: the AI may still answer (assist) when nobody on the team has
  // acted for the idle time. It never answers over an active person. The
  // platform decides; a business can only be stricter (switch it off, wait longer).
  const assist = conv.control_mode !== "ai";
  const idleMinutes = Math.max(rules.handover.idleMinutes, config.agent_idle_minutes);
  if (assist) {
    if (rules.handover.afterHandover === "stay_paused" || !config.assist_after_handover)
      return "skipped:human";
    if (conv.agent_idle_seconds !== null && conv.agent_idle_seconds < idleMinutes * 60)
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
    .slice(0, rules.conversation.historyTurns)
    .reverse()
    // Text, plus the photos we sent (so the model knows they went out).
    .filter(
      (m) => m.body && (m.type === "text" || (m.type === "image" && m.direction === "outbound")),
    )
    .map((m) => ({
      role: m.direction === "inbound" ? "customer" : "business",
      text: (m.type === "image" ? `[photo sent] ${m.body!}` : m.body!).slice(0, 1000),
    }));

  const detected = detectLanguage(customerText);
  const language = replyLanguage(
    behavior,
    config,
    detected,
    state.previousLanguage,
    state.chatLanguage,
  );
  // Always told: a chat is never handed to the team without a word to the customer.
  const notice = config.handover_message ?? DEFAULT_HANDOVER_MESSAGES[language];
  // The assistant's reply message (an assist reply when the chat is with the team).
  const begin = (tx: Tx, text: string) =>
    assist
      ? tx<{ id: string | null }[]>`
          select app.ai_assist_reply(${conversationId}, ${conv.version}, ${text},
                                     ${idleMinutes}) as id`
      : tx<{ id: string | null }[]>`
          select app.ai_begin_reply(${conversationId}, ${conv.version}, ${text}) as id`;

  // Image consent is conversation state, decided here by code: the customer's
  // message answers the open photo offer (yes / no in Sinhala, Singlish or
  // English, or a plain request for the photo). The model never decides it.
  const offer = state.openOffer;
  const offerResolution: { id: string; status: OfferResolution } | null = offer
    ? { id: offer.id, status: resolvePhotoOffer(customerText, rules, offer) }
    : null;
  // Asking for a person, a complaint or an angry message goes to the team
  // straight away (when the platform says so), without asking the model.
  const trigger = customerText ? handoverTrigger(customerText, rules) : null;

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
    act: (tx: Tx) => Promise<{ outcome?: string; messageId?: string | null; alsoSend?: string[] }>,
  ): Promise<string> => {
    const commitStarted = Date.now();
    timings.processing_ms = commitStarted - jobStarted;
    timings.passages = rec.passages.length;
    timings.history_turns = history.length;
    if (rec.result?.usage.reasoningTokens)
      timings.reasoning_tokens = rec.result.usage.reasoningTokens;
    try {
      const outcome = await withTenant(deps.sql, tenantId, async (tx) => {
        // The open photo offer is answered by this message, whatever happens next.
        if (offerResolution) {
          await tx`
            update public.conversation_photo_offers
               set status = ${offerResolution.status}, resolved_at = now()
             where id = ${offerResolution.id} and status = 'pending'`;
          rec.flags.push(`photo_offer_${offerResolution.status}`);
        }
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
             embedding_tokens, latency_ms, cost_usd, retrieval, flags, error_code, timings)
          values (${tenantId}, 'reply', ${conversationId}, ${messageId}, ${applied.messageId ?? null},
                  ${providerOf(ai.chat)}, ${rec.result?.model ?? ai.chat.model}, ${ai.embeddings.model},
                  ${ai.chat.mock || ai.embeddings.mock}, ${outcome}, ${language},
                  ${usage.inputTokens}, ${usage.cachedTokens}, ${usage.outputTokens},
                  ${rec.embeddingTokens}, ${rec.result?.latencyMs ?? null}, ${cost},
                  ${tx.json(retrievalRefs(rec.result, rec.passages))}, ${rec.flags.slice(0, 20)}::text[],
                  ${rec.errorCode ?? null}, ${tx.json(timings)})
          on conflict (tenant_id, trigger_message_id) where kind = 'reply' do nothing
          returning id
        `;
        if (inserted.length === 0) throw new AlreadyDecided();
        if (applied.messageId) {
          // After commit (below) the send job delivers it; the sweeper covers a lost enqueue.
          pending.push(applied.messageId, ...(applied.alsoSend ?? []));
        }
        return outcome;
      });
      // One line per decision. `cid` (the customer message's internal id) ties it
      // to the other log lines of the same reply.
      deps.log.info(
        {
          cid: messageId,
          tenantId,
          conversationId,
          channel: conv.provider,
          model: rec.result?.model ?? ai.chat.model,
          outcome,
          error_category: rec.errorCode ?? null,
          input_tokens: rec.result?.usage.inputTokens ?? 0,
          cached_tokens: rec.result?.usage.cachedTokens ?? 0,
          output_tokens: rec.result?.usage.outputTokens ?? 0,
          embedding_tokens: rec.embeddingTokens,
          ...timings,
          commit_ms: Date.now() - commitStarted,
        },
        "ai reply timing",
      );
      return outcome;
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
    assist ? stillWaiting(rec) : handToTeam(rec, reason, summary);
  // Already with the team: nothing changes, but the customer is not left
  // without any answer. They get the waiting notice again, unless one went
  // out in the last WAIT_NOTICE_MINUTES or a person is active (the same idle
  // rule as an assist reply, checked under the conversation lock). The owner's
  // personal number is told too, in the same transaction, at the same pace.
  const stillWaiting = async (rec: Decision) => {
    const outcome = await commit(rec, async (tx) => {
      const [recent] = await tx`
            select 1 from public.messages
             where conversation_id = ${conversationId} and direction = 'outbound'
               and source in ('ai', 'system') and body = ${notice} and status <> 'failed'
               and created_at > now() - make_interval(mins => ${WAIT_NOTICE_MINUTES})
             limit 1`;
      if (recent) return {};
      const [row] = await tx<{ id: string | null }[]>`
            select app.ai_assist_reply(${conversationId}, ${conv.version}, ${notice},
                                       ${idleMinutes}) as id`;
      if (!row?.id) return {};
      rec.flags.push("wait_notice");
      // In a savepoint: a problem with the owner's alert never undoes the notice.
      await tx
        .savepoint(
          (sp) => sp`
            select app.owner_notify(${tenantId}, 'human_handover', ${`waiting:${messageId}`},
                                    ${conversationId}, ${sp.json({ reason: "customer_waiting" })})`,
        )
        .catch((e: unknown) =>
          deps.log.warn({ tenantId, err: safeError(e) }, "owner waiting alert not created"),
        );
      return { messageId: row.id };
    });
    // Best-effort and after the commit, as for a handover (the sweeper covers a lost job).
    if (rec.flags.includes("wait_notice"))
      await queueOwnerNotifications(deps, tenantId, conversationId);
    return outcome;
  };
  const handToTeam = async (rec: Decision, reason: string, summary: string | null) => {
    // The note for the team is kept only if the platform wants summaries.
    const outcome = await commitHandover(
      rec,
      reason,
      rules.handover.includeSummary ? summary : null,
    );
    // The handover is committed. Telling the owner is separate and best-effort:
    // it can never fail or delay the handover (the sweeper covers a lost job).
    if (rules.handover.notifyOwner) await queueOwnerNotifications(deps, tenantId, conversationId);
    return outcome;
  };
  const commitHandover = (rec: Decision, reason: string, summary: string | null) =>
    commit(rec, async (tx) => {
      const [row] = await tx<{ ok: boolean }[]>`
        select app.ai_handover(${conversationId}, ${conv.version}, ${reason}, ${notice},
                               ${summary}) as ok
      `;
      if (!row?.ok) return { outcome: "superseded" };
      const [sys] = await tx<{ id: string }[]>`
        select id from public.messages
         where conversation_id = ${conversationId} and source = 'system' and status = 'pending'
           and purpose is null
         order by created_at desc limit 1`;
      return { messageId: sys?.id ?? null };
    });

  // Start the knowledge search now, alongside the limit check below (it is the
  // slow network step). Its result is only used once the checks pass.
  // Not needed when the answer does not come from the model (a clear yes to a
  // photo offer, a handover trigger).
  const startRetrieval = () => {
    const retrieveStarted = Date.now();
    const r = retrieve(deps, ai, tenantId, customerText).then((x) => ({
      ...x,
      ms: Date.now() - retrieveStarted,
    }));
    r.catch(() => {}); // handled where it is awaited
    return r;
  };
  let retrieval =
    customerText && !trigger && offerResolution?.status !== "accepted" ? startRetrieval() : null;
  // The live catalog does not depend on the knowledge search: read it meanwhile.
  const orderingStarted = Date.now();
  const orderingLoad = customerText
    ? withTenant(deps.sql, tenantId, (tx) =>
        loadOrdering(tx, conversationId, history.map((t) => t.text).join("\n")),
      ).then((ordering) => ({ ordering, ms: Date.now() - orderingStarted }))
    : null;
  orderingLoad?.catch(() => {}); // handled where it is awaited

  // 2. Limits (platform-managed): over the limit → a human takes it.
  const used = state.used;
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

  // 4a. Handover triggers (platform behaviour).
  if (trigger) {
    const summaries = {
      customer_request: "The customer asked to talk to a person.",
      complaint: "The customer has a complaint.",
      angry: "The customer seems upset.",
    } as const;
    return handover(
      {
        outcome: "handover",
        passages: [],
        result: null,
        embeddingTokens: 0,
        flags: [`trigger_${trigger}`],
      },
      trigger === "customer_request" ? "customer_request" : "complaint",
      `${summaries[trigger]} Their message: "${customerText.slice(0, 300)}"`,
    );
  }

  // 4b. A clear yes to the photo offer: send the photos, no model call.
  if (offerResolution?.status === "accepted" && offer) {
    let catalog: OrderingContext | null = null;
    try {
      catalog = (await orderingLoad!).ordering;
    } catch {
      catalog = null;
    }
    const items: CatalogItem[] = [];
    for (const id of offer.product_ids) {
      const item = catalog?.items.find((i) => i.productId === id && i.photo);
      if (item) items.push(item);
    }
    const photos = items.slice(0, rules.images.maxPhotos);
    if (photos.length && catalog) {
      const shown = catalog;
      return commit(
        {
          outcome: "sent",
          passages: [],
          result: null,
          embeddingTokens: 0,
          flags: ["photo_consent_yes"],
        },
        async (tx) => {
          const [row] = await begin(tx, photoIntro(language));
          if (!row?.id) return { outcome: "superseded" };
          const alsoSend: string[] = [];
          for (const item of photos) {
            const [photo] = await tx<{ id: string | null }[]>`
              select app.ai_attach_photo(${row.id}, ${item.productId},
                                         ${formatProductCaption(language, item, shown)}) as id`;
            if (photo?.id) alsoSend.push(photo.id);
          }
          return { messageId: row.id, alsoSend };
        },
      );
    }
    // The products are gone (or have no photo now): answer normally.
    offerResolution.status = "ignored";
    retrieval = startRetrieval();
  }

  // 4c. Retrieve and decide.
  let passages: Passage[] = [];
  let embeddingTokens = 0;
  let result: ReplyOutcome;
  let ordering: OrderingContext | null = null;
  try {
    const waited = await retrieval!;
    ({ passages, embeddingTokens } = waited);
    passages = [...passages, ...businessPassage(config)];
    timings.retrieval_ms = waited.ms;
    timings.embedding_ms = waited.embeddingMs;
    timings.vector_search_ms = waited.searchMs;
    const loaded = await orderingLoad!;
    ordering = loaded.ordering && { ...loaded.ordering, stockDisplay: rules.products.stockDisplay };
    timings.ordering_ms = loaded.ms;
    result = await decideReply({
      ordering,
      chat: ai.chat,
      profile: profileOf(config, behavior),
      language,
      passages,
      history,
      customerText,
      customerName: conv.customer_name,
      offeredProductIds: state.offeredProductIds,
    });
    timings.prompt_build_ms = result.timings.promptBuildMs;
    timings.openai_total_ms = result.timings.modelMs;
    timings.postprocess_ms = result.timings.postprocessMs;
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
  if (result.order) {
    // An order step: the database does the work and writes the customer's
    // message, in ONE transaction with the reply. If a person acted meanwhile,
    // or the step cannot be done, nothing is kept (no order, no draft).
    const order = result.order;
    const step = { flag: `order_${order.intent}` };
    try {
      return await commit({ ...rec, outcome: "sent" }, async (tx) => {
        const done = await runOrderStep(tx, conversationId, language, order, ordering);
        step.flag = done.flag;
        rec.flags.push(done.flag);
        const [row] = await begin(tx, done.text);
        if (!row?.id) throw new Superseded();
        return { messageId: row.id };
      });
    } catch (e) {
      if (e instanceof Superseded)
        return commit({ ...rec, outcome: "superseded" }, async () => ({}));
      if (e instanceof NeedsPerson) {
        return handover(
          { ...rec, outcome: "handover", flags: [...flags, `${step.flag}_handover`] },
          "other",
          e.summary,
        );
      }
      throw e;
    }
  }
  // Several clarifying questions in a row and still no answer: a person takes it.
  const limit = rules.handover.maxClarifications;
  if (d.decision === "send" && d.action === "clarify" && limit > 0) {
    let streak = 0;
    while (state.outcomes[streak] === "clarify") streak++;
    if (streak >= limit) {
      return handover(
        { ...rec, outcome: "handover", flags: [...flags, "repeated_unresolved"] },
        "no_information",
        `The assistant asked ${streak} clarifying questions and still could not answer.`,
      );
    }
  }
  if (d.decision === "handover") {
    return handover(
      { ...rec, outcome: d.reason === "guard_blocked" ? "blocked" : "handover" },
      d.reason,
      d.summary,
    );
  }
  return commit({ ...rec, outcome: d.action === "clarify" ? "clarify" : "sent" }, async (tx) => {
    const [row] = await begin(tx, d.reply);
    if (!row?.id) return { outcome: "superseded" };
    // Product photos follow the reply. The picture is chosen by the database
    // and the caption is written here from the live catalog, never by the model.
    const alsoSend: string[] = [];
    for (const item of ordering ? result.photos : []) {
      const [photo] = await tx<{ id: string | null }[]>`
        select app.ai_attach_photo(${row.id}, ${item.productId},
                                   ${formatProductCaption(language, item, ordering!)}) as id`;
      if (photo?.id) alsoSend.push(photo.id);
    }
    if (alsoSend.length) rec.flags.push("photos_sent");
    // Photos offered, not sent: remember the offer, so the customer's next
    // message is read as the answer (and the same product is not offered again).
    const offered = result.photoOffer.map((i) => i.productId);
    if (offered.length && rules.images.mode === "ask_first") {
      await tx`
        insert into public.conversation_photo_offers
          (tenant_id, conversation_id, product_ids, offer_message_id, expires_at)
        values (${tenantId}, ${conversationId}, ${[...new Set(offered)].slice(0, 3)}::uuid[], ${row.id},
                now() + make_interval(mins => ${rules.images.offerMinutes}))
        on conflict (conversation_id) where status = 'pending' do nothing`;
      rec.flags.push("photo_offered");
    }
    return { messageId: row.id, alsoSend };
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
               'handover' as weak_context_action, 
               null as handover_message, true as assist_after_handover, 10 as agent_idle_minutes,
               0 as monthly_reply_limit, '0' as monthly_token_limit,
               t.name as business_name, coalesce(s.default_language, 'en') as default_language,
               (select g.version from public.platform_ai_settings g where g.id) as behavior_version,
               st.business_category, st.address, st.website, st.contact_phone, st.contact_email,
               st.social_links
          from public.tenants t left join public.tenant_settings s on s.tenant_id = t.id
          left join public.stores st on st.tenant_id = t.id
         where t.id = app.worker_tenant()`,
    ).then((r) => r[0]!));

  const behavior = await activeBehavior(deps.sql, config.behavior_version, deps.log);
  const detected = detectLanguage(question);
  const language = replyLanguage(behavior, config, detected, null, null);

  let passages: Passage[] = [];
  let embeddingTokens = 0;
  let result: ReplyOutcome | null = null;
  let error: string | null = null;
  try {
    ({ passages, embeddingTokens } = await retrieve(deps, ai, tenantId, question));
    passages = [...passages, ...businessPassage(config)];
    result = await decideReply({
      chat: ai.chat,
      profile: profileOf(config, behavior),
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
