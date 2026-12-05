import { describe, expect, it } from "vitest";
import { RATE_RULES, clientIpFrom, createRateLimiter, rateLimitKey } from "./rate-limit";

const headers = (h: Record<string, string>) => ({
  get: (name: string) => h[name.toLowerCase()] ?? null,
});

describe("rateLimitKey", () => {
  it("stores a hash, never the identifier", () => {
    const key = rateLimitKey("signin:email", "Owner@Acme.test");
    expect(key).toMatch(/^rl:signin:email:[0-9a-f]{32}$/);
    expect(key).not.toContain("acme");
  });
  it("normalises case and spaces", () => {
    expect(rateLimitKey("b", " A@B.test ")).toBe(rateLimitKey("b", "a@b.test"));
  });
});

describe("clientIpFrom", () => {
  it("takes the right-most forwarded address (added by our proxy)", () => {
    expect(clientIpFrom(headers({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }))).toBe(
      "203.0.113.9",
    );
  });
  it("falls back to x-real-ip, then unknown", () => {
    expect(clientIpFrom(headers({ "x-real-ip": "198.51.100.1" }))).toBe("198.51.100.1");
    expect(clientIpFrom(headers({}))).toBe("unknown");
  });
  it("treats loopback (no proxy in front) as unknown", () => {
    expect(clientIpFrom(headers({ "x-forwarded-for": "::1" }))).toBe("unknown");
    expect(clientIpFrom(headers({ "x-forwarded-for": "127.0.0.1" }))).toBe("unknown");
    expect(clientIpFrom(headers({ "x-forwarded-for": "::ffff:127.0.0.1" }))).toBe("unknown");
    expect(clientIpFrom(headers({ "x-forwarded-for": "::1, 203.0.113.9" }))).toBe("203.0.113.9");
  });
});

describe("createRateLimiter", () => {
  it("fails open and reports degraded when Redis is unreachable", async () => {
    const limiter = createRateLimiter("redis://127.0.0.1:1");
    try {
      const r = await limiter.hit([{ rule: RATE_RULES.signUpIp, id: "x" }]);
      expect(r).toEqual({ allowed: true, retryAfter: 0, degraded: true });
      expect((await limiter.peek([{ rule: RATE_RULES.signUpIp, id: "x" }])).degraded).toBe(true);
    } finally {
      await limiter.close();
    }
  });
});
