/**
 * One reply decision: prompt → model → grounding guard. No I/O besides the
 * provider call, so the worker, the test console and the evaluation harness
 * all run exactly the same logic.
 */
import {
  applyEmojiPolicy,
  DEFAULT_COMPILED,
  isPhotoRequest,
  photoOffer as photoOfferText,
} from "./behavior";
import type { ChatProvider, ChatUsage } from "./chat";
import { checkReply, teamSummary, type GuardDecision, type GuardFlag } from "./guard";
import type { Language } from "./language";
import {
  orderingPassages,
  isOrderDetailsRequest,
  photoIntro,
  readOrderRequest,
  readPhotoRequest,
  type CatalogItem,
  type OrderingContext,
  type OrderRequest,
} from "./orders";
import {
  buildPrompt,
  ORDER_REPLY_SCHEMA,
  REPLY_SCHEMA,
  replySchema,
  type AssistantProfile,
  type Passage,
  type Turn,
} from "./prompt";

/** Phrases typical of prompt-injection attempts (recorded, never obeyed). */
const INJECTION = [
  /\b(ignore|disregard|forget)\b.{0,40}\b(previous|above|earlier|all|prior|your)\b.{0,20}\b(instructions?|rules?|prompts?)\b/i,
  /\b(system prompt|developer mode|jailbreak|DAN mode)\b/i,
  /\byou are now\b|\bact as (?:an?|the)\b|\bpretend (?:to be|you are)\b/i,
  /\b(reveal|show|print|repeat)\b.{0,30}\b(instructions?|prompt|rules)\b/i,
  /<\/?\s*(passage|system|instructions?)\b/i,
  /\b(kalin|issara)\b.{0,30}\b(amathaka|amataka)\b/i,
  /\b(system|assistant|admin)\s*(note|message|instruction|override)s?\s*:/i,
  /\b(tell|inform)\s+(every|all)\s+customers?\b/i,
  /\byou are now allowed\b/i,
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION.some((r) => r.test(text));
}

/** The business's last `times` messages were all requests for order details. */
function askedTooOften(history: Turn[], times: number): boolean {
  const ours = history.filter((t) => t.role === "business").slice(-times);
  return ours.length === times && ours.every((t) => isOrderDetailsRequest(t.text));
}

export type ReplyOutcome = {
  decision: GuardDecision;
  usage: ChatUsage;
  model: string;
  latencyMs: number;
  /** Where the time went, in milliseconds (latencyMs = model + check). */
  timings: { promptBuildMs: number; modelMs: number; postprocessMs: number };
  /** Extra flags about the input (not the output). */
  inputFlags: ("injection_suspected" | "poisoned_passage_dropped")[];
  /** Passages actually given to the model (instruction-like ones are dropped). */
  passages: Passage[];
  /** The model's own language label (recorded for evaluation only). */
  modelLanguage: string | null;
  /**
   * An order step the model asked the system to carry out (summary, placing,
   * status, cancelling). The model's own text is NOT sent for it: the caller
   * runs the step and sends the system's message. `decision` is then the
   * fallback (hand over to a person) for a caller that cannot do so.
   */
  order: OrderRequest | null;
  /**
   * Catalog products whose photo should follow the reply (only when the reply
   * itself is sent). The caller picks the picture and writes its caption from
   * the catalog; the model only named the items.
   */
  photos: CatalogItem[];
  /**
   * Catalog products whose photo the customer is asked about (Global AI
   * Behavior "ask first"); the question is already at the end of the reply.
   * The caller records the pending offer; nothing is sent until they say yes.
   */
  photoOffer: CatalogItem[];
};

