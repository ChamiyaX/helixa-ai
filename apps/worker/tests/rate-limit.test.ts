/**
 * Rate limiter against the local Redis (shared by every web replica in production).
 * Requires: `npm run setup` (Redis from docker compose).
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createRateLimiter, rateLimitKey, type RateRule } from "@helixa/jobs/rate-limit";

const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const limiter = createRateLimiter(redisUrl);
afterAll(() => limiter.close());

const rule = (limit: number, windowSeconds = 60): RateRule => ({
  bucket: `test:${randomUUID().slice(0, 8)}`,
  limit,
  windowSeconds,
});

describe("rate limiter (Redis)", () => {
  it("allows up to the limit, then denies with a retry time", async () => {
    const r = rule(3);
    for (let i = 0; i < 3; i++) {
      expect((await limiter.hit([{ rule: r, id: "a" }])).allowed).toBe(true);
    }
    const denied = await limiter.hit([{ rule: r, id: "a" }]);
    expect(denied.allowed).toBe(false);
    expect(denied.degraded).toBe(false);
    expect(denied.retryAfter).toBeGreaterThan(0);
    expect(denied.retryAfter).toBeLessThanOrEqual(60);
    // Another identifier has its own counter.
    expect((await limiter.hit([{ rule: r, id: "b" }])).allowed).toBe(true);
  });

  it("counts every rule; any rule over its limit denies", async () => {
    const tight = rule(1);
    const loose = rule(100);
    const checks = [
      { rule: tight, id: "user" },
      { rule: loose, id: "ip" },
    ];
    expect((await limiter.hit(checks)).allowed).toBe(true);
    expect((await limiter.hit(checks)).allowed).toBe(false);
  });

  it("peek counts nothing; failures-only limits block once the limit is reached", async () => {
    const r = rule(2);
    const c = [{ rule: r, id: "owner@acme.test" }];
    for (let i = 0; i < 5; i++) expect((await limiter.peek(c)).allowed).toBe(true);
    await limiter.hit(c);
    await limiter.hit(c);
    expect((await limiter.peek(c)).allowed).toBe(false);
    await limiter.reset(c);
    expect((await limiter.peek(c)).allowed).toBe(true);
  });

  it("keys expire with their window", async () => {
    const r = rule(1, 1);
    await limiter.hit([{ rule: r, id: "x" }]);
    expect((await limiter.hit([{ rule: r, id: "x" }])).allowed).toBe(false);
    await new Promise((res) => setTimeout(res, 1100));
    expect((await limiter.hit([{ rule: r, id: "x" }])).allowed).toBe(true);
    expect(rateLimitKey(r.bucket, "x")).not.toContain("x:");
  });
});
