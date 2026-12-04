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
