/**
 * One reply decision: prompt → model → grounding guard. No I/O besides the
 * provider call, so the worker, the test console and the evaluation harness
 * all run exactly the same logic.
 */
import type { ChatProvider, ChatUsage } from "./chat";
import { checkReply, type GuardDecision, type GuardFlag } from "./guard";
import type { Language } from "./language";
import {
  buildPrompt,
  REPLY_SCHEMA,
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

export type ReplyOutcome = {
  decision: GuardDecision;
  usage: ChatUsage;
  model: string;
  latencyMs: number;
  /** Extra flags about the input (not the output). */
  inputFlags: ("injection_suspected" | "poisoned_passage_dropped")[];
  /** Passages actually given to the model (instruction-like ones are dropped). */
  passages: Passage[];
  /** The model's own language label (recorded for evaluation only). */
  modelLanguage: string | null;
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
}): Promise<ReplyOutcome> {
  // Knowledge that reads like instructions to an AI (e.g. a poisoned web page)
  // is dropped: genuine business facts never need to address the assistant.
  const passages = opts.passages.filter((p) => !looksLikeInjection(p.content));
  const inputFlags: ReplyOutcome["inputFlags"] = [];
  if (passages.length < opts.passages.length) inputFlags.push("poisoned_passage_dropped");
  if (looksLikeInjection(opts.customerText)) inputFlags.push("injection_suspected");
  const { instructions, input } = buildPrompt({
    profile: opts.profile,
    language: opts.language,
    passages,
    history: opts.history,
    // A name that reads like an instruction is not passed on at all.
    customerName:
      opts.customerName && !looksLikeInjection(opts.customerName) ? opts.customerName : null,
  });
  const started = Date.now();
  const result = await opts.chat.generate({
    instructions,
    input,
    schema: REPLY_SCHEMA as unknown as { name: string; schema: Record<string, unknown> },
    maxOutputTokens: 1200,
    hints: {
      question: opts.customerText,
      passages,
      language: opts.language,
      weakContextAction: opts.profile.weakContextAction,
    },
  });
  const decision = checkReply({
    output: result.output,
    refusal: result.refusal,
    incomplete: result.incomplete,
    passages,
    customerText: opts.customerText,
    language: opts.language,
    weakContextAction: opts.profile.weakContextAction,
  });
  const out = result.output as { language?: unknown } | null;
  return {
    decision,
    usage: result.usage,
    model: result.model,
    latencyMs: Date.now() - started,
    inputFlags,
    passages,
    modelLanguage: typeof out?.language === "string" ? out.language : null,
  };
}

export type { GuardFlag };
