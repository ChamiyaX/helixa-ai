/**
 * Upload validation: extension allowlist + content sniffing (magic bytes),
 * independent of the browser-supplied MIME type.
 */
export const FILE_KINDS = {
  pdf: { mime: "application/pdf", extensions: ["pdf"] },
  docx: {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    extensions: ["docx"],
  },
  txt: { mime: "text/plain", extensions: ["txt", "md"] },
  csv: { mime: "text/csv", extensions: ["csv"] },
} as const;
export type FileKind = keyof typeof FILE_KINDS;

export const ACCEPT_ATTRIBUTE = ".pdf,.docx,.txt,.md,.csv";

export class UnsupportedFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedFileError";
  }
}

function extensionOf(name: string): string {
  const m = name.toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  return m ? m[1]! : "";
}

function isUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Decide the file kind from its name AND its bytes; both must agree. */
export function detectFileKind(name: string, bytes: Uint8Array): FileKind {
  const ext = extensionOf(name);
  const kind = (Object.keys(FILE_KINDS) as FileKind[]).find((k) =>
    (FILE_KINDS[k].extensions as readonly string[]).includes(ext),
  );
  if (!kind)
    throw new UnsupportedFileError("Upload a PDF, Word (.docx), text (.txt, .md) or CSV file.");
  const head = bytes.subarray(0, 8);
  const ascii = String.fromCharCode(...head);
  switch (kind) {
    case "pdf":
      if (!ascii.startsWith("%PDF-"))
        throw new UnsupportedFileError("This file is not a valid PDF.");
      break;
    case "docx":
      // DOCX is a ZIP container.
      if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
        throw new UnsupportedFileError("This file is not a valid Word (.docx) document.");
      }
      break;
    case "txt":
    case "csv":
      if (!isUtf8Text(bytes))
        throw new UnsupportedFileError("Text and CSV files must be UTF-8 text.");
      break;
  }
  return kind;
}

/** Safe storage file name: keeps letters (any script), digits, dot, dash, underscore. */
export function safeFileName(name: string): string {
  const base = name.normalize("NFC").split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "_")
    .replace(/^\.+/, "")
    .slice(-120);
  return cleaned || "file";
}
