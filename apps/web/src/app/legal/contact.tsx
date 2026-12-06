import { brand } from "@helixa/config/brand";

/** How to reach us: the support email when configured, otherwise the developer's site. */
export function LegalContact() {
  return brand.supportEmail ? (
    <a href={`mailto:${brand.supportEmail}`}>{brand.supportEmail}</a>
  ) : (
    <a href="https://helacode.lk" rel="noopener">
      helacode.lk
    </a>
  );
}

export const LEGAL_UPDATED = "6 December 2026";
