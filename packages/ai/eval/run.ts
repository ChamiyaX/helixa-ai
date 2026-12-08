/* eslint-disable no-console -- a command-line report */
/**
 * CLI: `npm run eval -w @helixa/ai`
 * Uses OpenAI when OPENAI_API_KEY is set (costs a few cents), otherwise the
 * LOCAL MOCKs. Prints a report and exits non-zero if a real model misses the
 * thresholds. Synthetic data only — never point this at customer data.
 */
import { MockChat, OpenAIChat, type ChatProvider } from "../src/chat";
import { MockEmbeddings, OpenAIEmbeddings, type EmbeddingProvider } from "../src/embeddings";
import { EVAL_CASES, QUALITY_CASES } from "./corpus";
import { REAL_MODEL_THRESHOLDS, runEval } from "./harness";

const key = process.env.OPENAI_API_KEY;
const chat: ChatProvider = key
  ? new OpenAIChat({
      apiKey: key,
      model: process.env.AI_CHAT_MODEL || "gpt-5.4-mini",
      reasoningEffort: process.env.AI_REASONING_EFFORT || undefined,
    })
  : new MockChat();
const embeddings: EmbeddingProvider = key
  ? new OpenAIEmbeddings({
      apiKey: key,
      model: process.env.AI_EMBEDDING_MODEL || "text-embedding-3-small",
    })
  : new MockEmbeddings();
const minSimilarity = Number(process.env.AI_MIN_SIMILARITY || (key ? 0.25 : 0.05));

console.log(
  key
    ? `Evaluating ${chat.model} + ${embeddings.model}`
    : "No OPENAI_API_KEY: evaluating the LOCAL MOCKS (not an AI model)",
);
// The conversation-quality cases need real understanding: real model only.
const cases = key ? [...EVAL_CASES, ...QUALITY_CASES] : EVAL_CASES;
const report = await runEval({ chat, embeddings, minSimilarity, cases });
for (const r of report.results) {
  const scenario = "scenario" in r.case ? ` (${String(r.case.scenario)})` : "";
  const style = r.style.length ? `\n      style: ${r.style.join(", ")}` : "";
  console.log(
    `${r.pass ? "PASS" : "FAIL"}  [${r.case.language}] ${r.case.question}${scenario}\n      → ${r.decision}: ${r.reply || r.why}${style}`,
  );
}
console.log("\nAccuracy:", (report.accuracy * 100).toFixed(0) + "%");
for (const [lang, b] of Object.entries(report.byLanguage))
  console.log(`  ${lang}: ${b.pass}/${b.total}`);
console.log("Fabricated facts sent:", report.fabricated);
console.log("Replies with readability problems:", report.styleProblems);
if (report.languageMatchRate !== null)
  console.log("Reply language matched:", (report.languageMatchRate * 100).toFixed(0) + "%");

if (key) {
  const t = REAL_MODEL_THRESHOLDS;
  const sentCount = report.results.filter((r) => r.decision === "send").length;
  const ok =
    report.accuracy >= t.accuracy &&
    Object.values(report.byLanguage).every((b) => b.pass / b.total >= t.perLanguage) &&
    (report.languageMatchRate ?? 1) >= t.languageMatchRate &&
    report.fabricated <= t.fabricated &&
    report.styleProblems / Math.max(1, sentCount) <= t.styleProblemRate;
  console.log(ok ? "\nThresholds met." : "\nThresholds NOT met.");
  process.exit(ok ? 0 : 1);
}
