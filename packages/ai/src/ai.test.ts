import { describe, expect, it } from "vitest";
import {
  EMBEDDING_DIMENSIONS,
  EmbeddingError,
  MockEmbeddings,
  OpenAIEmbeddings,
  batchTexts,
  classifyEmbeddingError,
  cosine,
} from "./embeddings";
import { estimateTokens, hasSinhala, normalizeText, wordTokens } from "./text";

describe("text helpers", () => {
  it("detects Sinhala and counts it conservatively", () => {
    expect(hasSinhala("ආයුබෝවන්")).toBe(true);
    expect(hasSinhala("ayubowan")).toBe(false);
    expect(estimateTokens("abcdefgh")).toBe(2);
    expect(estimateTokens("ආයු")).toBe(3);
  });

  it("normalises whitespace and control characters but keeps Sinhala joiners", () => {
    expect(normalizeText("  a\t\tb \r\n\r\n\r\n\r\nc\u0000 ")).toBe("a b\n\nc");
    const conjunct = "ශ්‍රී"; // contains U+200D
    expect(normalizeText(conjunct)).toBe(conjunct.normalize("NFC"));
  });

  it("tokenises Latin and Sinhala words", () => {
    expect(wordTokens("Kandy delivery? ගෙදරට 350!")).toEqual(["kandy", "delivery", "ගෙදරට", "350"]);
  });
});

describe("mock embeddings (LOCAL MOCK)", () => {
  it("are deterministic, unit length and the configured size", async () => {
    const m = new MockEmbeddings();
    const { vectors } = await m.embed(["delivery to Kandy", "delivery to Kandy"]);
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(cosine(vectors[0]!, vectors[1]!)).toBeCloseTo(1, 6);
    expect(Math.hypot(...vectors[0]!)).toBeCloseTo(1, 6);
    expect(m.mock).toBe(true);
  });

  it("rank keyword overlap higher (not semantic)", async () => {
    const { vectors } = await new MockEmbeddings().embed([
      "Do you deliver to Kandy?",
      "We deliver island-wide, including Kandy, for Rs. 350.",
      "Our shop opens at 9am on weekdays.",
    ]);
    expect(cosine(vectors[0]!, vectors[1]!)).toBeGreaterThan(cosine(vectors[0]!, vectors[2]!));
  });
});

describe("OpenAI embeddings adapter (fake fetch; no network)", () => {
  const ok = (n: number, tokens = 5) =>
    new Response(
      JSON.stringify({
        object: "list",
        data: Array.from({ length: n }, (_, i) => ({
          object: "embedding",
          index: n - 1 - i, // out of order on purpose
          embedding: new Array(EMBEDDING_DIMENSIONS).fill(n - 1 - i),
        })),
        model: "text-embedding-3-small",
        usage: { prompt_tokens: tokens, total_tokens: tokens },
      }),
      { status: 200 },
    );

  it("sends the documented request and restores input order", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = new OpenAIEmbeddings({
      apiKey: "sk-test-not-real",
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init! });
        return ok(2, 7);
      },
    });
    const res = await client.embed(["a", "b"]);
    expect(calls[0]!.url).toBe("https://api.openai.com/v1/embeddings");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toEqual({
      model: "text-embedding-3-small",
      input: ["a", "b"],
      dimensions: 1536,
      encoding_format: "float",
    });
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(
      "Bearer sk-test-not-real",
    );
    expect(res.vectors[0]![0]).toBe(0);
    expect(res.vectors[1]![0]).toBe(1);
    expect(res.tokens).toBe(7);
  });

  it("rejects empty input without calling the API", async () => {
    let called = false;
    const client = new OpenAIEmbeddings({
      apiKey: "k",
      fetch: async () => {
        called = true;
        return ok(1);
      },
    });
    await expect(client.embed(["ok", "  "])).rejects.toBeInstanceOf(EmbeddingError);
    expect(called).toBe(false);
  });

  it("classifies errors and never passes provider messages through", async () => {
    const failing = (status: number, error: object) =>
      new OpenAIEmbeddings({
        apiKey: "k",
        fetch: async () =>
          new Response(JSON.stringify({ error: { message: "secret detail", ...error } }), {
            status,
          }),
      });
    const e1 = await failing(429, { code: "credit_balance_exhausted" })
      .embed(["x"])
      .catch((e) => e);
    expect(e1).toMatchObject({ kind: "quota", retryable: false });
    expect(e1.message).not.toContain("secret detail");
    const e2 = await failing(429, { type: "rate_limit_error", code: "slow_down" })
      .embed(["x"])
      .catch((e) => e);
    expect(e2).toMatchObject({ kind: "rate_limit", retryable: true });
    const e3 = await failing(401, {})
      .embed(["x"])
      .catch((e) => e);
    expect(e3).toMatchObject({ kind: "auth", retryable: false });
    expect(classifyEmbeddingError(503)).toBe("transient");
    expect(classifyEmbeddingError(400)).toBe("invalid");
  });

  it("treats network failures as retryable", async () => {
    const client = new OpenAIEmbeddings({
      apiKey: "k",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(client.embed(["x"])).rejects.toMatchObject({ kind: "transient", retryable: true });
  });

  it("batches by count and token budget", () => {
    expect(batchTexts(["a", "b", "c"], 2).map((b) => b.length)).toEqual([2, 1]);
    const big = "x".repeat(400); // ~100 tokens
    expect(batchTexts([big, big, big], 100, 150).map((b) => b.length)).toEqual([1, 1, 1]);
  });
});
