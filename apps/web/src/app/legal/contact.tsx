import { brand } from "@helixa/config/brand";

/** How to reach us about the product, an account or a privacy request. */
export function LegalContact() {
  return <a href={`mailto:${brand.supportEmail}`}>{brand.supportEmail}</a>;
}

export const LEGAL_UPDATED = "6 December 2026";
