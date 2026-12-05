/**
 * Automation building blocks shared by the worker and the dashboard:
 * opt-out / opt-in keywords, keyword-rule matching, lead answer validation and
 * placeholder rendering for automated texts. Pure functions.
 */
import { z } from "zod";

/** Lowercase, NFC, punctuation → spaces, single spaces. Keeps Sinhala letters and marks. */
export function normalizeText(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Whole-message opt-out / opt-in commands (English, Singlish, Sinhala). Only an
 * exact message counts, so "please don't stop my order" is not an opt-out.
 */
export const OPT_OUT_PHRASES = [
  "stop",
  "stop all",
  "unsubscribe",
  "opt out",
  "optout",
  "nawaththanna",
  "nawattanna",
  "නවත්වන්න",
] as const;
export const OPT_IN_PHRASES = [
  "start",
  "unstop",
  "subscribe",
  "opt in",
  "optin",
  "patan ganna",
  "ආරම්භ කරන්න",
] as const;

const OUT = new Set(OPT_OUT_PHRASES.map(normalizeText));
const IN = new Set(OPT_IN_PHRASES.map(normalizeText));

export function optCommand(text: string | null | undefined): "opt_out" | "opt_in" | null {
  if (!text) return null;
  const n = normalizeText(text);
  if (OUT.has(n)) return "opt_out";
  if (IN.has(n)) return "opt_in";
  return null;
}

/** Does the message contain any keyword or phrase as whole words? */
export function matchesKeywords(text: string, keywords: readonly string[]): boolean {
  const hay = ` ${normalizeText(text)} `;
  return keywords.some((k) => {
    const n = normalizeText(k);
    return n.length > 0 && hay.includes(` ${n} `);
  });
}

/** Messages the business sends automatically, in each language. */
export const OPT_OUT_CONFIRMATION =
  "You won't receive any more messages from us on WhatsApp. Reply START to resume. / ඔබට තවදුරටත් අපෙන් පණිවිඩ නොලැබේ. නැවත ආරම්භ කිරීමට START ලෙස පිළිතුරු දෙන්න.";
export const OPT_IN_CONFIRMATION =
  "You're subscribed again. Reply STOP at any time to stop messages. / ඔබ නැවත ලියාපදිංචි විය. පණිවිඩ නැවැත්වීමට STOP ලෙස පිළිතුරු දෙන්න.";

// ---------------------------------------------------------------------------
// Keyword rules
// ---------------------------------------------------------------------------
export const RULE_ACTIONS = ["reply", "handover", "reply_and_handover", "start_lead"] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
export const RULE_ACTION_LABELS: Record<RuleAction, string> = {
  reply: "Send a reply",
  handover: "Hand over to the team",
  reply_and_handover: "Reply, then hand over",
  start_lead: "Start lead capture",
};

export const keywordRuleSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a name.").max(80),
    keywords: z
      .array(z.string().trim().min(1).max(60))
      .min(1, "Add at least one keyword.")
      .max(20, "At most 20 keywords.")
      .refine(
        (k) => k.every((w) => normalizeText(w).length > 0),
        "Keywords need letters or digits.",
      )
      .refine(
        (k) => k.every((w) => optCommand(w) === null),
        "STOP and START are reserved for opting out and in.",
      ),
    action: z.enum(RULE_ACTIONS),
    reply: z.string().trim().max(1000, "At most 1000 characters."),
    enabled: z.boolean(),
  })
  .superRefine((r, ctx) => {
    if ((r.action === "reply" || r.action === "reply_and_handover") && !r.reply) {
      ctx.addIssue({ code: "custom", path: ["reply"], message: "Enter the reply." });
    }
  });
export type KeywordRule = z.infer<typeof keywordRuleSchema>;

/** First enabled rule (by position) whose keywords appear in the message. */
export function firstMatchingRule<T extends { keywords: readonly string[]; enabled: boolean }>(
  text: string,
  rules: readonly T[],
): T | null {
  return rules.find((r) => r.enabled && matchesKeywords(text, r.keywords)) ?? null;
}

// ---------------------------------------------------------------------------
// Lead capture
// ---------------------------------------------------------------------------
export const LEAD_FIELD_TYPES = ["text", "phone", "email", "number", "choice"] as const;
export type LeadFieldType = (typeof LEAD_FIELD_TYPES)[number];

