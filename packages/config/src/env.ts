import { z } from "zod";

export const appEnvSchema = z.enum(["development", "staging", "production", "test"]);
export type AppEnv = z.infer<typeof appEnvSchema>;

/** Variables that are safe to expose to the browser (NEXT_PUBLIC_*). */
export const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
});
export type PublicEnv = z.infer<typeof publicEnvSchema>;

/** Server-only variables used by Phase 1. Later phases extend this schema. */
export const serverEnvSchema = z.object({
  APP_ENV: appEnvSchema.default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  SUPPORT_EMAIL: z.email().optional().or(z.literal("")),
  BILLING_EMAIL: z.email().optional().or(z.literal("")),
});
export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    // Never include values in the message — only variable names and problems.
    super(`Invalid environment configuration:\n - ${issues.join("\n - ")}`);
    this.name = "EnvValidationError";
  }
}

function format(error: z.ZodError): string[] {
  return error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
}

/**
 * Next.js only inlines NEXT_PUBLIC_* variables that are referenced literally,
 * so callers pass the object explicitly.
 */
export function parsePublicEnv(source: Record<string, string | undefined>): PublicEnv {
  const result = publicEnvSchema.safeParse(source);
  if (!result.success) throw new EnvValidationError(format(result.error));
  return result.data;
}

export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) throw new EnvValidationError(format(result.error));
  return result.data;
}

// ---------------------------------------------------------------------------
// Phase 3: Meta / WhatsApp, queue, worker
// ---------------------------------------------------------------------------
const flag = z
  .enum(["true", "false", ""])
  .default("false")
  .transform((v) => v === "true");
const numericId = z.string().regex(/^[0-9]{1,32}$/, "must be a numeric Meta ID");

const metaFields = {
  APP_ENV: appEnvSchema.default("development"),
  /** Local mock Graph API (development/tests only; refused in production). */
  META_USE_MOCK: flag,
  META_APP_ID: numericId.optional(),
  META_APP_SECRET: z.string().min(16, "must be at least 16 characters"),
  META_EMBEDDED_SIGNUP_CONFIG_ID: numericId.optional(),
  META_GRAPH_API_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/, "must look like v27.0")
    .default("v27.0"),
  META_EMBEDDED_SIGNUP_VERSION: z
    .string()
    .regex(/^v\d+$/, "must look like v5")
    .default("v5"),
  REDIS_URL: z.string().regex(/^rediss?:\/\/.+/, "must be a redis:// or rediss:// URL"),
};

type MetaRefinable = {
  APP_ENV: AppEnv;
  META_USE_MOCK: boolean;
  META_APP_ID?: string;
  META_EMBEDDED_SIGNUP_CONFIG_ID?: string;
};

function refineMeta(
  env: MetaRefinable,
  ctx: z.RefinementCtx,
  required: readonly ("META_APP_ID" | "META_EMBEDDED_SIGNUP_CONFIG_ID")[],
) {
  if (env.META_USE_MOCK && (env.APP_ENV === "production" || env.APP_ENV === "staging")) {
    ctx.addIssue({
      code: "custom",
      path: ["META_USE_MOCK"],
      message: "the mock Meta API is only allowed in development and test",
    });
  }
  if (!env.META_USE_MOCK) {
    for (const key of required) {
      if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: "is required" });
    }
  }
}

/** Server-side config for the web app's WhatsApp features. */
export const webMetaEnvSchema = z
  .object({
    ...metaFields,
    /** Webhook subscription handshake (only the web app answers it). */
    META_WEBHOOK_VERIFY_TOKEN: z.string().min(16, "must be at least 16 characters"),
  })
  .superRefine((env, ctx) =>
    refineMeta(env, ctx, ["META_APP_ID", "META_EMBEDDED_SIGNUP_CONFIG_ID"]),
  );
export type WebMetaEnv = z.infer<typeof webMetaEnvSchema>;

