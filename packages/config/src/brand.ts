/**
 * Central brand configuration. Change the product name, wordmark, support
 * contacts or legal links here — nowhere else.
 *
 * The logo (apps/web/public/brand/logo.png, transparent background) sits
 * beside the product name; apps/web/src/app/icon.png and apple-icon.png are the
 * browser and home-screen icons.
 */
export const brand = {
  productName: "Helixa AI",
  shortName: "Helixa",
  tagline: "AI-powered WhatsApp customer support for growing businesses",
  description:
    "Connect your existing WhatsApp Business number, train an assistant on your own knowledge, and hand conversations to your team whenever needed.",
  /** Path to the logo in apps/web/public, or null to use the text wordmark. */
  logoPath: "/brand/logo.png" as string | null,
  faviconPath: "/icon.png",
  supportEmail: process.env.SUPPORT_EMAIL ?? "",
  legal: {
    privacyUrl: "/legal/privacy",
    termsUrl: "/legal/terms",
  },
} as const;

export type Brand = typeof brand;