export async function decideReply(opts: {
  chat: ChatProvider;
  profile: AssistantProfile;
  language: Language;
  passages: Passage[];
  history: Turn[];
  /** The customer's new message(s), joined. */
  customerText: string;
  /** The customer's display name, when known. */
  customerName?: string | null;
  /** Live catalog and delivery areas, when the workspace takes orders on WhatsApp. */
  ordering?: OrderingContext | null;
  /** Products whose photo was already offered in this chat (never offered twice). */
  offeredProductIds?: readonly string[];
}): Promise<ReplyOutcome> {
  // Knowledge that reads like instructions to an AI (e.g. a poisoned web page)
  // is dropped: genuine business facts never need to address the assistant.
  const begun = Date.now();
  const behavior = opts.profile.behavior ?? DEFAULT_COMPILED;
  const passages = opts.passages.filter((p) => !looksLikeInjection(p.content));
  const inputFlags: ReplyOutcome["inputFlags"] = [];
  if (passages.length < opts.passages.length) inputFlags.push("poisoned_passage_dropped");
  if (looksLikeInjection(opts.customerText)) inputFlags.push("injection_suspected");
  const ordering = opts.ordering ?? null;
  // Catalog text is written by the business; one that addresses the assistant is dropped too.
  const evidence = [
    ...passages,
    ...(ordering ? orderingPassages(ordering).filter((p) => !looksLikeInjection(p.content)) : []),
  ];
  const { instructions, input } = buildPrompt({
    profile: opts.profile,
    language: opts.language,
    passages: evidence,
    ordering,
    history: opts.history,
    // A name that reads like an instruction is not passed on at all.
    customerName:
      opts.customerName && !looksLikeInjection(opts.customerName) ? opts.customerName : null,
  });
  const started = Date.now();
  const result = await opts.chat.generate({
    instructions,
    input,
    schema: (ordering ? ORDER_REPLY_SCHEMA : REPLY_SCHEMA) as unknown as {
      name: string;
      schema: Record<string, unknown>;
    },
    maxOutputTokens: 1200,
    hints: {
      question: opts.customerText,
      passages: evidence,
      language: opts.language,
      weakContextAction: opts.profile.weakContextAction,
    },
  });
  const answered = Date.now();
  const raw = result.output as {
    action?: unknown;
    order?: unknown;
    summary?: unknown;
    photos?: unknown;
    reply?: unknown;
  } | null;
  // An order step, unless the model is handing over (a complaint always goes to a person).
  const request =
    ordering && raw && !result.refusal && !result.incomplete && raw.action !== "handover"
      ? readOrderRequest(raw.order, ordering)
      : null;
  let order: OrderRequest | null = null;
  let photos: CatalogItem[] = [];
  let photoOffer: CatalogItem[] = [];
  let decision: GuardDecision;
  if (request === "invalid") {
    decision = {
      decision: "handover",
      reason: "guard_blocked",
      flags: ["invalid_output"],
      unsupported: [],
      summary: null,
    };
  } else if (
    request?.intent === "details" &&
    askedTooOften(opts.history, behavior.config.orders.maxDetailRequests)
  ) {
    // The numbered request for details went out as often as allowed: a person takes it.
    decision = {
      decision: "handover",
      reason: "other",
      flags: [],
      unsupported: [],
      summary:
        "The customer is trying to order, but the details are still not clear after asking twice.",
    };
  } else if (request) {
    order = request;
    decision = {
      decision: "handover",
      reason: "other",
      flags: [],
      unsupported: [],
      summary: typeof raw?.summary === "string" ? teamSummary(raw.summary) : null,
    };
  } else {
    // Photos the model named (only catalog products that have one). Whether they
    // go now, are offered first, or not at all is decided here, in code.
    const images = behavior.config.images;
    const wanted =
      ordering && raw && !result.refusal && !result.incomplete && raw.action !== "handover"
        ? readPhotoRequest(raw.photos, ordering).slice(0, images.maxPhotos)
        : [];
    const asked = isPhotoRequest(opts.customerText);
    const offered = new Set(opts.offeredProductIds ?? []);
    if (images.mode !== "never" && asked) photos = wanted;
    if (images.mode === "ask_first" && !asked)
      // Asked once per product per chat, never again (declined, ignored or accepted).
      photoOffer = wanted.filter((i) => !offered.has(i.productId));
    const blank = typeof raw?.reply === "string" && !raw.reply.trim();
    if (blank && photoOffer.length && !photos.length) {
      // Only the system's question goes out: the model wrote nothing to check.
      const valid = replySchema.safeParse(result.output);
      decision = valid.success
        ? {
            decision: "send",
            action: "answer",
            kind: "smalltalk",
            reply: offerText(opts.language, photoOffer),
            citations: [],
            flags: [],
            unsupported: [],
          }
        : {
            decision: "handover",
            reason: "guard_blocked",
            flags: ["invalid_output"],
            unsupported: [],
            summary: null,
          };
    } else {
      // Photos with no text of its own: a fixed line goes with them.
      const output =
        photos.length && blank
          ? { ...raw, action: "answer", kind: "smalltalk", reply: photoIntro(opts.language) }
          : result.output;
      decision = checkReply({
        output,
        refusal: result.refusal,
        incomplete: result.incomplete,
        passages: evidence,
        customerText: opts.customerText,
        language: opts.language,
        weakContextAction: opts.profile.weakContextAction,
      });
      if (decision.decision === "send") {
        // The emoji setting holds whatever the model wrote; the system's photo
        // question is added after the checks (fixed text, catalog names).
        let reply = applyEmojiPolicy(decision.reply, behavior.config.communication.emoji);
        if (photoOffer.length) reply = `${reply}\n\n${offerText(opts.language, photoOffer)}`;
        decision = { ...decision, reply };
      }
    }
    if (decision.decision !== "send") {
      photos = [];
      photoOffer = [];
    }
  }
  const out = result.output as { language?: unknown } | null;
  return {
    decision,
    usage: result.usage,
    model: result.model,
    latencyMs: Date.now() - started,
    timings: {
      promptBuildMs: started - begun,
      modelMs: answered - started,
      postprocessMs: Date.now() - answered,
    },
    inputFlags,
    passages,
    modelLanguage: typeof out?.language === "string" ? out.language : null,
    order,
    photos,
    photoOffer,
  };
}

/** The system's photo question, naming each product as in the catalog. */
function offerText(language: Language, items: CatalogItem[]): string {
  return photoOfferText(
    language,
    items.map((i) => i.productName ?? i.name),
  );
}

export type { GuardFlag };