/** Worker process config. */
export const workerEnvSchema = z
  .object({
    ...metaFields,
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    /** Postgres URL for a login role that is a member of helixa_worker (RLS-bound). */
    WORKER_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\/.+/, "must be a postgres:// URL"),
    ENCRYPTION_KEK_BASE64: z
      .string()
      .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64"),
    ENCRYPTION_KEK_VERSION: z.coerce.number().int().positive().default(1),
    ENCRYPTION_KEK_PREVIOUS: z.string().optional().default(""),
    /** Public app URL; the local mock delivers simulated status webhooks here. */
    APP_URL: z.url().default("http://localhost:3000"),
    WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(8081),
    /**
     * Health endpoint bind address. 127.0.0.1 by default; in Docker set 0.0.0.0 so
     * the web container can reach it (keep the port off the public network).
     */
    WORKER_HEALTH_HOST: z.string().min(1).default("127.0.0.1"),
    /**
     * Optional: alert notifications are POSTed here as JSON ({ "text": ... },
     * Slack-compatible). Alerts are always shown in /admin either way.
     */
    ALERT_WEBHOOK_URL: z
      .url()
      .optional()
      .or(z.literal("").transform(() => undefined)),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(8),
    /**
     * AI replies in flight per worker. Each waits seconds on the model, so this,
     * not CPU, bounds AI throughput (about AI_CONCURRENCY / model latency per
     * second). Raise it within the provider's rate limits.
     */
    AI_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    // Phase 5: knowledge base
    /** Local mock embeddings (keyword hashing, not an AI model). Development/test only. */
    AI_USE_MOCK: flag,
    OPENAI_API_KEY: z.string().optional(),
    AI_EMBEDDING_MODEL: z.string().min(1).default("text-embedding-3-small"),
    // Phase 6: AI replies (the same AI_USE_MOCK switch selects the LOCAL MOCK assistant).
    AI_CHAT_MODEL: z.string().min(1).default("gpt-5.4-mini"),
    /** Optional reasoning effort sent to the model (support varies by model). */
    AI_REASONING_EFFORT: z
      .string()
      .regex(/^[a-z]{1,16}$/)
      .optional(),
    /**
     * Minimum cosine similarity for a passage to be used. Unset: 0.25 for real
     * embeddings, 0.05 for the mock (keyword hashing scores lower).
     */
    AI_MIN_SIMILARITY: z.coerce.number().min(0).max(1).optional(),
    /** Supabase API URL; the worker downloads/deletes knowledge files with the service role. */
    SUPABASE_URL: z.url(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(20, "must be the service role key"),
    /** ClamAV daemon (clamd). Required outside development/test. */
    CLAMAV_HOST: z.string().optional(),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  })
  .superRefine((env, ctx) => {
    refineMeta(env, ctx, ["META_APP_ID"]);
    const deployed = env.APP_ENV === "production" || env.APP_ENV === "staging";
    if (env.AI_USE_MOCK && deployed) {
      ctx.addIssue({
        code: "custom",
        path: ["AI_USE_MOCK"],
        message: "mock embeddings are only allowed in development and test",
      });
    }
    if (!env.AI_USE_MOCK && !env.OPENAI_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["OPENAI_API_KEY"],
        message: "is required (or set AI_USE_MOCK=true locally)",
      });
    }
    if (deployed && !env.CLAMAV_HOST) {
      ctx.addIssue({
        code: "custom",
        path: ["CLAMAV_HOST"],
        message: "is required outside development",
      });
    }
  });
export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function parseWebMetaEnv(source: Record<string, string | undefined>): WebMetaEnv {
  const result = webMetaEnvSchema.safeParse(source);
  if (!result.success) throw new EnvValidationError(format(result.error));
  return result.data;
}

export function parseWorkerEnv(source: Record<string, string | undefined>): WorkerEnv {
  const result = workerEnvSchema.safeParse(source);
  if (!result.success) throw new EnvValidationError(format(result.error));
  return result.data;
}