export const leadFieldSchema = z
  .object({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, "Lowercase letters, digits and _ (start with a letter)."),
    label: z.string().trim().min(1).max(60),
    question: z.string().trim().min(1, "Enter the question to ask.").max(300),
    type: z.enum(LEAD_FIELD_TYPES),
    options: z.array(z.string().trim().min(1).max(60)).max(10),
    required: z.boolean(),
  })
  .superRefine((f, ctx) => {
    if (f.type === "choice" && f.options.length < 2) {
      ctx.addIssue({ code: "custom", path: ["options"], message: "Add at least two options." });
    }
  });
export type LeadField = z.infer<typeof leadFieldSchema>;

export const leadFieldsSchema = z
  .array(leadFieldSchema)
  .max(10, "At most 10 questions.")
  .refine((f) => new Set(f.map((x) => x.key)).size === f.length, "Field keys must be unique.");

export const SKIP_WORDS = new Set(["skip", "no", "na", "-", "epa", "එපා"].map(normalizeText));

export type LeadAnswer = { ok: true; value: string | null } | { ok: false; hint: string };

/** Validate one answer. Optional questions accept "skip". */
export function validateLeadAnswer(field: LeadField, raw: string): LeadAnswer {
  const text = raw.trim().slice(0, 500);
  if (!field.required && SKIP_WORDS.has(normalizeText(text))) return { ok: true, value: null };
  if (!text) return { ok: false, hint: "Please type an answer." };
  switch (field.type) {
    case "text":
      return { ok: true, value: text };
    case "phone": {
      const digits = text.replace(/[\s()+-]/g, "");
      return /^\d{9,15}$/.test(digits)
        ? { ok: true, value: (text.trim().startsWith("+") ? "+" : "") + digits }
        : { ok: false, hint: "Please send a phone number, e.g. 077 123 4567." };
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text)
        ? { ok: true, value: text.toLowerCase() }
        : { ok: false, hint: "Please send an email address, e.g. name@example.com." };
    case "number": {
      const n = Number(text.replace(/,/g, ""));
      return Number.isFinite(n)
        ? { ok: true, value: String(n) }
        : { ok: false, hint: "Please send a number." };
    }
    case "choice": {
      const idx = Number(text);
      if (Number.isInteger(idx) && idx >= 1 && idx <= field.options.length) {
        return { ok: true, value: field.options[idx - 1]! };
      }
      const hit = field.options.find((o) => normalizeText(o) === normalizeText(text));
      return hit
        ? { ok: true, value: hit }
        : { ok: false, hint: "Please reply with one of the numbers above." };
    }
  }
}

/** The question as sent to the customer (choices are numbered). */
export function leadQuestionText(field: LeadField): string {
  const opts =
    field.type === "choice" ? `\n${field.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}` : "";
  const skip = field.required ? "" : "\n(Reply SKIP to skip.)";
  return `${field.question}${opts}${skip}`;
}

export const LEAD_CONSENT_QUESTION =
  "May we follow up with you on WhatsApp about this? Reply YES or NO.";
const YES = new Set(
  ["yes", "y", "ok", "okay", "ow", "ow ow", "hari", "ඔව්", "හරි"].map(normalizeText),
);
const NO = new Set(["no", "n", "na", "nehe", "naha", "epa", "නැහැ", "එපා"].map(normalizeText));

export function yesNo(text: string): "yes" | "no" | null {
  const n = normalizeText(text);
  if (YES.has(n)) return "yes";
  if (NO.has(n)) return "no";
  return null;
}

// ---------------------------------------------------------------------------
// Placeholders in automated texts
// ---------------------------------------------------------------------------
export const TEXT_PLACEHOLDERS = ["business_name", "customer_name", "next_opening"] as const;

/** Replace {{placeholder}} with values; unknown placeholders are removed. */
export function renderText(
  text: string,
  values: Partial<Record<(typeof TEXT_PLACEHOLDERS)[number], string | null>>,
): string {
  return text
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, key: string) => {
      const v = values[key as keyof typeof values];
      return v ? v.replace(/[\r\n]+/g, " ").slice(0, 100) : "";
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([,.!?])/g, "$1")
    .trim();
}
