/**
 * Text helpers shared by ingestion and (later) the AI engine. Sinhala is
 * U+0D80–U+0DFF; Singlish is Sinhala written in Latin letters.
 */
const SINHALA = /[඀-෿]/;
const SINHALA_G = /[඀-෿]/g;

export function hasSinhala(text: string): boolean {
  return SINHALA.test(text);
}

/**
 * Conservative token estimate for budgeting (not billing). Latin text is about
 * 4 characters per token; Sinhala script tokenises far less efficiently, so
 * every Sinhala character is counted as one token.
 */
export function estimateTokens(text: string): number {
  const sinhala = text.match(SINHALA_G)?.length ?? 0;
  return Math.ceil((text.length - sinhala) / 4) + sinhala;
}

/** Characters removed from extracted text: C0 controls (except tab/newline/CR), DEL, zero-width space, BOM. */
const STRIPPED = new RegExp(
  `[${[
    [0x00, 0x08],
    [0x0b, 0x0c],
    [0x0e, 0x1f],
    [0x7f, 0x7f],
    [0x200b, 0x200b],
    [0xfeff, 0xfeff],
  ]
    .map(([a, b]) => (a === b ? hex(a!) : `${hex(a!)}-${hex(b!)}`))
    .join("")}]`,
  "g",
);
const SPACES = /[ \t\u00A0]+/g;
function hex(cp: number): string {
  return `\\u${cp.toString(16).padStart(4, "0")}`;
}

/** Normalise extracted text: Unicode NFC, unify whitespace, drop control chars, collapse blank runs. */
export function normalizeText(text: string): string {
  // Zero-width joiners (U+200D) are meaningful in Sinhala conjuncts, so they are kept.
  return text
    .normalize("NFC")
    .replace(STRIPPED, "")
    .replace(/\r\n?/g, "\n")
    .replace(SPACES, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Lower-cased word tokens (Latin letters/digits and Sinhala runs), for keyword features. */
export function wordTokens(text: string): string[] {
  return (
    text
      .toLowerCase()
      .normalize("NFC")
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}