// ---------------------------------------------------------------------------
// Optional, experimental WhatsApp Web (Baileys) provider. Off unless enabled.
// Not an official Meta API: see docs/runbooks/baileys-pilot.md.
// ---------------------------------------------------------------------------
const disclosureVersion = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,32}$/, "letters, digits, dot, dash or underscore (max 32)")
  .default("2026-12-3");

/** Web app: whether to show the unofficial option, and which disclosure text version it shows. */
export const baileysWebEnvSchema = z.object({
  WHATSAPP_BAILEYS_ENABLED: flag,
  /** Switch automation on for new Baileys links. Leave false: owners opt in per link. */
  WHATSAPP_BAILEYS_AUTOMATION_DEFAULT: flag,
  WHATSAPP_BAILEYS_DISCLOSURE_VERSION: disclosureVersion,
});
export type BaileysWebEnv = z.infer<typeof baileysWebEnvSchema>;

export function parseBaileysWebEnv(source: Record<string, string | undefined>): BaileysWebEnv {
  const result = baileysWebEnvSchema.safeParse(source);
  if (!result.success) throw new EnvValidationError(format(result.error));
  return result.data;
}

/** Web app: "Continue with Google" (Supabase Auth Google provider). Off until configured. */
export const googleAuthEnvSchema = z.object({
  AUTH_GOOGLE_ENABLED: flag,
});
export type GoogleAuthEnv = z.infer<typeof googleAuthEnvSchema>;

export function parseGoogleAuthEnv(source: Record<string, string | undefined>): GoogleAuthEnv {
  const result = googleAuthEnvSchema.safeParse(source);
  if (!result.success) throw new EnvValidationError(format(result.error));
  return result.data;
}

/** The separate baileys service process. */
export const baileysServiceEnvSchema = z.object({
  APP_ENV: appEnvSchema.default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  WHATSAPP_BAILEYS_ENABLED: flag,
  /** Most links this process will hold open (the database enforces its own pilot cap too). */
  WHATSAPP_BAILEYS_PILOT_LIMIT: z.coerce.number().int().min(0).max(100).default(3),
  WORKER_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\/.+/, "must be a postgres:// URL"),
  REDIS_URL: z.string().regex(/^rediss?:\/\/.+/, "must be a redis:// or rediss:// URL"),
  ENCRYPTION_KEK_BASE64: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64"),
  ENCRYPTION_KEK_VERSION: z.coerce.number().int().positive().default(1),
  ENCRYPTION_KEK_PREVIOUS: z.string().optional().default(""),
  BAILEYS_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(8082),
  BAILEYS_HEALTH_HOST: z.string().min(1).default("127.0.0.1"),
  /** Outbound cap per link. Over it, messages fail with RATE_LIMITED (never delayed to look human). */
  BAILEYS_SEND_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(20),
  BAILEYS_SEND_PER_DAY: z.coerce.number().int().min(1).max(5000).default(300),
  /** Reconnect attempts after a dropped link before it is marked connection_lost. */
  BAILEYS_MAX_RECONNECTS: z.coerce.number().int().min(0).max(10).default(5),
  /** Send failures within 10 minutes that pause automation on that link. */
  BAILEYS_ERROR_SPIKE: z.coerce.number().int().min(2).max(100).default(5),
  /** Dashboard address for links in owner notifications (already in worker.env). Optional. */
  APP_URL: z.url().optional(),
  /** Supabase API address (already in worker.env): product photos are read from its public bucket. */
  SUPABASE_URL: z.url().optional(),
});
export type BaileysServiceEnv = z.infer<typeof baileysServiceEnvSchema>;

export function parseBaileysServiceEnv(
  source: Record<string, string | undefined>,
): BaileysServiceEnv {
  const result = baileysServiceEnvSchema.safeParse(source);
  if (!result.success) throw new EnvValidationError(format(result.error));
  return result.data;
}
