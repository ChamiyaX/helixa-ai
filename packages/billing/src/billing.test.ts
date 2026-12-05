import { createHmac, timingSafeEqual } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createProviders,
  formatMoney,
  ManualProvider,
  minorDigits,
  parseMoney,
  PaymentVerificationError,
  periodEnd,
  usageRatio,
  type PaymentProvider,
  type VerifiedPaymentEvent,
} from "./index";

/**
 * TEST-ONLY example gateway: shows the contract a real adapter must meet
 * (signature over the raw body, timing-safe, reject on any doubt).
 */
class SignedTestGateway implements PaymentProvider {
  readonly id = "test_gateway";
  readonly label = "Test gateway";
  readonly kind = "gateway" as const;
  constructor(private readonly secret: string) {}
  paymentInstructions() {
    return null;
  }
  async verifyWebhook(rawBody: string, headers: Headers): Promise<VerifiedPaymentEvent> {
    const sig = headers.get("x-test-signature") ?? "";
    const expected = createHmac("sha256", this.secret).update(rawBody).digest("hex");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new PaymentVerificationError();
    const e = JSON.parse(rawBody) as Record<string, unknown>;
    return {
      provider: this.id,
      eventId: String(e.id),
      invoiceId: String(e.invoice),
      type: "payment_succeeded",
      amountMinor: Number(e.amount),
      currency: String(e.currency),
      reference: null,
    };
  }
}

describe("providers", () => {
  it("registers only the manual provider; it has no webhooks", () => {
    const p = createProviders({
      manualInstructions: "Pay to account 123, reference {{invoice_number}}",
    });
    expect(p.get("manual")?.kind).toBe("manual");
    expect(p.webhookProvider("manual")).toBeNull();
    expect(p.get("stripe")).toBeNull();
    expect(p.get("__proto__")).toBeNull();
    expect(p.webhookProvider("toString")).toBeNull();
  });

  it("manual instructions name the invoice", () => {
    const m = new ManualProvider("Use reference {{invoice_number}}");
    expect(m.paymentInstructions({ number: "HX-2026-000001" })).toBe(
      "Use reference HX-2026-000001",
    );
    expect(new ManualProvider().paymentInstructions({ number: "x" })).toBeNull();
  });

  it("a gateway adapter rejects unsigned or tampered events", async () => {
    const g = new SignedTestGateway("test-secret");
    const body = JSON.stringify({ id: "evt_1", invoice: "inv", amount: 500000, currency: "LKR" });
    const sig = createHmac("sha256", "test-secret").update(body).digest("hex");
    await expect(
      g.verifyWebhook(body, new Headers({ "x-test-signature": sig })),
    ).resolves.toMatchObject({
      eventId: "evt_1",
      amountMinor: 500000,
    });
    await expect(g.verifyWebhook(body, new Headers())).rejects.toBeInstanceOf(
      PaymentVerificationError,
    );
    await expect(
      g.verifyWebhook(body.replace("500000", "1"), new Headers({ "x-test-signature": sig })),
    ).rejects.toBeInstanceOf(PaymentVerificationError);
  });
});

describe("money", () => {
  it("knows minor units", () => {
    expect(minorDigits("LKR")).toBe(2);
    expect(minorDigits("USD")).toBe(2);
    expect(minorDigits("JPY")).toBe(0);
  });

  it("formats and parses amounts", () => {
    expect(formatMoney(500000, "LKR", "en-US")).toMatch(/5,000\.00/);
    expect(parseMoney("5,000", "LKR")).toBe(500000);
    expect(parseMoney("5000.5", "LKR")).toBe(500050);
    expect(parseMoney("5000.55", "LKR")).toBe(500055);
    expect(parseMoney("5000.555", "LKR")).toBeNull();
    expect(parseMoney("-5", "LKR")).toBeNull();
    expect(parseMoney("1e3", "LKR")).toBeNull();
    expect(parseMoney("", "LKR")).toBeNull();
    expect(parseMoney("1200", "JPY")).toBe(1200);
    expect(parseMoney("1200.5", "JPY")).toBeNull();
  });
});

describe("periods and usage", () => {
  it("adds a month, clamping to the month's length", () => {
    expect(periodEnd(new Date("2026-01-31T00:00:00Z"), "month").toISOString()).toBe(
      "2026-02-28T00:00:00.000Z",
    );
    expect(periodEnd(new Date("2026-12-05T10:00:00Z"), "month").toISOString()).toBe(
      "2027-01-05T10:00:00.000Z",
    );
    expect(periodEnd(new Date("2028-02-29T00:00:00Z"), "year").toISOString()).toBe(
      "2029-03-01T00:00:00.000Z",
    );
  });

  it("computes usage ratios", () => {
    expect(usageRatio(5, null)).toBeNull();
    expect(usageRatio(5, 10)).toBe(0.5);
    expect(usageRatio(20, 10)).toBe(1);
    expect(usageRatio(0, 0)).toBe(1);
  });
});
