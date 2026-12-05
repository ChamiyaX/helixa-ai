/**
 * Split extracted text into retrieval chunks. Paragraph-aware, with a small
 * overlap so an answer that straddles a boundary is still found. Sizes are in
 * estimated tokens (Sinhala counted conservatively), far below the embedding
 * model's 8192-token input limit.
 */
import { estimateTokens } from "@helixa/ai/text";
import type { Section } from "./parse";

export type Chunk = {
  ordinal: number;
  content: string;
  tokens: number;
  title: string;
  location: string | null;
};

export type ChunkOptions = { targetTokens?: number; maxTokens?: number; overlapTokens?: number };

const SEP = "\n\n";
const SENTENCE_END = /(?<=[.!?។।])\s+/u;

/** Break a paragraph that is too long: by sentence, then by hard character cut. */
function splitLong(paragraph: string, maxTokens: number): string[] {
  if (estimateTokens(paragraph) <= maxTokens) return [paragraph];
  const out: string[] = [];
  let current = "";
  for (const sentence of paragraph.split(SENTENCE_END)) {
    const candidate = current ? `${current} ${sentence}` : sentence;
    if (estimateTokens(candidate) <= maxTokens) {
      current = candidate;
      continue;
    }
    if (current) out.push(current);
    if (estimateTokens(sentence) <= maxTokens) {
      current = sentence;
    } else {
      // No usable sentence breaks: cut by characters (Sinhala ~1 token/char).
      let rest = sentence;
      while (estimateTokens(rest) > maxTokens) {
        let cut = Math.min(rest.length, maxTokens);
        while (cut < rest.length && estimateTokens(rest.slice(0, cut * 2)) <= maxTokens) cut *= 2;
        while (estimateTokens(rest.slice(0, cut)) > maxTokens) cut = Math.floor(cut * 0.9);
        const space = rest.lastIndexOf(" ", cut);
        const at = space > cut * 0.6 ? space : cut;
        out.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      current = rest;
    }
  }
  if (current) out.push(current);
  return out;
}

function tail(text: string, tokens: number): string {
  if (tokens <= 0) return "";
  const words = text.split(" ");
  let out = "";
  for (let i = words.length - 1; i >= 0; i--) {
    const next = out ? `${words[i]} ${out}` : words[i]!;
    if (estimateTokens(next) > tokens) break;
    out = next;
  }
  return out;
}

export function chunkSections(sections: Section[], opts: ChunkOptions = {}): Chunk[] {
  const target = opts.targetTokens ?? 450;
  const max = opts.maxTokens ?? 700;
  const overlap = opts.overlapTokens ?? 60;
  const chunks: Chunk[] = [];

  for (const section of sections) {
    const paragraphs = section.text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .flatMap((p) => splitLong(p, max));
    const emit = (content: string) =>
      chunks.push({
        ordinal: chunks.length,
        content,
        tokens: estimateTokens(content),
        title: section.title,
        location: section.location,
      });
    let current = "";
    for (const p of paragraphs) {
      if (!current) {
        current = p;
        continue;
      }
      const candidate = [current, p].join(SEP);
      if (estimateTokens(candidate) <= max && estimateTokens(current) < target) {
        current = candidate;
        continue;
      }
      emit(current);
      // Carry a little of the previous chunk forward, if it fits.
      const carried = tail(current, overlap);
      current =
        carried && estimateTokens([carried, p].join(SEP)) <= max ? [carried, p].join(SEP) : p;
    }
    // `current` always holds new text here (overlap is only ever prepended to a paragraph).
    if (current) emit(current);
  }
  return chunks;
}
