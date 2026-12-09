/**
 * Fixed-window rate limits in Redis (shared by every web replica).
 *
 * Keys hold only a SHA-256 of the identifier (email, IP, user or workspace id),
 * never the identifier itself, and expire with their window.
 *
 * If Redis is unreachable the limiter FAILS OPEN (allows the request) and
 * reports `degraded`: Supabase Auth applies its own limits, and Meta webhooks
 * must never be dropped because a cache is down. Callers log the degradation.
 */
import { createHash } from "node:crypto";
import { Redis } from "ioredis";
import { redisConnection } from "./index";

export type RateRule = {
  /** Short bucket name, e.g. "signin:email". */
  bucket: string;
  /** Requests allowed per window. */
  limit: number;
  windowSeconds: number;
};

export type RateResult = {
  allowed: boolean;
  /** Seconds until the window resets (0 when allowed or unknown). */
  retryAfter: number;
  /** True when Redis could not be reached and the request was allowed anyway. */
  degraded: boolean;
};

/** Increment and set the expiry atomically; returns [count, ttl]. */
const HIT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
local t = redis.call('TTL', KEYS[1])
if t < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]); t = tonumber(ARGV[1]) end
return {c, t}
`;

export function rateLimitKey(bucket: string, id: string): string {
  const digest = createHash("sha256").update(id.trim().toLowerCase()).digest("hex").slice(0, 32);
  return `rl:${bucket}:${digest}`;
}

export interface RateLimiter {
  /** Count one attempt against every rule; denied if any rule is exceeded. */
  hit(checks: { rule: RateRule; id: string }[]): Promise<RateResult>;
  /**
   * Check without counting: denied once a rule's counter has reached its
   * limit. Use with `hit` on failure only (e.g. wrong passwords).
   */
  peek(checks: { rule: RateRule; id: string }[]): Promise<RateResult>;
  /** Forget the counters (e.g. after a successful sign-in). */
  reset(checks: { rule: RateRule; id: string }[]): Promise<void>;
  close(): Promise<void>;
}

export function createRateLimiter(redisUrl: string): RateLimiter {
  const redis = new Redis({ ...(redisConnection(redisUrl) as object), lazyConnect: true });
  redis.on("error", () => {
    /* reported per call as `degraded` */
  });

  return {
    async hit(checks) {
      try {
        if (redis.status === "wait") await redis.connect();
        let retryAfter = 0;
        for (const { rule, id } of checks) {
          const [count, ttl] = (await redis.eval(
            HIT,
            1,
            rateLimitKey(rule.bucket, id),
            String(rule.windowSeconds),
          )) as [number, number];
          if (count > rule.limit) retryAfter = Math.max(retryAfter, ttl);
        }
        return { allowed: retryAfter === 0, retryAfter, degraded: false };
      } catch {
        return { allowed: true, retryAfter: 0, degraded: true };
      }
    },
    async peek(checks) {
      try {
        if (redis.status === "wait") await redis.connect();
        let retryAfter = 0;
        for (const { rule, id } of checks) {
          const key = rateLimitKey(rule.bucket, id);
          const [count, ttl] = await Promise.all([redis.get(key), redis.ttl(key)]);
          if (Number(count ?? 0) >= rule.limit)
            retryAfter = Math.max(retryAfter, ttl > 0 ? ttl : rule.windowSeconds);
        }
        return { allowed: retryAfter === 0, retryAfter, degraded: false };
      } catch {
        return { allowed: true, retryAfter: 0, degraded: true };
      }
    },
    async reset(checks) {
      try {
        if (redis.status === "wait") await redis.connect();
        if (checks.length) await redis.del(...checks.map((c) => rateLimitKey(c.rule.bucket, c.id)));
      } catch {
        /* best effort */
      }
    },
    async close() {
      redis.disconnect();
    },
  };
}

/**
 * The client's IP address. Production runs behind Caddy, which replaces any
 * client-sent X-Forwarded-For with the real peer address, so the right-most
 * entry is the one our own proxy added. Without a proxy (local dev) there is
 * no header and every request shares the "unknown" bucket.
 */
/**
 * Loopback means no proxy in front (local development: the Next server fills in
 * its own peer). Every request would share one address, so treat it as unknown
 * and let per-IP limits be skipped. Behind Caddy the peer is the real client.
 */
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/i;

export function clientIpFrom(h: { get(name: string): string | null }): string {
  const forwarded = h.get("x-forwarded-for");
  let ip = "";
  if (forwarded) {
    const parts = forwarded
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    ip = parts[parts.length - 1] ?? "";
  }
  ip ||= h.get("x-real-ip")?.trim() ?? "";
  return ip && !LOOPBACK.test(ip) ? ip : "unknown";
}

const minutes = (n: number) => n * 60;

/**
 * Platform limits. Generous for people, tight enough to stop guessing and
 * cost abuse. Change here (and in docs/security.md) rather than per call site.
 */
export const RATE_RULES = {
  /** Failed sign-ins only. */
  signInEmail: { bucket: "signin:email", limit: 10, windowSeconds: minutes(15) },
  signInIp: { bucket: "signin:ip", limit: 50, windowSeconds: minutes(15) },
  signUpIp: { bucket: "signup:ip", limit: 10, windowSeconds: minutes(60) },
  /** Starting a Google sign-in (each start redirects to Google). */
  oauthStartIp: { bucket: "oauth:ip", limit: 30, windowSeconds: minutes(15) },
  resetEmail: { bucket: "reset:email", limit: 3, windowSeconds: minutes(60) },
  resetIp: { bucket: "reset:ip", limit: 10, windowSeconds: minutes(60) },
  /** Wrong two-step codes only. */
  mfaUser: { bucket: "mfa:user", limit: 10, windowSeconds: minutes(15) },
  inviteTenant: { bucket: "invite:tenant", limit: 50, windowSeconds: minutes(60) },
  invitationAcceptUser: { bucket: "invite-accept:user", limit: 20, windowSeconds: minutes(15) },
  knowledgeTenant: { bucket: "knowledge:tenant", limit: 60, windowSeconds: minutes(60) },
  assistantTestTenant: { bucket: "ai-test:tenant", limit: 30, windowSeconds: minutes(10) },
  /** Global AI Behavior preview: each run is a real model call. */
  behaviorPreviewUser: { bucket: "ai-preview:user", limit: 30, windowSeconds: minutes(10) },
  /** Only requests that FAIL signature checks count, so Meta's bursts are never limited. */
  /** Public store: placing a guest order, and pricing a cart. */
  storeCheckoutIp: { bucket: "store-checkout:ip", limit: 10, windowSeconds: minutes(60) },
  storeQuoteIp: { bucket: "store-quote:ip", limit: 120, windowSeconds: minutes(10) },
  webhookBadSignatureIp: { bucket: "webhook-bad:ip", limit: 30, windowSeconds: minutes(5) },
} as const satisfies Record<string, RateRule>;
