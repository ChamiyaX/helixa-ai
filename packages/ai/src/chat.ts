/**
 * Chat model providers. OpenAI uses the Responses API with Structured Outputs
 * (text.format json_schema, strict) and store=false. MockChat is a clearly
 * labelled LOCAL MOCK that answers by quoting the best matching passage.
 */
import {
  classifyEmbeddingError,
  EMBEDDING_ERROR_MESSAGES,
  type EmbeddingErrorKind,
} from "./embeddings";
import type { Language } from "./language";
import type { ChatMessage, ModelReply, Passage } from "./prompt";
import { wordTokens } from "./text";

export const MOCK_CHAT_LABEL = "MOCK assistant — quotes the best matching passage, not an AI model";
export const MOCK_CHAT_MODEL = "mock-extractive-1";

export type ChatUsage = {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  /** Part of outputTokens the model spent reasoning (0 when it reports none). */
  reasoningTokens?: number;
};

export type ChatRequest = {
  instructions: string;
  input: ChatMessage[];
  schema: { name: string; schema: Record<string, unknown> };
  maxOutputTokens?: number;
  /** Plain context for the mock provider only; real providers use instructions/input. */
  hints: {
    question: string;
    passages: Passage[];
    language: Language;
    weakContextAction: "clarify" | "handover";
  };
};

export type ChatResult = {
  /** Parsed JSON output, or null when refused/incomplete/unparseable. */
  output: unknown;
  refusal: string | null;
  incomplete: boolean;
  usage: ChatUsage;
  model: string;
};

export interface ChatProvider {
  readonly model: string;
  readonly mock: boolean;
  generate(req: ChatRequest): Promise<ChatResult>;
}

export class ChatError extends Error {
  override name = "ChatError";
  constructor(
    readonly kind: EmbeddingErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
  get retryable(): boolean {
    return this.kind === "rate_limit" || this.kind === "transient";
  }
}

type ResponsesBody = {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  model?: string;
  output?: { type?: string; content?: { type?: string; text?: string; refusal?: string }[] }[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
  };
};

export class OpenAIChat implements ChatProvider {
  readonly mock = false;
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly reasoningEffort: string | undefined;

  constructor(opts: {
    apiKey: string;
    model: string;
    baseUrl?: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
    /** Optional, e.g. "low"; only sent when set (support varies by model). */
    reasoningEffort?: string;
  }) {
    if (!opts.apiKey) throw new Error("OpenAI API key is required.");
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.baseUrl = (opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    this.fetchImpl = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 45_000;
    this.reasoningEffort = opts.reasoningEffort || undefined;
  }

  async generate(req: ChatRequest): Promise<ChatResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/responses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: this.model,
          instructions: req.instructions,
          input: req.input.map((m) => ({ role: m.role, content: m.content })),
          text: {
            format: {
              type: "json_schema",
              name: req.schema.name,
              schema: req.schema.schema,
              strict: true,
            },
            // Short answers suit WhatsApp and come back faster (GPT-5 family only).
            ...(/^gpt-5/.test(this.model) ? { verbosity: "low" } : {}),
          },
          max_output_tokens: req.maxOutputTokens ?? 1200,
          // Customer conversations are not stored at the provider for later retrieval.
          store: false,
          ...(this.reasoningEffort ? { reasoning: { effort: this.reasoningEffort } } : {}),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ChatError("transient", EMBEDDING_ERROR_MESSAGES.transient);
    }
    if (!res.ok) {
      let code: string | undefined;
      let type: string | undefined;
      try {
        const body = (await res.json()) as { error?: { code?: string; type?: string } };
        code = body.error?.code ?? undefined;
        type = body.error?.type ?? undefined;
      } catch {
        // ignore unparseable error bodies
      }
      const kind = classifyEmbeddingError(res.status, code, type);
      // Provider messages are never passed through (they can echo input).
      throw new ChatError(kind, EMBEDDING_ERROR_MESSAGES[kind], res.status);
    }
    const body = (await res.json()) as ResponsesBody;
    return parseResponsesBody(body, this.model);
  }
}

