import { describe, expect, it } from "vitest";
import { buildCsp, generateNonce } from "./csp";
import { isProtectedPath } from "./routes";
import { PDFDocument } from "pdf-lib";
import { OAUTH_NEXT_COOKIE, oauthNextCookie } from "./oauth";
import { buildInvoicePdf, invoiceFileName, pdfSafe, type InvoicePdfData } from "./invoice-pdf";
import { auditHref, dateBounds, describeAuditEntry, referencedUserIds } from "./audit";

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

  it("blocks frames and Facebook unless the signup page asks for the SDK", () => {
    const plain = buildCsp("n", { isDev: false, supabaseUrl });
    expect(plain).toContain("frame-src 'none'");
    expect(plain).not.toContain("facebook");
    const signup = buildCsp("n", { isDev: false, supabaseUrl, facebookSdk: true });
    expect(signup).toContain("https://connect.facebook.net");
    expect(signup).toMatch(/frame-src [^;]*https:\/\/www\.facebook\.com/);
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
    "/account",
    "/account/security",
    "/mfa",
    "/admin",
    "/admin/tenants/x",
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
    "/accounts",
    "/terms",
    "/legal/privacy",
    "/legal/terms",
  ])("leaves %s public", (p) => expect(isProtectedPath(p)).toBe(false));
});

describe("audit helpers", () => {
  it("describes settings diffs field by field", () => {
    const text = describeAuditEntry({
      changes: {
        name: { from: "Acme", to: "Acme Lanka" },
        default_language: { from: "en", to: "si" },
        echo_handover_enabled: { from: true, to: false },
      },
    });
    expect(text).toBe(
      "Name: Acme → Acme Lanka · Language: English → Sinhala (සිංහල) · Pause AI on app replies: on → off",
    );
  });

  it("describes ownership transfers with names, not ids", () => {
    const meta = { from_user: "u1", to_user: "u2", previous_role: "admin" };
    expect(referencedUserIds(meta)).toEqual(["u1", "u2"]);
    const names: Record<string, string> = { u1: "Nimal", u2: "Amaya" };
    expect(describeAuditEntry(meta, (id) => names[id] ?? "?")).toBe("Nimal → Amaya");
  });

  it("keeps phase 1 descriptions and ignores junk", () => {
    expect(describeAuditEntry({ email: "a@b.test", role: "agent" })).toBe("a@b.test · agent");
    const a = "11111111-1111-4111-8111-111111111111";
    expect(referencedUserIds({ from: null, to: a })).toEqual([a]);
    expect(describeAuditEntry({ from: null, to: a }, () => "Nimal")).toBe("unassigned → Nimal");
    expect(describeAuditEntry({ from: "open", to: "resolved" })).toBe("open → resolved");
    expect(describeAuditEntry(null)).toBe("");
    expect(describeAuditEntry("x")).toBe("");
  });

  it("turns an inclusive date range into half-open Sri Lanka bounds", () => {
    expect(dateBounds({ from: "2026-12-01", to: "2026-12-31" })).toEqual({
      gte: "2026-12-01T00:00:00+05:30",
      lt: "2027-01-01T00:00:00+05:30",
    });
    expect(dateBounds({})).toEqual({ gte: undefined, lt: undefined });
  });

  it("builds filter links without empty values", () => {
    expect(auditHref("acme", {})).toBe("/t/acme/audit");
    expect(auditHref("acme", { category: "member", from: undefined })).toBe(
      "/t/acme/audit?category=member",
    );
    expect(auditHref("acme", { before: "2026-12-04T10:00:00.1+00:00", beforeId: "abc" })).toBe(
      "/t/acme/audit?before=2026-12-04T10%3A00%3A00.1%2B00%3A00&beforeId=abc",
    );
  });
});

describe("invoice PDF", () => {
  const data: InvoicePdfData = {
    number: "HX-2026-000123",
    status: "paid",
    amount: "LKR 1,250.50",
    description: "Starter plan – December 2026",
    periodStart: "2026-12-01T00:00:00+05:30",
    periodEnd: "2026-12-31T23:59:00+05:30",
    issuedAt: "2026-12-01T09:00:00+05:30",
    dueAt: "2026-12-08T09:00:00+05:30",
    paidAt: "2026-12-05T09:00:00+05:30",
    paidVerification: "staff_attestation",
    paymentReference: "BANK-REF-1",
    from: { name: "Helixa AI", email: "" },
    to: { name: "කඩේ", slug: "kade" },
  };

  it("builds a one-page PDF", async () => {
    const bytes = await buildInvoicePdf(data);
    expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe("Receipt HX-2026-000123");
  });

  it("keeps text the standard fonts can draw", () => {
    expect(pdfSafe("Plan – “Pro” කඩේ")).toBe('Plan - "Pro" ???');
  });

  it("names the file safely", () => {
    expect(invoiceFileName("HX-2026-000123", "open")).toBe("invoice-HX-2026-000123.pdf");
    expect(invoiceFileName('x"; evil', "paid")).toBe("receipt-xevil.pdf");
  });
});

describe("oauthNextCookie", () => {
  it("keeps a same-site path and is short-lived, HTTP-only and scoped to /auth", () => {
    expect(oauthNextCookie("/invite/abc?x=1", true)).toEqual({
      name: OAUTH_NEXT_COOKIE,
      value: "/invite/abc?x=1",
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/auth",
      maxAge: 600,
    });
  });

  it("never stores an off-site or protocol-relative target", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", null, ""]) {
      expect(oauthNextCookie(bad, false).value).toBe("/workspaces");
    }
  });
});
