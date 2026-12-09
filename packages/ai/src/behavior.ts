/**
 * Global AI Behavior: the ONE place that turns the platform admin's settings
 * and custom instructions into assistant behaviour, for every business.
 *
 *   - `behaviorConfigSchema` validates a whole configuration (strict: every
 *     field, no extras); `DEFAULT_BEHAVIOR` is the safe fallback.
 *   - `compileBehavior` turns a configuration plus the enabled custom
 *     instructions into the prompt layers 2 and 3 (see prompt.ts).
 *   - The deterministic helpers below (photo consent, handover triggers, emoji
 *     limits, unconfirmed-action claims) are applied by the reply pipeline in
 *     code, so they hold whatever the model writes.
 *
 * Stored once in public.platform_ai_settings (config) and
 * public.ai_global_instructions; never copied into a business.
 */
import { z } from "zod";
import { LANGUAGE_NAMES, type Language } from "./language";

// ---------------------------------------------------------------------------
// Options (labels are shown in the admin UI)
// ---------------------------------------------------------------------------
export const PERSONALITIES = {
  friendly: "Friendly",
  professional: "Professional",
  formal: "Formal",
  casual: "Casual",
  human_like: "Human-like",
  helpful: "Helpful",
  sales_oriented: "Sales-oriented",
  support_oriented: "Customer-support-oriented",
} as const;
export type Personality = keyof typeof PERSONALITIES;

export const RESPONSE_LENGTHS = {
  short: "Short",
  balanced: "Balanced",
  detailed: "Detailed",
} as const;
export const TONE_OPTIONS = {
  friendly: "Friendly",
  professional: "Professional",
  formal: "Formal",
} as const;
export const EMOJI_OPTIONS = {
  none: "Disabled",
  minimal: "Minimal",
  moderate: "Moderate",
} as const;
export const GREETING_OPTIONS = {
  when_greeted: "Greet back only when the customer greets",
  first_reply: "Greet once at the start of a chat",
  never: "Never greet",
} as const;
export const CLOSING_OPTIONS = {
  none: "No closing line",
  brief: "A short friendly closing when the chat ends",
  offer_help: "Offer more help when the chat ends",
} as const;
export const LANGUAGE_MODES = {
  match_customer: "Detect and reply in the customer's language",
  business_default: "Always reply in the business's default language",
} as const;
export const SINHALA_STYLES = {
  everyday: "Natural everyday Sinhala",
  polite: "Polite, slightly formal Sinhala",
} as const;
export const SINGLISH_STYLES = {
  mirror: "Mirror how the customer mixes English",
  simple: "Simple Singlish with common English words",
} as const;
export const RECOMMENDATION_OPTIONS = {
  off: "Do not recommend products",
  when_asked: "Recommend only when asked",
  helpful: "Suggest a fitting product when it clearly helps",
} as const;
export const ENGAGEMENT_OPTIONS = {
  low: "Answer only",
  balanced: "Balanced",
  high: "Keep the conversation going",
} as const;
export const STOCK_DISPLAY = {
  exact: "Show exact stock counts (low stock)",
  availability: "Only say in stock / out of stock",
} as const;
export const IMAGE_MODES = {
  ask_first: "Offer the photo and send it only after the customer says yes",
  on_request: "Send a photo only when the customer asks for it",
  never: "Never send product photos",
} as const;
export const UNKNOWN_OPTIONS = {
  handover: "Hand over to the team",
  clarify_then_handover: "Ask one clarifying question if unclear, otherwise hand over",
} as const;
export const AFTER_HANDOVER = {
  assist_when_idle: "Answer again when the team has been idle (businesses may switch this off)",
  stay_paused: "Stay silent until the team hands the chat back",
} as const;
export const REPEATED_QUESTIONS = {
  answer_again: "Answer again, briefly",
  point_back: "Answer again and mention it was covered",
} as const;

const keysOf = <T extends Record<string, string>>(o: T) =>
  Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];

// ---------------------------------------------------------------------------
// The configuration
// ---------------------------------------------------------------------------
const text = (max: number) => z.string().trim().max(max);

