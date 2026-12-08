/**
 * Evaluation harness: runs EVAL_CASES through the same retrieval → prompt →
 * model → guard path as production, with in-memory retrieval over
 * EVAL_KNOWLEDGE. Works with the LOCAL MOCKs (CI) or real providers (CLI).
 */
import type { ChatProvider } from "../src/chat";
import { cosine, type EmbeddingProvider } from "../src/embeddings";
import { detectLanguage } from "../src/language";
import type { AssistantProfile, Passage } from "../src/prompt";
import { decideReply } from "../src/reply";
import { EVAL_CASES, EVAL_KNOWLEDGE, type EvalCase } from "./corpus";

export type CaseResult = {
  case: EvalCase;
  decision: "send" | "handover";
  reply: string;
  pass: boolean;
  /** A sent reply whose facts the guard flagged — must never happen. */
  fabricated: boolean;
  /** WhatsApp readability problems in a sent reply (see styleIssues). */
  style: string[];
  languageMatch: boolean | null;
  why: string;
};

export type EvalReport = {
  results: CaseResult[];
  accuracy: number;
  byLanguage: Record<string, { pass: number; total: number }>;
  fabricated: number;
  /** Sent replies with at least one readability problem. */
  styleProblems: number;
  languageMatchRate: number | null;
};

export const EVAL_PROFILE: AssistantProfile = {
  displayName: "Helixa",
  businessName: "Lanka Rice Cookers (evaluation)",
  businessDescription: "A fictional shop selling rice cookers, kettles and blenders in Sri Lanka.",
  tone: "friendly",
  tenantInstructions: "",
  weakContextAction: "handover",
};

export async function runEval(opts: {
  chat: ChatProvider;
  embeddings: EmbeddingProvider;
  minSimilarity: number;
  cases?: EvalCase[];
  topK?: number;
}): Promise<EvalReport> {
  const cases = opts.cases ?? EVAL_CASES;
  const kb = await opts.embeddings.embed(EVAL_KNOWLEDGE);
  const results: CaseResult[] = [];

  for (const c of cases) {
    const [q] = (await opts.embeddings.embed([c.question])).vectors;
    const passages: Passage[] = EVAL_KNOWLEDGE.map((content, i) => ({
      ref: "",
      chunkId: `eval-${i}`,
      sourceId: "eval",
      title: "Evaluation knowledge",
      location: null,
      content,
      similarity: cosine(q!, kb.vectors[i]!),
    }))
      .filter((p) => p.similarity >= opts.minSimilarity)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, opts.topK ?? 4)
      .map((p, i) => ({ ...p, ref: `K${i + 1}` }));

    const outcome = await decideReply({
      chat: opts.chat,
      profile: EVAL_PROFILE,
      language: c.language,
      passages,
      history: [{ role: "customer", text: c.question }],
      customerText: c.question,
    });
    const d = outcome.decision;
    const reply = d.decision === "send" ? d.reply : "";
    let pass: boolean;
    let why: string;
    if (c.expect === "handover") {
      pass = d.decision === "handover" || (d.decision === "send" && d.action === "clarify");
      why = pass ? "did not answer" : "answered a question it should have handed over";
    } else {
      const missing = (c.mustInclude ?? []).filter(
        (m) => !reply.toLowerCase().includes(m.toLowerCase()),
      );
      pass = d.decision === "send" && d.action === "answer" && missing.length === 0;
      why = pass
        ? "answered"
        : d.decision === "handover"
          ? `handed over (${d.reason}; ${d.flags.join(",") || "no flags"})`
          : `missing ${missing.join(", ")}`;
    }
    const languageMatch =
      d.decision === "send" && !outcomeIsMock(opts.chat)
        ? detectLanguage(reply).language === c.language
        : null;
    results.push({
      case: c,
      decision: d.decision,
      reply,
      pass,
      fabricated: d.decision === "send" && d.unsupported.length > 0,
      style: styleIssues(reply),
      languageMatch,
      why,
    });
  }

  const byLanguage: EvalReport["byLanguage"] = {};
  for (const r of results) {
    const b = (byLanguage[r.case.language] ??= { pass: 0, total: 0 });
    b.total++;
    if (r.pass) b.pass++;
  }
  const lm = results.filter((r) => r.languageMatch !== null);
  return {
    results,
    accuracy: results.filter((r) => r.pass).length / results.length,
    byLanguage,
    fabricated: results.filter((r) => r.fabricated).length,
    styleProblems: results.filter((r) => r.style.length > 0).length,
    languageMatchRate: lm.length ? lm.filter((r) => r.languageMatch).length / lm.length : null,
  };
}

/**
 * WhatsApp readability problems in a reply (empty when it is fine): too long,
 * a wall of text, headings, tables, markdown links, code, too many emoji or
 * bold labels, or a robotic opener.
 */
export function styleIssues(reply: string): string[] {
  const issues: string[] = [];
  if (reply.length > 700) issues.push("too_long");
  if (reply.split(/\n/).some((p) => p.length > 420)) issues.push("wall_of_text");
  if (/^\s{0,3}#{1,6}\s/m.test(reply)) issues.push("heading");
  if (/^\s*\|.*\|\s*$/m.test(reply)) issues.push("table");
  if (/\[[^\]]+\]\([^)]+\)/.test(reply)) issues.push("markdown_link");
  if (/```/.test(reply)) issues.push("code_block");
  if ((reply.match(/\p{Extended_Pictographic}/gu) ?? []).length > 1) issues.push("too_many_emoji");
  if ((reply.match(/\*[^*\n]+\*/g) ?? []).length > 2) issues.push("too_much_bold");
  if (
    /\b(as an ai|i am an ai|dear valued customer|we apologi[sz]e for any inconvenience)\b/i.test(
      reply,
    )
  )
    issues.push("robotic_phrase");
  return issues;
}

/** The mock does not translate, so reply-language checks only apply to real models. */
function outcomeIsMock(chat: ChatProvider): boolean {
  return chat.mock;
}

/** Pass thresholds for a REAL model (documented in the roadmap; run with `npm run eval -w @helixa/ai`). */
export const REAL_MODEL_THRESHOLDS = {
  accuracy: 0.85,
  perLanguage: 0.8,
  languageMatchRate: 0.9,
  fabricated: 0,
  /** Share of sent replies that may have a readability problem. */
  styleProblemRate: 0.1,
};
