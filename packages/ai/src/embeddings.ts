/**
 * Embedding providers. One fixed dimension for the whole platform because the
 * database column is vector(1536) with an HNSW index.
 *
 * - OpenAIEmbeddings: POST https://api.openai.com/v1/embeddings
 *   (verified 2026-12-04: ≤2048 inputs, ≤8192 tokens per input, ≤300,000 tokens
 *   per request, no empty strings; text-embedding-3-small returns 1536
 *   dimensions; vectors are normalised to length 1).
 * - MockEmbeddings: ⚠️ LOCAL MOCK for development and tests only. Hashed
 *   keyword vectors: deterministic and good enough to exercise retrieval, but
 *   NOT semantic. Refused outside development/test by env validation.
 */
import { createHash } from "node:crypto";
import { estimateTokens, wordTokens } from "./text";

export const EMBEDDING_DIMENSIONS = 1536;
export const MOCK_EMBEDDINGS_LABEL = "MOCK embeddings — keyword hashing, not an AI model";

export type EmbeddingResult = { vectors: number[][]; tokens: number; model: string };

export interface EmbeddingProvider {
  readonly model: string;
  readonly mock: boolean;
  embed(texts: string[]): Promise<EmbeddingResult>;
}

export type EmbeddingErrorKind = "auth" | "quota" | "rate_limit" | "transient" | "invalid";

export class EmbeddingError extends Error {
  constructor(
    readonly kind: EmbeddingErrorKind,
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "EmbeddingError";
  }
  /** Billing/quota/auth problems do not fix themselves by retrying. */
  get retryable(): boolean {
    return this.kind === "rate_limit" || this.kind === "transient";
  }
}

const QUOTA_CODES = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);

export function classifyEmbeddingError(
  status: number,
  code?: string,
  type?: string,
): EmbeddingErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return code && QUOTA_CODES.has(code) ? "quota" : "rate_limit";
  if (type === "insufficient_quota") return "quota";
  if (status >= 500 || status === 408 || status === 409) return "transient";
  return "invalid";
}

/** Split into request-sized batches by count and an estimated-token budget. */
export function batchTexts(texts: string[], maxItems = 256, maxTokens = 200_000): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let tokens = 0;
  for (const t of texts) {
    const n = estimateTokens(t);
    if (current.length && (current.length >= maxItems || tokens + n > maxTokens)) {
      batches.push(current);
      current = [];
      tokens = 0;
    }
    current.push(t);
    tokens += n;
  }
  if (current.length) batches.push(current);
  return batches;
}

export class OpenAIEmbeddings implements EmbeddingProvider {
  readonly mock = false;
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: {
    apiKey: string;
    model?: string;
    baseUrl?: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
  }) {
    if (!opts.apiKey) throw new Error("OpenAI API key is required.");
    this.apiKey = opts.apiKey;
    this.model = opts.model ?? "text-embedding-3-small";
    this.baseUrl = (opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
  }

  async embed(texts: string[]): Promise<EmbeddingResult> {
    if (texts.some((t) => t.trim() === "")) {
      throw new EmbeddingError("invalid", "Empty text cannot be embedded.");
    }
    const vectors: number[][] = [];
    let tokens = 0;
    for (const batch of batchTexts(texts)) {
      const res = await this.request(batch);
      const ordered = [...res.data].sort((a, b) => a.index - b.index);
      if (ordered.length !== batch.length) {
        throw new EmbeddingError("transient", "The embedding response was incomplete.");
      }
      for (const d of ordered) {
        if (!Array.isArray(d.embedding) || d.embedding.length !== EMBEDDING_DIMENSIONS) {
          throw new EmbeddingError("invalid", "Unexpected embedding size.");
        }
        vectors.push(d.embedding);
      }
      tokens += res.usage?.total_tokens ?? res.usage?.prompt_tokens ?? 0;
    }
    return { vectors, tokens, model: this.model };
  }

  private async request(input: string[]) {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/embeddings`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          input,
          dimensions: EMBEDDING_DIMENSIONS,
          encoding_format: "float",
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Embedding is idempotent, so a timeout or network failure is safe to retry.
      throw new EmbeddingError("transient", "Could not reach the embedding service.");
    }
    if (!res.ok) {
      let code: string | undefined;
      let type: string | undefined;
      try {
        const body = (await res.json()) as { error?: { code?: string; type?: string } };
        code = body.error?.code ?? undefined;
        type = body.error?.type ?? undefined;
      } catch {
        // Non-JSON error body.
      }
      const kind = classifyEmbeddingError(res.status, code, type);
      // Provider messages are not passed through: they can echo request details.
      throw new EmbeddingError(kind, EMBEDDING_ERROR_MESSAGES[kind], res.status, code);
    }
    return (await res.json()) as {
      data: { index: number; embedding: number[] }[];
      usage?: { prompt_tokens?: number; total_tokens?: number };
    };
  }
}

export const EMBEDDING_ERROR_MESSAGES: Record<EmbeddingErrorKind, string> = {
  auth: "The AI provider rejected the API key.",
  quota: "The AI provider account has no remaining credit or hit its spend limit.",
  rate_limit: "The AI provider is rate limiting requests; it will be retried.",
  transient: "The AI provider is temporarily unavailable; it will be retried.",
  invalid: "The AI provider could not process this text.",
};

/** ⚠️ LOCAL MOCK: feature hashing of words and word pairs, L2-normalised. */
export class MockEmbeddings implements EmbeddingProvider {
  readonly mock = true;
  readonly model = "mock-hash-1536";

  async embed(texts: string[]): Promise<EmbeddingResult> {
    return {
      vectors: texts.map((t) => mockVector(t)),
      tokens: texts.reduce((n, t) => n + estimateTokens(t), 0),
      model: this.model,
    };
  }
}

export function mockVector(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = wordTokens(text);
  const features = [...words, ...words.slice(1).map((w, i) => `${words[i]} ${w}`)];
  for (const f of features) {
    const h = createHash("sha256").update(f).digest();
    const idx = h.readUInt32BE(0) % EMBEDDING_DIMENSIONS;
    v[idx]! += h[4]! & 1 ? 1 : -1;
  }
  const norm = Math.hypot(...v);
  if (norm === 0) {
    v[0] = 1;
    return v;
  }
  return v.map((x) => x / norm);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot;
}