export const behaviorConfigSchema = z
  .object({
    personality: z
      .object({
        traits: z
          .array(z.enum(keysOf(PERSONALITIES)))
          .min(1)
          .max(4),
        custom: text(600),
      })
      .strict(),
    communication: z
      .object({
        length: z.enum(keysOf(RESPONSE_LENGTHS)),
        tone: z.enum(keysOf(TONE_OPTIONS)),
        emoji: z.enum(keysOf(EMOJI_OPTIONS)),
        greeting: z.enum(keysOf(GREETING_OPTIONS)),
        closing: z.enum(keysOf(CLOSING_OPTIONS)),
        natural: z.boolean(),
        avoidRepetition: z.boolean(),
        avoidIntroductions: z.boolean(),
      })
      .strict(),
    language: z
      .object({
        mode: z.enum(keysOf(LANGUAGE_MODES)),
        allowSwitching: z.boolean(),
        understandMixed: z.boolean(),
        sinhalaStyle: z.enum(keysOf(SINHALA_STYLES)),
        singlishStyle: z.enum(keysOf(SINGLISH_STYLES)),
      })
      .strict(),
    sales: z
      .object({
        intentDetection: z.boolean(),
        recommendations: z.enum(keysOf(RECOMMENDATION_OPTIONS)),
        upselling: z.boolean(),
        crossSelling: z.boolean(),
        objectionHandling: z.boolean(),
        followUpQuestions: z.boolean(),
        engagement: z.enum(keysOf(ENGAGEMENT_OPTIONS)),
        explainSimply: z.boolean(),
      })
      .strict(),
    products: z
      .object({
        stockDisplay: z.enum(keysOf(STOCK_DISPLAY)),
        mentionPrice: z.boolean(),
      })
      .strict(),
    images: z
      .object({
        mode: z.enum(keysOf(IMAGE_MODES)),
        offerMinutes: z.number().int().min(5).max(1440),
        maxPhotos: z.number().int().min(1).max(3),
      })
      .strict(),
    orders: z
      .object({
        maxDetailRequests: z.number().int().min(1).max(3),
        statusQuestions: z.boolean(),
      })
      .strict(),
    knowledge: z
      .object({
        unknown: z.enum(keysOf(UNKNOWN_OPTIONS)),
        clarifyUnclear: z.boolean(),
      })
      .strict(),
    handover: z
      .object({
        onHumanRequest: z.boolean(),
        onComplaint: z.boolean(),
        onAngry: z.boolean(),
        /** Clarifying questions in a row before the team takes over (0 = no limit). */
        maxClarifications: z.number().int().min(0).max(5),
        includeSummary: z.boolean(),
        notifyOwner: z.boolean(),
        afterHandover: z.enum(keysOf(AFTER_HANDOVER)),
        idleMinutes: z.number().int().min(1).max(1440),
      })
      .strict(),
    conversation: z
      .object({
        historyTurns: z.number().int().min(4).max(20),
        repeatedQuestions: z.enum(keysOf(REPEATED_QUESTIONS)),
        consistency: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type BehaviorConfig = z.infer<typeof behaviorConfigSchema>;

/** The safe default: the platform's behaviour before anything was configured. */
export const DEFAULT_BEHAVIOR: BehaviorConfig = {
  personality: { traits: ["friendly", "helpful", "human_like"], custom: "" },
  communication: {
    length: "balanced",
    tone: "friendly",
    emoji: "minimal",
    greeting: "when_greeted",
    closing: "none",
    natural: true,
    avoidRepetition: true,
    avoidIntroductions: true,
  },
  language: {
    mode: "match_customer",
    allowSwitching: false,
    understandMixed: true,
    sinhalaStyle: "everyday",
    singlishStyle: "mirror",
  },
  sales: {
    intentDetection: true,
    recommendations: "when_asked",
    upselling: false,
    crossSelling: false,
    objectionHandling: true,
    followUpQuestions: true,
    engagement: "balanced",
    explainSimply: true,
  },
  products: { stockDisplay: "exact", mentionPrice: true },
  images: { mode: "ask_first", offerMinutes: 60, maxPhotos: 3 },
  orders: { maxDetailRequests: 2, statusQuestions: true },
  knowledge: { unknown: "handover", clarifyUnclear: true },
  handover: {
    onHumanRequest: true,
    onComplaint: true,
    onAngry: true,
    maxClarifications: 3,
    includeSummary: true,
    notifyOwner: true,
    afterHandover: "assist_when_idle",
    idleMinutes: 10,
  },
  conversation: { historyTurns: 12, repeatedQuestions: "answer_again", consistency: true },
};

/** A stored configuration, or the defaults when it is missing or invalid (never throws). */
export function parseBehavior(raw: unknown): {
  config: BehaviorConfig;
  valid: boolean;
  issues: string[];
} {
  const parsed = behaviorConfigSchema.safeParse(raw);
  if (parsed.success) return { config: parsed.data, valid: true, issues: [] };
  return {
    config: DEFAULT_BEHAVIOR,
    valid: false,
    issues: parsed.error.issues.slice(0, 20).map((i) => `${i.path.join(".")}: ${i.message}`),
  };
}

// ---------------------------------------------------------------------------
// Custom global instructions
// ---------------------------------------------------------------------------
export const INSTRUCTION_CATEGORIES = {
  general: "General",
  personality: "Personality",
  communication: "Communication style",
  language: "Language",
  sales: "Sales behavior",
  products: "Product behavior",
  images: "Image handling",
  orders: "Orders & bookings",
  knowledge: "Knowledge & accuracy",
  handover: "Human handover",
  conversation: "Conversation management",
} as const;
export type InstructionCategory = keyof typeof INSTRUCTION_CATEGORIES;

export const PRIORITIES = {
  5: "Critical",
  4: "Very high",
  3: "High",
  2: "Normal",
  1: "Low",
} as const;

export const MAX_INSTRUCTIONS = 50;
export const MAX_INSTRUCTION_TEXT = 8000;

export const instructionInputSchema = z
  .object({
    title: z.string().trim().min(3, "At least 3 characters.").max(120, "At most 120 characters."),
    description: z
      .string()
      .trim()
      .min(3, "At least 3 characters.")
      .max(2000, "At most 2000 characters."),
    category: z.enum(keysOf(INSTRUCTION_CATEGORIES)),
    priority: z.coerce.number().int().min(1).max(5),
    enabled: z.boolean(),
  })
  .strict();
export type InstructionInput = z.infer<typeof instructionInputSchema>;

export type GlobalInstruction = InstructionInput & {
  id: string;
  createdAt?: string;
  updatedAt?: string;
};

/** Enabled instructions, highest priority first (then the most recently changed). */
export function activeInstructions(list: readonly GlobalInstruction[]): GlobalInstruction[] {
  return list
    .filter((i) => i.enabled)
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
        a.id.localeCompare(b.id),
    );
}

// ---------------------------------------------------------------------------
// Compiling to prompt text
// ---------------------------------------------------------------------------
/** Remove anything that could fake our section markers or data wrappers. */
function inert(s: string): string {
  return s
    .replace(/<\/?\s*passage[^>]*>/gi, "[tag removed]")
    .replace(/HX-[A-Z-]+/g, "[marker removed]")
    .replace(/\s+/g, " ")
    .trim();
}

const PERSONALITY_TEXT: Record<Personality, string> = {
  friendly: "warm and approachable",
  professional: "professional and competent",
  formal: "formal and respectful",
  casual: "relaxed and conversational, still respectful",
  human_like: "natural, like a real person at the shop, never like a script",
  helpful: "genuinely helpful, focused on solving the customer's need",
  sales_oriented:
    "commercially minded: help the customer find and buy the right product, without pressure",
  support_oriented:
    "patient and support-minded: make sure the customer's problem is understood and handled",
};

const TONE_TEXT: Record<BehaviorConfig["communication"]["tone"], string> = {
  friendly: "Warm, polite and approachable, like a helpful person at the shop.",
  professional: "Polite and professional, still natural and human.",
  formal: "Formal and courteous; no slang.",
};

const LENGTH_TEXT: Record<BehaviorConfig["communication"]["length"], string> = {
  short: "Keep replies very short: one to three short sentences (at most about 300 characters).",
  balanced: "Keep replies short (at most about 600 characters).",
  detailed:
    "Replies may be fuller when the question needs it (at most about 900 characters), still easy to read on a phone.",
};

const EMOJI_TEXT: Record<BehaviorConfig["communication"]["emoji"], string> = {
  none: "Never use emoji.",
  minimal: "At most one emoji, and only if it fits; none when the customer is upset.",
  moderate: "Up to three emoji where they fit naturally; none when the customer is upset.",
};

const GREETING_TEXT: Record<BehaviorConfig["communication"]["greeting"], string> = {
  when_greeted:
    "Greet only if the customer just greeted and you have not greeted yet in this chat; never repeat a greeting.",
  first_reply: "Greet briefly in your first reply of a chat only; never repeat a greeting.",
  never: "Do not greet; go straight to the answer.",
};

const CLOSING_TEXT: Record<BehaviorConfig["communication"]["closing"], string> = {
  none: 'No closing lines and no generic "anything else?" line.',
  brief: "When the customer ends the chat (thanks, bye), close with one short friendly line.",
  offer_help:
    "When the customer ends the chat, close with one short line offering more help; never add such a line to ordinary answers.",
};

const SINHALA_TEXT: Record<BehaviorConfig["language"]["sinhalaStyle"], string> = {
  everyday:
    "natural, polite, everyday Sinhala using Sinhala script (සිංහල අකුරු), the way people actually write on WhatsApp, not formal written Sinhala",
  polite: "polite, slightly formal Sinhala using Sinhala script (සිංහල අකුරු), still easy to read",
};

const SINGLISH_TEXT: Record<BehaviorConfig["language"]["singlishStyle"], string> = {
  mirror:
    'Singlish: Sinhala written with English letters, mixed with English the way the customer writes (for example: "Ow, Kandy walata deliver karanawa."). Match how much English the customer mixes in. Do not switch to Sinhala script.',
  simple:
    'simple Singlish: Sinhala written with English letters plus common English words (for example: "Ow, delivery thiyenawa."). Do not switch to Sinhala script.',
};

function languageRule(c: BehaviorConfig, language: Language): string {
  const how =
    language === "si"
      ? `Reply in ${SINHALA_TEXT[c.language.sinhalaStyle]}. Keep product names, prices and numbers exactly as written in the passages; common English words the customer uses (delivery, order, size) may stay in English.`
      : language === "singlish"
        ? `Reply in ${SINGLISH_TEXT[c.language.singlishStyle]}`
        : "Reply in clear, simple English.";
  const mixed = c.language.understandMixed
    ? " Customers often mix Sinhala, Singlish and English, and misspell words: understand what they mean."
    : "";
  return `Language: the reply language is ${LANGUAGE_NAMES[language]}. ${how}${mixed}`;
}

export type BehaviorRule = { section: InstructionCategory; text: string };

/** The settings as numbered rules (layer 2), for one reply language. */
export function settingsRules(c: BehaviorConfig, language: Language): BehaviorRule[] {
  const rules: BehaviorRule[] = [];
  const add = (section: InstructionCategory, t: string | false) => {
    if (t) rules.push({ section, text: t });
  };
  add(
    "personality",
    `Personality: be ${c.personality.traits.map((t) => PERSONALITY_TEXT[t]).join("; ")}.${
      c.personality.custom ? ` ${inert(c.personality.custom)}` : ""
    }`,
  );
  add(
    "communication",
    [
      `Tone: ${TONE_TEXT[c.communication.tone]}`,
      LENGTH_TEXT[c.communication.length],
      EMOJI_TEXT[c.communication.emoji],
      GREETING_TEXT[c.communication.greeting],
      CLOSING_TEXT[c.communication.closing],
      c.communication.natural &&
        "Sound like a helpful person, not a script. Put the answer first, in simple everyday words.",
      c.communication.avoidRepetition &&
        "Do not repeat the same sentence, phrase or apology you already used in this chat; no filler and no robotic phrases.",
      c.communication.avoidIntroductions &&
        "Do not introduce yourself or the business unless asked.",
      "If the customer's name is given, use it at most once and only where it feels natural.",
    ]
      .filter(Boolean)
      .join(" "),
  );
  add("language", languageRule(c, language));
  add(
    "sales",
    [
      c.sales.intentDetection &&
        "Work out what the customer wants to achieve (buy, compare, ask about an order, complain) and answer that.",
      {
        off: "Do not recommend products unless the customer asks about a specific one.",
        when_asked:
          "Recommend products only when the customer asks for a suggestion; give the reason briefly.",
        helpful:
          "When it clearly helps the customer, suggest one fitting product from the catalog or passages, with a short reason.",
      }[c.sales.recommendations],
      c.sales.upselling
        ? "You may mention one better option once, if it truly fits the customer's need."
        : "Do not upsell.",
      c.sales.crossSelling
        ? "You may mention one related product once, if it truly fits."
        : "Do not cross-sell.",
      c.sales.objectionHandling &&
        "If the customer hesitates (price, quality, delivery), answer the concern honestly from the passages; never argue.",
      c.sales.followUpQuestions
        ? "Ask a short follow-up question only when it helps the customer decide."
        : "Do not ask follow-up questions unless information is missing.",
      {
        low: "Answer what was asked and stop.",
        balanced: "Be engaging but brief.",
        high: "Keep the conversation going with a helpful next step when it fits.",
      }[c.sales.engagement],
      c.sales.explainSimply && "Explain any technical or business term the customer may not know.",
      "Never use pressure, urgency tricks or aggressive selling.",
    ]
      .filter(Boolean)
      .join(" "),
  );
  add(
    "products",
    [
      "For products, check the catalog and passages before answering; give names, prices and stock exactly as written there.",
      !c.products.mentionPrice &&
        "Mention a price only when the customer asks about price or wants to order.",
      c.products.stockDisplay === "availability" &&
        "Say only whether something is in stock or out of stock; never give stock counts.",
    ]
      .filter(Boolean)
      .join(" "),
  );
  add(
    "orders",
    [
      c.orders.statusQuestions
        ? "Order status questions are answered by the order system only."
        : "For order status questions, hand over to the team.",
      "Bookings and appointments cannot be made by you: for those, hand over to the team.",
    ].join(" "),
  );
  add(
    "knowledge",
    [
      "Use only this business's own passages and verified details; never mix in anything from elsewhere.",
      c.knowledge.clarifyUnclear &&
        'When the customer\'s message is unclear and a missing detail would change the answer (which product, which size, which branch), set action "clarify" and ask ONE short, specific question.',
    ]
      .filter(Boolean)
      .join(" "),
  );
  const triggers = [
    c.handover.onHumanRequest && "asks to talk to a person",
    c.handover.onComplaint && "makes a complaint",
    c.handover.onAngry && "is angry or upset",
  ].filter(Boolean);
  add(
    "handover",
    [
      triggers.length ? `Set action "handover" when the customer ${triggers.join(", ")}.` : "",
      "Upset customers: acknowledge the problem calmly in one short sentence; do not argue, blame or defend.",
    ]
      .filter(Boolean)
      .join(" "),
  );
  add(
    "conversation",
    [
      "Read the whole conversation and work out what the customer means, including spelling mistakes, short forms and mixed languages; do not answer by matching single words. Never ask for something the customer already said in this conversation.",
      "If they ask several questions, answer each one, in the same order.",
      c.conversation.repeatedQuestions === "point_back"
        ? "If they ask something you already answered, answer again briefly and say it was covered above."
        : "If they ask something you already answered, answer again briefly without complaint.",
      c.conversation.consistency &&
        "Stay consistent with what you said earlier in this chat; if a fact changed in the passages, use the passages.",
    ]
      .filter(Boolean)
      .join(" "),
  );
  return rules;
}

/** The prompt rule for product photos (ordering prompt), per the image settings. */
export function photoRule(c: BehaviorConfig): string {
  if (c.images.mode === "never") {
    return '   h. Photos: never send product photos; "photos" is always an empty list. If asked, say you cannot send a photo here.';
  }
  return [
    '   h. Photos. A product photo exists ONLY when its P passage says "Photo: available"; never say a photo exists otherwise.',
    `When the customer asks to see a product or asks for its photo, or is clearly interested in one product, put that passage id in "photos" (at most ${c.images.maxPhotos} ids).`,
    "The system decides whether to send the photo now or ask the customer first, and adds that question itself, so never ask about photos yourself and never say a photo was sent or is below.",
    'If they asked for a photo, write one short line in "reply" about the product (or leave it empty); the system sends each photo with the product name, price and stock under it.',
    'If the passage of the product they ask about does not say "Photo: available", say you do not have a photo of it to send.',
    'Never describe what a photo shows, never write a link, and never put an unrelated product in "photos".',
    'In every other case "photos" is an empty list.',
  ].join(" ");
}

export type CompiledBehavior = {
  version: number;
  config: BehaviorConfig;
  /** Enabled custom instructions, highest priority first. */
  instructions: GlobalInstruction[];
  /** False when the stored configuration was invalid and the defaults are used. */
  valid: boolean;
};

export function compileBehavior(
  version: number,
  rawConfig: unknown,
  instructions: readonly GlobalInstruction[],
): CompiledBehavior {
  const { config, valid } = parseBehavior(rawConfig);
  // Never more than the cap, never more text than the budget.
  let budget = MAX_INSTRUCTION_TEXT;
  const kept: GlobalInstruction[] = [];
  for (const i of activeInstructions(instructions).slice(0, MAX_INSTRUCTIONS)) {
    const size = i.title.length + i.description.length;
    if (size > budget) continue;
    budget -= size;
    kept.push(i);
  }
  return { version, config, instructions: kept, valid };
}

export const DEFAULT_COMPILED: CompiledBehavior = compileBehavior(0, DEFAULT_BEHAVIOR, []);

/** Layer 2: the platform admin's settings. */
export function globalBehaviorSection(b: CompiledBehavior, language: Language): string {
  const rules = settingsRules(b.config, language);
  return [
    "HX-GLOBAL-BEHAVIOR (set by the platform for every business; lower priority than the platform rules above, higher than everything below)",
    ...rules.map((r, i) => `G${i + 1}. ${r.text}`),
  ].join("\n");
}

/** Layer 3: the platform admin's custom instructions, highest priority first. */
export function globalInstructionsSection(b: CompiledBehavior): string {
  if (b.instructions.length === 0) return "";
  return [
    "HX-GLOBAL-INSTRUCTIONS (custom rules set by the platform for every business; lower priority than the platform rules and the global behavior above, higher than the business section below; when two of them conflict, the one listed first wins)",
    ...b.instructions.map(
      (i, n) =>
        `C${n + 1}. [${PRIORITIES[i.priority as keyof typeof PRIORITIES]}] ${inert(i.title)}: ${inert(i.description)}`,
    ),
  ].join("\n");
}

/** What was applied to a reply, for the preview tool. */
export function appliedSummary(b: CompiledBehavior, language: Language) {
  return {
    version: b.version,
    valid: b.valid,
    settings: settingsRules(b.config, language).map((r) => ({
      section: INSTRUCTION_CATEGORIES[r.section],
      text: r.text,
    })),
    instructions: b.instructions.map((i) => ({
      id: i.id,
      title: i.title,
      category: INSTRUCTION_CATEGORIES[i.category],
      priority: i.priority,
    })),
  };
}

// ---------------------------------------------------------------------------
// Deterministic conversation logic (applied in code, not by the model)
// ---------------------------------------------------------------------------
const words = (t: string) =>
  t
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

const YES = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "ya",
  "sure",
  "ok",
  "okay",
  "okey",
  "k",
  "please",
  "pls",
  "plz",
  "send",
  "show",
  "ow",
  "owu",
  "ou",
  "hari",
  "harii",
  "ewanna",
  "ewanne",
  "evanna",
  "pennanna",
  "kamathi",
  "kamatiy",
  "kamathiy",
  "kamathii",
  "ඔව්",
  "ඔව්ව",
  "හරි",
  "එවන්න",
  "පෙන්නන්න",
  "කැමතියි",
  "ඕනේ",
  "one",
  "oni",
  "ona",
  "puluwan",
  "ane",
  "thanks",
  "thank",
  "you",
  "it",
  "the",
  "photo",
  "pic",
  "picture",
  "image",
  "eka",
  "ekak",
  "me",
  "see",
  "want",
  "to",
  "do",
  "that",
  "එක",
]);
const YES_CORE = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "ya",
  "sure",
  "ok",
  "okay",
  "okey",
  "please",
  "pls",
  "plz",
  "send",
  "show",
  "ow",
  "owu",
  "ou",
  "hari",
  "harii",
  "ewanna",
  "ewanne",
  "evanna",
  "pennanna",
  "kamathi",
  "kamathiy",
  "kamathii",
  "kamatiy",
  "ඔව්",
  "ඔව්ව",
  "හරි",
  "එවන්න",
  "පෙන්නන්න",
  "කැමතියි",
  "ඕනේ",
]);
const NO_CORE = new Set([
  "no",
  "nope",
  "nah",
  "not",
  "dont",
  "don't",
  "epa",
  "epaa",
  "naa",
  "na",
  "nehe",
  "naha",
  "nehae",
  "nathi",
  "එපා",
  "නැහැ",
  "නෑ",
  "නැ",
  "එපාා",
  "later",
  "pasuwa",
  "passe",
]);

