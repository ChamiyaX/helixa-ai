import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { estimateTokens } from "@helixa/ai/text";
import { chunkSections } from "./chunk";
import { clamdPing, clamdScan, ScannerUnavailableError } from "./clamav";
import { UnsupportedFileError, detectFileKind, safeFileName } from "./files";
import { ParseError, parseFile } from "./parse";

const utf8 = (s: string) => new TextEncoder().encode(s);

/** A minimal one-page PDF with real text, built with a correct xref table. */
function minimalPdf(text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return utf8(out);
}

describe("file type detection (name AND content must agree)", () => {
  it("accepts real files", () => {
    expect(detectFileKind("menu.pdf", minimalPdf("hi"))).toBe("pdf");
    expect(detectFileKind("faq.TXT", utf8("Hello"))).toBe("txt");
    expect(detectFileKind("notes.md", utf8("# Hi"))).toBe("txt");
    expect(detectFileKind("prices.csv", utf8("item,price\nrice,100"))).toBe("csv");
    expect(detectFileKind("doc.docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]))).toBe("docx");
  });

  it("rejects disguised or unsupported files", () => {
    expect(() => detectFileKind("invoice.pdf", utf8("MZ\x90\x00 not a pdf"))).toThrow(
      UnsupportedFileError,
    );
    expect(() => detectFileKind("doc.docx", utf8("plain text"))).toThrow(UnsupportedFileError);
    expect(() => detectFileKind("run.exe", utf8("MZ"))).toThrow(UnsupportedFileError);
    expect(() => detectFileKind("image.png", new Uint8Array([0x89, 0x50]))).toThrow(
      UnsupportedFileError,
    );
    expect(() => detectFileKind("binary.txt", new Uint8Array([0x68, 0x00, 0x69]))).toThrow(
      UnsupportedFileError,
    );
    expect(() => detectFileKind("latin1.csv", new Uint8Array([0x63, 0xe9, 0x2c]))).toThrow(
      UnsupportedFileError,
    );
    expect(() => detectFileKind("noext", utf8("x"))).toThrow(UnsupportedFileError);
  });

  it("makes display names safe but keeps Sinhala", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("මිල ලැයිස්තුව.pdf")).toBe("මිල_ලැයිස්තුව.pdf");
    expect(safeFileName("...")).toBe("file");
  });
});

