/**
 * Billing: payment provider abstraction, money formatting and subscription
 * labels. No payment gateway is hard-coded: providers implement
 * `PaymentProvider` and are registered in `PROVIDERS`.
 *
 * Rule: an invoice is marked paid only from a `VerifiedPaymentEvent` — one whose
 * signature a gateway adapter has checked, or a manual payment that platform
 * staff recorded with a reference (stored as "staff_attestation", never shown
 * as a gateway confirmation).
 */

export type PaymentEventType = "payment_succeeded" | "payment_failed" | "refunded";

/** A payment event whose authenticity was checked by the provider adapter. */
export type VerifiedPaymentEvent = {
  provider: string;
  /** The gateway's unique event id (used for idempotency). */
  eventId: string;
  /** Our invoice id, as passed to the gateway when the payment was created. */
  invoiceId: string;
  type: PaymentEventType;
  amountMinor: number;
  currency: string;
  /** The gateway's payment reference, shown on the receipt. */
  reference: string | null;
};

export class PaymentVerificationError extends Error {
  constructor(message = "Payment event could not be verified.") {
    super(message);
    this.name = "PaymentVerificationError";
  }
}

export interface PaymentProvider {
  /** Stable id stored with invoices and events (`^[a-z0-9_]{2,32}$`). */
  readonly id: string;
  readonly label: string;
  /** Gateways confirm payments by signed webhooks; manual payments are recorded by staff. */
  readonly kind: "manual" | "gateway";
  /** How the customer pays this invoice (shown on the invoice), or null. */
  paymentInstructions(invoice: {
    number: string;
    amountMinor: number;
    currency: string;
  }): string | null;
  /**
   * Verify a webhook request and return the event. Must check the signature
   * over the raw body (timing-safe) and throw `PaymentVerificationError` when
   * it is missing or wrong. Gateways only.
   */
  verifyWebhook?(rawBody: string, headers: Headers): Promise<VerifiedPaymentEvent>;
}

/** Payments outside a gateway (e.g. bank transfer), recorded by platform staff. */
export class ManualProvider implements PaymentProvider {
  readonly id = "manual";
  readonly label = "Bank transfer (recorded by Helixa)";
  readonly kind = "manual" as const;
  constructor(private readonly instructions: string | null = null) {}

  paymentInstructions(invoice: { number: string }): string | null {
    if (!this.instructions) return null;
    return this.instructions.replaceAll("{{invoice_number}}", invoice.number);
  }
}

/** Registered providers. Add a gateway adapter here when one is chosen (blocker B9). */
export function createProviders(env: { manualInstructions?: string | null } = {}) {
  const manual = new ManualProvider(env.manualInstructions ?? null);
  const providers: Record<string, PaymentProvider> = { [manual.id]: manual };
  return {
    get(id: string): PaymentProvider | null {
      return Object.hasOwn(providers, id) ? providers[id]! : null;
    },
    /** Providers that accept signed webhooks. */
    webhookProvider(
      id: string,
    ): (PaymentProvider & Required<Pick<PaymentProvider, "verifyWebhook">>) | null {
      const p = Object.hasOwn(providers, id) ? providers[id]! : null;
      return p && p.kind === "gateway" && p.verifyWebhook
        ? (p as PaymentProvider & Required<Pick<PaymentProvider, "verifyWebhook">>)
        : null;
    },
  };
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/** Number of minor-unit digits for a currency (LKR 2, JPY 0). */
export function minorDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

export function formatMoney(amountMinor: number, currency: string, locale = "en-LK"): string {
  const digits = minorDigits(currency);
  const value = amountMinor / 10 ** digits;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(digits)}`;
  }
}

/**
 * Parse an amount typed by staff ("5,000", "5000.50") into minor units.
 * Returns null for anything that is not a plain positive amount with at most
 * the currency's decimals.
 */
export function parseMoney(input: string, currency: string): number | null {
  const digits = minorDigits(currency);
  const text = input.trim().replaceAll(",", "");
  const pattern = digits > 0 ? new RegExp(`^\\d{1,12}(\\.\\d{1,${digits}})?$`) : /^\d{1,12}$/;
  if (!pattern.test(text)) return null;
  const [whole, frac = ""] = text.split(".");
  return Number(whole) * 10 ** digits + Number(frac.padEnd(digits, "0") || "0");
}

/** The end of a billing period that starts at `start`. */
export function periodEnd(start: Date, interval: "month" | "year"): Date {
  const end = new Date(start);
  if (interval === "year") end.setUTCFullYear(end.getUTCFullYear() + 1);
  else {
    const day = end.getUTCDate();
    end.setUTCDate(1);
    end.setUTCMonth(end.getUTCMonth() + 1);
    // Keep the day, clamped to the month's length (31 Jan → 28/29 Feb).
    const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
    end.setUTCDate(Math.min(day, last));
  }
  return end;
}

// ---------------------------------------------------------------------------
// Subscription states (computed in SQL by app.subscription_state)
// ---------------------------------------------------------------------------
export const SUBSCRIPTION_STATES = [
  "trialing",
  "trial_ended",
  "active",
  "past_due",
  "overdue",
  "canceling",
  "canceled",
  "expired",
  "none",
] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export const SUBSCRIPTION_STATE_LABELS: Record<SubscriptionState, string> = {
  trialing: "Free trial",
  trial_ended: "Trial ended",
  active: "Active",
  past_due: "Payment due",
  overdue: "Overdue",
  canceling: "Ends at period end",
  canceled: "Canceled",
  expired: "Expired",
  none: "No plan",
};

export const SUBSCRIPTION_STATE_TONE: Record<
  SubscriptionState,
  "success" | "warning" | "danger" | "neutral"
> = {
  trialing: "neutral",
  trial_ended: "danger",
  active: "success",
  past_due: "warning",
  overdue: "danger",
  canceling: "warning",
  canceled: "danger",
  expired: "danger",
  none: "danger",
};

export function isSubscriptionState(v: unknown): v is SubscriptionState {
  return typeof v === "string" && (SUBSCRIPTION_STATES as readonly string[]).includes(v);
}

/** What a paused or suspended service means for the workspace, in plain words. */
export const SERVICE_STATE_TEXT: Record<"active" | "paused" | "suspended", string> = {
  active: "Everything is running.",
  paused:
    "The subscription is not active, so AI replies, automated messages and follow-ups are paused. Customer messages still arrive, your team can still reply, and STOP is still honoured.",
  suspended:
    "This workspace is suspended by Helixa. Nothing is sent and settings cannot be changed. Contact Helixa support.",
};

/** Usage limit display: null = no limit. */
export function usageRatio(used: number, limit: number | null): number | null {
  if (limit === null) return null;
  if (limit <= 0) return 1;
  return Math.min(1, used / limit);
}