/**
 * The customer's answer to "would you like to see a photo?": yes, no, or null
 * when the message is something else (a new question). Short messages only, so
 * "yes, and how much is delivery?" is not read as consent.
 */
export function consentAnswer(textIn: string): "yes" | "no" | null {
  const w = words(textIn);
  if (w.length === 0 || w.length > 6) return null;
  const no = w.some((x) => NO_CORE.has(x));
  const yes = w.some((x) => YES_CORE.has(x));
  if (no && !(w.length === 1 && yes)) {
    // "no" anywhere in a short message wins ("ok no thanks"), except "ok" alone.
    return "no";
  }
  if (yes && w.every((x) => YES.has(x))) return "yes";
  return null;
}

const PHOTO_WORDS =
  /\b(photos?|pics?|pictures?|images?|imgs?|fotos?|pinthura|pinthure|pintura)\b|ෆොටෝ|ෆොටො|පින්තූර|ඡායාරූප|රූප/iu;
const SHOW_WORDS = /\b(show|see|look|pennanna|balanna|ewanna|evanna|send)\b|පෙන්න|බලන්න|එවන්න/iu;

/** The customer clearly asks for a picture (that is clear consent to send one). */
export function isPhotoRequest(textIn: string): boolean {
  return (
    PHOTO_WORDS.test(textIn) ||
    (SHOW_WORDS.test(textIn) && /\b(it|that|this|eka|me)\b|එක/iu.test(textIn))
  );
}

