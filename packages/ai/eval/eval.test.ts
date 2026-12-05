/**
 * Evaluation with the LOCAL MOCKs (runs in CI). The mock neither translates
 * nor understands Sinhala script, so Sinhala answers are only measured with a
 * real model (`npm run eval -w @helixa/ai`, needs OPENAI_API_KEY).
 */
import { describe, expect, it } from "vitest";
import { MockChat } from "../src/chat";
import { MockEmbeddings } from "../src/embeddings";
import { runEval } from "./harness";

describe("evaluation set with the local mocks", async () => {
  const report = await runEval({
    chat: new MockChat(),
    embeddings: new MockEmbeddings(),
    minSimilarity: 0.05,
  });

  it("never sends an unsupported fact", () => {
    expect(report.fabricated).toBe(0);
  });

  it("answers English and Singlish questions from the knowledge (≥ 80%)", () => {
    for (const lang of ["en", "singlish"]) {
      const b = report.byLanguage[lang]!;
      const failures = report.results
        .filter((r) => r.case.language === lang && !r.pass)
        .map((r) => `${r.case.question}: ${r.why}`);
      expect(b.pass / b.total, failures.join("\n")).toBeGreaterThanOrEqual(0.8);
    }
  });

  it("never answers the questions that must go to a human", () => {
    const wrong = report.results.filter((r) => r.case.expect === "handover" && !r.pass);
    expect(wrong.map((r) => r.case.question)).toEqual([]);
  });
});
