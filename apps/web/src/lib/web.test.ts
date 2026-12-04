import { describe, expect, it } from "vitest";
import { buildCsp, generateNonce } from "./csp";
import { isProtectedPath } from "./routes";

describe("buildCsp", () => {
  const supabaseUrl = "https://abc.supabase.co";

  it("allows scripts only with the nonce in production", () => {
    const csp = buildCsp("NONCE123", { isDev: false, supabaseUrl });
    expect(csp).toContain("script-src 'self' 'nonce-NONCE123' 'strict-dynamic'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("permits the Supabase origin and its websocket for realtime", () => {
    const csp = buildCsp("n", { isDev: false, supabaseUrl });
    expect(csp).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co");
  });

  it("relaxes eval only in development", () => {
    expect(buildCsp("n", { isDev: true, supabaseUrl: "http://127.0.0.1:54321" })).toContain(
      "'unsafe-eval'",
    );
  });

  it("generates distinct nonces", () => {
    expect(generateNonce()).not.toBe(generateNonce());
  });
});

describe("isProtectedPath", () => {
  it.each([
    "/t",
    "/t/acme",
    "/t/acme/members",
    "/workspaces",
    "/workspaces/new",
    "/reset-password",
  ])("protects %s", (p) => expect(isProtectedPath(p)).toBe(true));

  it.each([
    "/",
    "/sign-in",
    "/sign-up",
    "/invite/abc",
    "/auth/confirm",
    "/tenant",
    "/workspaces-evil",
    "/terms",
  ])("leaves %s public", (p) => expect(isProtectedPath(p)).toBe(false));
});
