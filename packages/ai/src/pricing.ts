/**
 * Cost ESTIMATES for usage records (USD per 1M tokens). Not a bill: providers
 * change prices, so each entry records where and when it was checked.
 * Unknown models estimate to null rather than guessing.
 */
export type ModelPrice = {
  input: number;
  cachedInput?: number;
  output?: number;
  /** Source and date the price was checked. */
  checked: string;
};

export const MODEL_PRICES: Record<string, ModelPrice> = {
  "gpt-5.4-mini": {
    input: 0.75,
    cachedInput: 0.075,
    output: 4.5,
    checked: "OpenAI 'Introducing GPT-5.4 mini and nano' / model page, checked 2026-12-05",
  },
  "gpt-5.4-nano": {
    input: 0.2,
    output: 1.25,
    checked: "OpenAI 'Introducing GPT-5.4 mini and nano', checked 2026-12-05",
  },
  "text-embedding-3-small": {
    input: 0.02,
    checked: "OpenAI embeddings docs, checked 2026-12-04",
  },
};

/** Estimated USD cost; 0 for local mocks; null when the model's price is unknown. */
export function estimateCostUsd(
  model: string,
  usage: { inputTokens: number; cachedTokens?: number; outputTokens?: number },
  mock = false,
): number | null {
  if (mock) return 0;
  const price = MODEL_PRICES[model];
  if (!price) return null;
  const cached = Math.min(usage.cachedTokens ?? 0, usage.inputTokens);
  const fresh = usage.inputTokens - cached;
  const cost =
    (fresh * price.input +
      cached * (price.cachedInput ?? price.input) +
      (usage.outputTokens ?? 0) * (price.output ?? 0)) /
    1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}