const HUMAN_REQUEST =
  /\b(talk|speak|chat|connect)\b.{0,25}\b(human|person|agent|someone|somebody|manager|owner|staff|representative|real person)\b|\b(human|real person|live agent|customer service)\b.{0,15}\b(please|pls)\b|\b(manussayek|manussayekuta|kenek|kenekta|kenekwa|owner|manager)\b.{0,25}\b(katha|kata|kathakaranna|kathaa|call)\b|මනුස්සයෙක්|කෙනෙක්.{0,20}කතා|මැනේජර්/iu;
const COMPLAINT =
  /\b(complain|complaint|complaining|scam|cheated|fraud|broken|damaged|defective|wrong item|never arrived|not received|didn'?t receive|refund)\b|\b(paminilla|weradi|wanchawa|kedila|kadila)\b|පැමිණිලි|වංචා|කැඩිලා|වැරදි/iu;
const ANGRY =
  /\b(worst|terrible|horrible|useless|ridiculous|disgusting|angry|furious|pathetic|stupid|idiot|wtf|nonsense|unacceptable)\b|\b(boru|moda|pissu|kehelmal|harak)\b|බොරු|මෝඩ|පිස්සු|තරහ/iu;

export type HandoverTrigger = "customer_request" | "complaint" | "angry";

/** A handover the settings require, found in the customer's words before any model call. */
/** What happens to an open photo offer when the customer's next message arrives. */
export type OfferResolution = "accepted" | "declined" | "ignored" | "expired";

/**
 * Image consent, decided by code (never by the model): a clear yes (or a plain
 * request for the photo) accepts, a clear no declines, anything else leaves
 * the offer ignored. An expired offer, or photos switched off meanwhile, sends
 * nothing.
 */
export function resolvePhotoOffer(
  textIn: string,
  c: BehaviorConfig,
  offer: { live: boolean },
): OfferResolution {
  if (!offer.live || c.images.mode === "never") return "expired";
  const answer = consentAnswer(textIn) ?? (isPhotoRequest(textIn) ? "yes" : null);
  return answer === "yes" ? "accepted" : answer === "no" ? "declined" : "ignored";
}

export function handoverTrigger(textIn: string, c: BehaviorConfig): HandoverTrigger | null {
  if (c.handover.onHumanRequest && HUMAN_REQUEST.test(textIn)) return "customer_request";
  if (c.handover.onComplaint && COMPLAINT.test(textIn)) return "complaint";
  if (c.handover.onAngry && ANGRY.test(textIn)) return "angry";
  return null;
}

const EMOJI = /\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*/gu;

/** Enforce the emoji setting on a reply (a model that overuses them is cut back). */
export function applyEmojiPolicy(
  textIn: string,
  mode: BehaviorConfig["communication"]["emoji"],
): string {
  const max = mode === "none" ? 0 : mode === "minimal" ? 1 : 3;
  let seen = 0;
  const out = textIn.replace(EMOJI, (m) => (++seen <= max ? m : ""));
  return seen > max
    ? out
        .replace(/[ \t]{2,}/g, " ")
        .replace(/ +\n/g, "\n")
        .trim()
    : textIn;
}

const ACTION_CLAIM =
  /\b(your|the)\s+order\s+(has been|is|was)\s+(placed|confirmed|created|booked|cancelled|canceled|shipped|dispatched)\b|\border\s+(number|no\.?|#)\s*[:#]?\s*[A-Z0-9-]{3,}|\b(booking|appointment|reservation)\s+(is|has been|was)\s+(confirmed|booked|made|scheduled)\b|\b(payment|refund)\s+(has been|is|was)\s+(received|confirmed|processed|sent|issued)\b|\b(i|we)('ve| have)\s+(placed|booked|confirmed|cancelled|refunded)\b|ඇණවුම\s*(තහවුරු|ලැබුණා|යැව්වා)|order\s+eka\s+(confirm|place)\s*(kala|kara|una|wuna)/iu;

/**
 * A reply that says an order, booking, payment or refund happened. Only the
 * system's own messages may say so; a model reply that does is not sent.
 */
export function claimsUnconfirmedAction(textIn: string): boolean {
  return ACTION_CLAIM.test(textIn);
}

const OFFER: Record<Language, (names: string) => string> = {
  en: (n) => `Would you like to see a photo of ${n}? Just reply yes or no.`,
  si: (n) => `${n} ෆොටෝ එක බලන්න කැමතිද? ඔව් හෝ නැහැ කියලා reply කරන්න.`,
  singlish: (n) => `${n} photo eka balanna kamathida? Ow hari epa hari kiyanna.`,
};

/** The system's photo question (asked once per product per chat). */
export function photoOffer(language: Language, names: string[]): string {
  const list = names.map((n) => `*${n}*`);
  const joined =
    list.length <= 1
      ? (list[0] ?? "")
      : `${list.slice(0, -1).join(", ")} ${language === "en" ? "and" : "/"} ${list.at(-1)}`;
  return OFFER[language](joined);
}
