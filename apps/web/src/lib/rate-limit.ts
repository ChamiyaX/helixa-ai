import "server-only";
import { headers } from "next/headers";
import {
  clientIpFrom,
  createRateLimiter,
  type RateLimiter,
  type RateRule,
} from "@helixa/jobs/rate-limit";
import { metaEnv } from "./meta-env";

export { RATE_RULES, clientIpFrom } from "@helixa/jobs/rate-limit";

const globalForLimits = globalThis as unknown as { helixaLimiter?: RateLimiter };

function limiter(): RateLimiter {
  globalForLimits.helixaLimiter ??= createRateLimiter(metaEnv().REDIS_URL);
  return globalForLimits.helixaLimiter;
}

export async function clientIp(): Promise<string> {
  return clientIpFrom(await headers());
}

type Check = { rule: RateRule; id: string };

/**
 * Without a proxy (local dev) every client is "unknown"; a shared bucket would
 * let anyone lock everybody out, so per-IP checks are skipped then. Per-email,
 * per-user and per-workspace limits still apply.
 */
const known = (checks: Check[]) => checks.filter((c) => c.id !== "unknown");

export function tooManyMessage(retryAfter: number): string {
  const mins = Math.max(1, Math.ceil(retryAfter / 60));
  return `Too many attempts. Please wait ${mins} minute${mins === 1 ? "" : "s"} and try again.`;
}

/**
 * Count an attempt. Returns an error message when over the limit, otherwise
 * null. Fails open (with a log line) if Redis is unreachable.
 */
export async function rateLimited(checks: Check[]): Promise<string | null> {
  const r = await limiter().hit(known(checks));
  if (r.degraded)
    console.warn("[rate-limit] Redis unavailable; request allowed without a limit check");
  return r.allowed ? null : tooManyMessage(r.retryAfter);
}

export async function rateLimitReset(checks: Check[]): Promise<void> {
  await limiter().reset(known(checks));
}

/**
 * For limits that count failures only: `blockedNow` before the attempt,
 * `recordFailure` after a failed one.
 */
export async function blockedNow(checks: Check[]): Promise<string | null> {
  const r = await limiter().peek(known(checks));
  if (r.degraded)
    console.warn("[rate-limit] Redis unavailable; request allowed without a limit check");
  return r.allowed ? null : tooManyMessage(r.retryAfter);
}

export async function recordFailure(checks: Check[]): Promise<void> {
  await limiter().hit(known(checks));
}

/** For /api/health: true when Redis answers (uses the shared connection). */
export async function redisReachable(): Promise<boolean> {
  const r = await limiter().peek([
    { rule: { bucket: "health", limit: 1, windowSeconds: 1 }, id: "probe" },
  ]);
  return !r.degraded;
}