describe("parsers", () => {
  it("reads text from a PDF page by page", async () => {
    const sections = await parseFile(
      "pdf",
      minimalPdf("Delivery to Kandy costs Rs 350"),
      "Price list",
    );
    expect(sections).toEqual([
      { title: "Price list", location: "Page 1", text: "Delivery to Kandy costs Rs 350" },
    ]);
  });

  it("rejects a broken PDF and a PDF with no text", async () => {
    await expect(parseFile("pdf", utf8("%PDF-1.4 garbage"), "x")).rejects.toBeInstanceOf(
      ParseError,
    );
    await expect(parseFile("pdf", minimalPdf(""), "x")).rejects.toThrow(/No readable text/);
  });

  it("turns CSV rows into labelled lines", async () => {
    const [s] = await parseFile(
      "csv",
      utf8("﻿Item,Price,Notes\nRice cooker,12500,1 year warranty\nKettle,4500,\n"),
      "Prices",
    );
    expect(s!.text).toBe(
      "Item: Rice cooker; Price: 12500; Notes: 1 year warranty\n\nItem: Kettle; Price: 4500",
    );
  });

  it("reads UTF-8 text including Sinhala", async () => {
    const [s] = await parseFile("txt", utf8("ආයුබෝවන්!\r\n\r\n\r\nWe are open 9–5."), "Hello");
    expect(s!.text).toBe("ආයුබෝවන්!\n\nWe are open 9–5.");
  });

  it("rejects a corrupt Word file", async () => {
    await expect(
      parseFile("docx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "x"),
    ).rejects.toBeInstanceOf(ParseError);
  });
});

describe("chunking", () => {
  it("keeps short documents in one chunk", () => {
    const chunks = chunkSections([
      { title: "FAQ", location: null, text: "Q: Open on Poya?\n\nA: No." },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({
      ordinal: 0,
      title: "FAQ",
      content: "Q: Open on Poya?\n\nA: No.",
    });
  });

  it("splits long text within the size limit, in order, with overlap", () => {
    const paragraphs = Array.from({ length: 40 }, (_, i) =>
      `Paragraph ${i} ${"word ".repeat(60)}`.trim(),
    );
    const chunks = chunkSections(
      [{ title: "Guide", location: "Page 2", text: paragraphs.join("\n\n") }],
      {
        targetTokens: 200,
        maxTokens: 300,
        overlapTokens: 20,
      },
    );
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.tokens).toBeLessThanOrEqual(300);
    expect(chunks.map((c) => c.ordinal)).toEqual(chunks.map((_, i) => i));
    expect(chunks.every((c) => c.location === "Page 2")).toBe(true);
    const all = chunks.map((c) => c.content).join(" ");
    for (let i = 0; i < 40; i++) expect(all).toContain(`Paragraph ${i} `);
    // Overlap: the start of chunk 2 repeats words from the end of chunk 1.
    expect(chunks[1]!.content.startsWith("word")).toBe(true);
  });

  it("splits a single huge Sinhala paragraph without sentence breaks", () => {
    const text = "ස".repeat(5000);
    const chunks = chunkSections([{ title: "x", location: null, text }], { maxTokens: 700 });
    expect(chunks.length).toBeGreaterThanOrEqual(8);
    for (const c of chunks) expect(estimateTokens(c.content)).toBeLessThanOrEqual(700);
    expect(chunks.map((c) => c.content).join("").length).toBeGreaterThanOrEqual(5000);
  });
});

describe("ClamAV client (fake clamd speaking the INSTREAM protocol)", () => {
  let server: Server;
  let port: number;
  const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

  beforeAll(async () => {
    server = createServer((socket) => {
      let buf = Buffer.alloc(0);
      socket.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.toString().startsWith("zPING\0")) {
          socket.end("PONG\0");
          return;
        }
        const header = "zINSTREAM\0";
        if (!buf.toString("latin1").startsWith(header)) return;
        let offset = header.length;
        const body: Buffer[] = [];
        while (offset + 4 <= buf.length) {
          const len = buf.readUInt32BE(offset);
          if (len === 0) {
            const data = Buffer.concat(body).toString("latin1");
            if (data.length > 1_000_000) socket.end("INSTREAM size limit exceeded. ERROR\0");
            else
              socket.end(
                data.includes("EICAR-STANDARD")
                  ? "stream: Eicar-Test-Signature FOUND\0"
                  : "stream: OK\0",
              );
            return;
          }
          if (offset + 4 + len > buf.length) return;
          body.push(buf.subarray(offset + 4, offset + 4 + len));
          offset += 4 + len;
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => server.close());

  it("pings, passes clean files and flags infected ones", async () => {
    const opts = { host: "127.0.0.1", port, chunkSize: 7 };
    expect(await clamdPing(opts)).toBe(true);
    expect(await clamdScan(opts, utf8("hello world, a clean document"))).toEqual({ clean: true });
    expect(await clamdScan(opts, utf8(`prefix ${EICAR}`))).toEqual({
      clean: false,
      signature: "Eicar-Test-Signature",
    });
  });

  it("treats scanner errors and outages as 'not scanned', never as clean", async () => {
    await expect(
      clamdScan({ host: "127.0.0.1", port }, new Uint8Array(1_100_000)),
    ).rejects.toBeInstanceOf(ScannerUnavailableError);
    await expect(
      clamdScan({ host: "127.0.0.1", port: 1, timeoutMs: 2000 }, utf8("x")),
    ).rejects.toBeInstanceOf(ScannerUnavailableError);
    expect(await clamdPing({ host: "127.0.0.1", port: 1, timeoutMs: 2000 })).toBe(false);
  });
});