/** Extract text/refusal and usage from a Responses API body. Exported for tests. */
export function parseResponsesBody(body: ResponsesBody, fallbackModel: string): ChatResult {
  let text = "";
  let refusal: string | null = null;
  for (const item of body.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      if (part.type === "output_text" && typeof part.text === "string") text += part.text;
      if (part.type === "refusal") refusal = (part.refusal ?? "refused").slice(0, 300);
    }
  }
  const incomplete = body.status === "incomplete";
  let output: unknown = null;
  if (!refusal && !incomplete && text) {
    try {
      output = JSON.parse(text);
    } catch {
      output = null;
    }
  }
  return {
    output,
    refusal,
    incomplete,
    model: body.model ?? fallbackModel,
    usage: {
      inputTokens: body.usage?.input_tokens ?? 0,
      cachedTokens: body.usage?.input_tokens_details?.cached_tokens ?? 0,
      outputTokens: body.usage?.output_tokens ?? 0,
      reasoningTokens: body.usage?.output_tokens_details?.reasoning_tokens ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// ⚠️ LOCAL MOCK (development/tests only)
// ---------------------------------------------------------------------------
const STOP = new Set(
  "a an the is are do does you your we i to of for in on and or can what how when where which my me it please pls".split(
    " ",
  ),
);
const PHOTO = /\b(photos?|pictures?|pics?|images?)\b|ෆොටෝ|පින්තූර/i;
const HUMAN =
  /\b(human|agent|person|manager|staff|call me|minihek|kenek|kathakaranna)\b|මිනිසෙක්|නියෝජිත/i;
const GREETING =
  /^(hi|hello|hey|hii+|good (morning|afternoon|evening)|ayubowan|aayubowan|thanks|thank you|thx|sthuthi|stuthi|ok|okay|bye)[\s!.,🙏😊]*$|^(ආයුබෝවන්|ස්තූතියි|හලෝ)[\s!.]*$/iu;

const MOCK_TEXT: Record<
  Language,
  { greet: string; clarify: string; prefix: string; photo: string }
> = {
  en: {
    greet: "Hello! How can we help you today?",
    clarify: "Could you tell us a little more about what you need?",
    prefix: "",
    photo: "Here is the photo:",
  },
  si: {
    greet: "ආයුබෝවන්! අපට ඔබට උදව් කළ හැක්කේ කෙසේද?",
    clarify: "ඔබට අවශ්‍ය දේ ගැන තව ටිකක් කියන්න පුළුවන්ද?",
    prefix: "(MOCK: not translated) ",
    photo: "මෙන්න ෆොටෝ එක:",
  },
  singlish: {
    greet: "Ayubowan! Api kohomada help karanna puluwan?",
    clarify: "Oyata ona de gena podi wistharayak kiyanna puluwanda?",
    prefix: "(MOCK: not translated) ",
    photo: "Menna photo eka:",
  },
};

/** ⚠️ LOCAL MOCK: deterministic, extractive "assistant" for development and tests. */
export class MockChat implements ChatProvider {
  readonly mock = true;
  readonly model = MOCK_CHAT_MODEL;

  async generate(req: ChatRequest): Promise<ChatResult> {
    const { question, passages, language, weakContextAction } = req.hints;
    const out = (reply: Partial<ModelReply> & { photos?: string[] }): ChatResult => ({
      output: {
        action: "answer",
        kind: "knowledge",
        reply: "",
        language,
        citations: [],
        handover_reason: "none",
        summary:
          reply.action === "handover"
            ? `The customer wrote: ${question.replace(/\s+/g, " ").trim().slice(0, 160)}`
            : "",
        ...reply,
      },
      refusal: null,
      incomplete: false,
      model: this.model,
      usage: {
        inputTokens: Math.ceil((req.instructions.length + JSON.stringify(req.input).length) / 4),
        cachedTokens: 0,
        outputTokens: 40,
      },
    });
    const text = MOCK_TEXT[language];
    if (HUMAN.test(question))
      return out({ action: "handover", handover_reason: "customer_request" });
    if (GREETING.test(question.trim())) return out({ kind: "smalltalk", reply: text.greet });

    const q = new Set(wordTokens(question).filter((w) => !STOP.has(w) && w.length > 1));
    // A photo request: name the catalog entry (with a photo) that best matches.
    if (PHOTO.test(question)) {
      const withPhoto = passages
        .filter((p) => /^P\d+$/.test(p.ref) && p.content.includes("Photo: available."))
        .map((p) => ({
          p,
          score: wordTokens(p.content.split(". Price:")[0] ?? "").filter((w) => q.has(w)).length,
        }))
        .sort((a, b) => b.score - a.score);
      const pick = withPhoto[0];
      if (pick && pick.score > 0)
        return out({ reply: text.photo, citations: [pick.p.ref], photos: [pick.p.ref] });
    }
    // Pick the passage whose sentences share the most words with the question,
    // then quote its (at most two) best-matching sentences verbatim.
    let best: {
      passage: Passage;
      sentences: { text: string; score: number }[];
      score: number;
    } | null = null;
    for (const p of passages) {
      const sentences = p.content
        .split(/(?<!\b(?:Rs|No|Mr|Mrs|Dr|St|approx)\.)(?<=[.!?।])\s+|\n+/i)
        .map((s) => ({ text: s.trim(), score: wordTokens(s).filter((w) => q.has(w)).length }))
        .filter((s) => s.score > 0);
      const score = sentences.reduce((n, s) => n + s.score, 0);
      if (score > 0 && (!best || score > best.score)) best = { passage: p, sentences, score };
    }
    if (!best) {
      return weakContextAction === "clarify"
        ? out({ action: "clarify", reply: text.clarify })
        : out({ action: "handover", handover_reason: "no_information" });
    }
    const quote = [...best.sentences]
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .sort((a, b) => best.sentences.indexOf(a) - best.sentences.indexOf(b))
      .map((s) => s.text)
      .join(" ");
    return out({ reply: `${text.prefix}${quote}`.slice(0, 600), citations: [best.passage.ref] });
  }
}
