/**
 * Extract text from uploaded files. Runs in the worker after the malware scan.
 * Every parser is bounded: page/row/character caps and a time limit.
 */
import { parse as parseCsv } from "csv-parse/sync";
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import { normalizeText } from "@helixa/ai/text";
import type { FileKind } from "./files";

export type Section = { title: string; location: string | null; text: string };

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseError";
  }
}

export const PARSE_LIMITS = {
  maxPdfPages: 500,
  maxCsvRows: 5000,
  maxChars: 2_000_000,
  timeoutMs: 60_000,
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new ParseError("The file took too long to read.")), ms);
    }),
  ]);
}

function capped(sections: Section[]): Section[] {
  let total = 0;
  const out: Section[] = [];
  for (const s of sections) {
    if (!s.text) continue;
    if (total + s.text.length > PARSE_LIMITS.maxChars) {
      throw new ParseError(
        "The file has too much text (over 2 million characters). Split it into smaller files.",
      );
    }
    total += s.text.length;
    out.push(s);
  }
  if (out.length === 0) {
    throw new ParseError(
      "No readable text was found. Scanned PDFs (images of text) are not supported yet.",
    );
  }
  return out;
}

async function parsePdf(bytes: Uint8Array, title: string): Promise<Section[]> {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes));
  } catch {
    throw new ParseError("This PDF could not be opened. It may be damaged or password-protected.");
  }
  try {
    if (pdf.numPages > PARSE_LIMITS.maxPdfPages) {
      throw new ParseError(`PDFs can have at most ${PARSE_LIMITS.maxPdfPages} pages.`);
    }
    const { text } = await extractText(pdf, { mergePages: false });
    return text.map((t, i) => ({ title, location: `Page ${i + 1}`, text: normalizeText(t) }));
  } finally {
    // Releases the worker-side document as well as cached pages.
    await pdf.loadingTask.destroy();
  }
}

async function parseDocx(bytes: Uint8Array, title: string): Promise<Section[]> {
  try {
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return [{ title, location: null, text: normalizeText(value) }];
  } catch {
    throw new ParseError("This Word document could not be read.");
  }
}

function parseCsvFile(bytes: Uint8Array, title: string): Section[] {
  let rows: string[][];
  try {
    rows = parseCsv(Buffer.from(bytes), {
      bom: true,
      relax_column_count: true,
      skip_empty_lines: true,
      to: PARSE_LIMITS.maxCsvRows + 1,
    }) as string[][];
  } catch {
    throw new ParseError(
      "This CSV file could not be read. Check that it is comma-separated UTF-8.",
    );
  }
  if (rows.length === 0) return [];
  const [header, ...data] = rows;
  const lines = data.map((row) =>
    row
      .map((cell, i) => {
        const key = header![i]?.trim();
        const value = String(cell ?? "").trim();
        return value ? (key ? `${key}: ${value}` : value) : "";
      })
      .filter(Boolean)
      .join("; "),
  );
  // One row per paragraph so the chunker keeps rows together.
  return [{ title, location: null, text: normalizeText(lines.filter(Boolean).join("\n\n")) }];
}

export async function parseFile(
  kind: FileKind,
  bytes: Uint8Array,
  title: string,
): Promise<Section[]> {
  const run = async (): Promise<Section[]> => {
    switch (kind) {
      case "pdf":
        return parsePdf(bytes, title);
      case "docx":
        return parseDocx(bytes, title);
      case "csv":
        return parseCsvFile(bytes, title);
      case "txt":
        return [
          { title, location: null, text: normalizeText(new TextDecoder("utf-8").decode(bytes)) },
        ];
    }
  };
  return capped(await withTimeout(run(), PARSE_LIMITS.timeoutMs));
}
