/**
 * Central brand configuration. Change the product name, wordmark, support
 * contacts or legal links here — nowhere else.
 *
 * The logo (apps/web/public/brand/logo.png, transparent background) sits
 * beside the product name; apps/web/src/app/icon.png and apple-icon.png are the
 * browser and home-screen icons.
 */
/**
 * An address set in the environment, or the default when it is empty or is not
 * an email address (a placeholder left in an env file must never reach a page).
 */
export function emailOr(setting: string | undefined, fallback: string): string {
  const value = setting?.trim() ?? "";
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) ? value : fallback;
}

export const brand = {
  productName: "Helixa AI",
  shortName: "Helixa",
  tagline: "AI-powered WhatsApp customer support for growing businesses",
  description:
    "Connect your existing WhatsApp Business number, train an assistant on your own knowledge, and hand conversations to your team whenever needed.",
  /** Path to the logo in apps/web/public, or null to use the text wordmark. */
  logoPath: "/brand/logo.png" as string | null,
  faviconPath: "/icon.png",
  /** Help with the product, account and privacy requests. SUPPORT_EMAIL overrides it. */
  supportEmail: emailOr(process.env.SUPPORT_EMAIL, "support@helacode.lk"),
  /** Plans, invoices and payments. BILLING_EMAIL overrides it. */
  billingEmail: emailOr(process.env.BILLING_EMAIL, "billing@helacode.lk"),
  /** General and sales enquiries (public pages). */
  contactEmail: "info@helacode.lk",
  legal: {
    privacyUrl: "/legal/privacy",
    termsUrl: "/legal/terms",
  },
} as const;

export type Brand = typeof brand;
