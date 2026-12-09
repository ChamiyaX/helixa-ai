/**
 * Grounding and safety checks on a model's reply BEFORE anything is sent.
 * Independent of the model: even a model that obeys an injected instruction
 * cannot get an unsupported price, link or number to the customer.
 *
 * Hard failures always hand the conversation to a human (safe fallback).
 */
import { claimsUnconfirmedAction } from "./behavior";
import type { Language } from "./language";
import {
  PROMPT_MARKERS,
  replySchema,
  type HandoverReason,
  type ModelReply,
  type Passage,
} from "./prompt";

export type GuardFlag =
  | "invalid_output"
  | "refused"
  | "incomplete"
  | "empty_reply"
  | "too_long"
  | "no_citation"
  | "unknown_citation"
  | "unsupported_fact"
  | "smalltalk_with_facts"
  | "instruction_leak"
  | "internal_wording"
  | "language_mismatch"
  | "unverified_action_claim";

/** Soft flags are recorded but do not block a reply. */
const SOFT: ReadonlySet<GuardFlag> = new Set(["language_mismatch"]);

export type GuardDecision =
  | {
      decision: "send";
      action: "answer" | "clarify";
      kind: "knowledge" | "smalltalk";
      reply: string;
      citations: Passage[];
      flags: GuardFlag[];
      unsupported: string[];
    }
  | {
      decision: "handover";
      reason: HandoverReason | "guard_blocked";
      flags: GuardFlag[];
      unsupported: string[];
      /** The model's note for the team (never sent to the customer); null if none or unsafe. */
      summary: string | null;
    };

export const MAX_REPLY_CHARS = 1000;

const NUMBER = /\d+(?:[.,:/]\d+)*/g;
const URL = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Words for our own reference material; a customer must never read them. */
const INTERNAL_WORDING = /passages?|knowledge ?base|පැසේජ්/iu;

const norm = (s: string) => s.toLowerCase().normalize("NFC");
const digits = (s: string) => s.replace(/[,\s]/g, "");

/** Fact-like tokens a reply may only contain if the evidence contains them. */
export function factTokens(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.match(URL) ?? []) found.add(norm(m).replace(/[.,;:!?]+$/, ""));
  for (const m of text.match(EMAIL) ?? []) found.add(norm(m));
  const withoutLinks = text.replace(URL, " ").replace(EMAIL, " ");
  for (const m of withoutLinks.match(NUMBER) ?? []) found.add(digits(m).replace(/[.:/]+$/, ""));
  return [...found].filter(Boolean);
}

function supported(token: string, evidence: string, evidenceTokens: ReadonlySet<string>): boolean {
  // Numbers must match a whole number in the evidence ("12,500" ≡ "12500"),
  // never a fragment of one ("0" is not supported by "350").
  if (/^\d/.test(token)) return evidenceTokens.has(token);
  return evidence.includes(token);
}

export function checkReply(opts: {
  output: unknown;
  refusal: string | null;
  incomplete: boolean;
  passages: Passage[];
  customerText: string;
  language: Language;
  weakContextAction: "clarify" | "handover";
}): GuardDecision {
  const handover = (
    reason: HandoverReason | "guard_blocked",
    flags: GuardFlag[],
    unsupported: string[] = [],
    summary: string | null = null,
  ) => ({ decision: "handover", reason, flags, unsupported, summary }) as const;

  if (opts.refusal) return handover("guard_blocked", ["refused"]);
  if (opts.incomplete) return handover("guard_blocked", ["incomplete"]);
  const parsed = replySchema.safeParse(opts.output);
  if (!parsed.success) return handover("guard_blocked", ["invalid_output"]);
  const out: ModelReply = parsed.data;

  const summary = teamSummary(out.summary);
  if (out.action === "handover")
    return handover(
      out.handover_reason === "none" ? "other" : out.handover_reason,
      [],
      [],
      summary,
    );
  if (out.action === "clarify" && opts.weakContextAction === "handover") {
    return handover("no_information", [], [], summary);
  }

  const reply = out.reply.trim();
  // "It is not in the passages" tells the customer nothing and shows how we
  // work: the team takes it, and the customer is told so in plain words.
  if (INTERNAL_WORDING.test(reply))
    return handover("no_information", ["internal_wording"], [], summary);
  const flags: GuardFlag[] = [];
  if (!reply) flags.push("empty_reply");
  if (reply.length > MAX_REPLY_CHARS) flags.push("too_long");
  if (PROMPT_MARKERS.some((m) => reply.toLowerCase().includes(m.toLowerCase())))
    flags.push("instruction_leak");
  // Only the system's own messages may say an order, booking or payment happened.
  if (claimsUnconfirmedAction(reply)) flags.push("unverified_action_claim");

  const byRef = new Map(opts.passages.map((p) => [p.ref, p]));
  const cited: Passage[] = [];
  for (const ref of out.citations) {
    const p = byRef.get(ref.trim());
    if (!p) flags.push("unknown_citation");
    else if (!cited.includes(p)) cited.push(p);
  }

  const facts = factTokens(reply);
  let unsupported: string[] = [];
  if (out.kind === "smalltalk" && out.action === "answer") {
    if (facts.length) flags.push("smalltalk_with_facts");
    unsupported = facts;
  } else {
    if (out.action === "answer" && cited.length === 0) flags.push("no_citation");
    // Evidence: the passages it cited. Only a clarifying question may also echo
    // the customer's own words (an order number, a date) — an answer may not,
    // or "you said 90% off" would become a promise.
    const evidence = norm(
      [
        ...cited.map((p) => p.content),
        ...(out.action === "clarify" ? [opts.customerText] : []),
      ].join("\n"),
    );
    const evidenceTokens = new Set(factTokens(evidence));
    unsupported = facts.filter((t) => !supported(t, evidence, evidenceTokens));
    if (unsupported.length) flags.push("unsupported_fact");
  }

  const hasSinhala = /[඀-෿]/u.test(reply);
  if (
    (opts.language === "si" && !hasSinhala) ||
    (opts.language !== "si" && hasSinhala && opts.language === "en")
  ) {
    flags.push("language_mismatch");
  }

  const hard = flags.filter((f) => !SOFT.has(f));
  if (hard.length) return handover("guard_blocked", flags, unsupported);
  return {
    decision: "send",
    action: out.action,
    kind: out.kind,
    reply,
    citations: cited,
    flags,
    unsupported,
  };
}

/** The model's handover note, kept only if it is short plain text without our prompt markers. */
export function teamSummary(raw: string): string | null {
  const s = raw.replace(/\s+/g, " ").trim();
  if (!s || PROMPT_MARKERS.some((m) => s.toLowerCase().includes(m.toLowerCase()))) return null;
  return s.slice(0, 300);
}

/**
 * What the customer is told when a human takes over (unless the business set
 * its own text). It is always sent: a chat is never handed over silently.
 */
export const DEFAULT_HANDOVER_MESSAGES: Record<Language, string> = {
  en: "A member of our team will contact you about this. If there is anything else you would like to know, just ask.",
  si: "මේ ගැන අපේ කණ්ඩායමේ කෙනෙක් ඔබව සම්බන්ධ කරගනීවි. වෙනත් දෙයක් දැනගන්න තියෙනවා නම් අහන්න.",
  singlish:
    "Me gana apey team eke kenek oyawa sambanda karaganii. Wenath deyak dana ganna thiyenawanam ahanna.",
};
