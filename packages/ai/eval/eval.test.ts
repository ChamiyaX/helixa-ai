/**
 * Evaluation with the LOCAL MOCKs (runs in CI). The mock neither translates
 * nor understands Sinhala script, so Sinhala answers are only measured with a
 * real model (`npm run eval -w @helixa/ai`, needs OPENAI_API_KEY).
 */
import { describe, expect, it } from "vitest";
import { MockChat } from "../src/chat";
import { MockEmbeddings } from "../src/embeddings";
import { QUALITY_CASES } from "./corpus";
import { runEval, styleIssues } from "./harness";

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

describe("conversation-quality cases with the local mocks", async () => {
  // The mock cannot understand typos, moods or mixed languages, so only the
  // hard rules are checked here; quality is scored with a real model.
  const report = await runEval({
    chat: new MockChat(),
    embeddings: new MockEmbeddings(),
    minSimilarity: 0.05,
    cases: QUALITY_CASES,
  });

  it("covers the required kinds of conversation", () => {
    const text = QUALITY_CASES.map((c) => c.scenario).join(" | ");
    for (const kind of ["mixed", "spelling", "several questions", "unclear", "angry", "unknown"]) {
      expect(text).toContain(kind);
    }
    expect(new Set(QUALITY_CASES.map((c) => c.language))).toEqual(
      new Set(["en", "si", "singlish"]),
    );
  });

  it("never sends an unsupported fact, whatever the customer writes", () => {
    expect(report.fabricated).toBe(0);
  });

  it("keeps whatever it does send readable on WhatsApp", () => {
    expect(report.results.filter((r) => r.style.length > 0).map((r) => r.reply)).toEqual([]);
  });
});

describe("WhatsApp readability check", () => {
  it("accepts a short, plain, friendly reply with a small list", () => {
    expect(
      styleIssues(
        "Yes, we deliver to Kandy 🙂\n\n- *Delivery:* Rs. 350\n- *Time:* 2 working days\n\nWant me to check another town?",
      ),
    ).toEqual([]);
  });

  it("flags what renders badly or sounds robotic", () => {
    expect(styleIssues("## Prices\n| Item | Price |\n| Kettle | 4,500 |")).toEqual(
      expect.arrayContaining(["heading", "table"]),
    );
    expect(styleIssues("See [our site](https://example.com)")).toContain("markdown_link");
    expect(styleIssues("Great 🎉🎉🎉")).toContain("too_many_emoji");
    expect(styleIssues("x".repeat(800))).toEqual(
      expect.arrayContaining(["too_long", "wall_of_text"]),
    );
    expect(styleIssues("As an AI, I cannot do that.")).toContain("robotic_phrase");
    expect(styleIssues("*a* *b* *c*")).toContain("too_much_bold");
  });
});
