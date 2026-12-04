/**
 * Central brand configuration. Change the product name, wordmark, support
 * contacts or legal links here — nowhere else.
 *
 * No logo asset has been approved yet, so the UI renders a text wordmark.
 */
export const brand = {
  productName: "Helixa AI",
  shortName: "Helixa",
  tagline: "AI-powered WhatsApp customer support for growing businesses",
  description:
    "Connect your existing WhatsApp Business number, train an assistant on your own knowledge, and hand conversations to your team whenever needed.",
  /** Path to an approved logo in apps/web/public, or null to use the text wordmark. */
  logoPath: null as string | null,
  faviconPath: "/favicon.ico",
  supportEmail: process.env.SUPPORT_EMAIL ?? "",
  legal: {
    privacyUrl: "/legal/privacy",
    termsUrl: "/legal/terms",
  },
} as const;

export type Brand = typeof brand;
