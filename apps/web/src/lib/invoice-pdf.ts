import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type InvoicePdfData = {
  number: string;
  status: "open" | "paid" | "void";
  amount: string; // already formatted, e.g. "LKR 1,250.50"
  description: string;
  periodStart: string | null;
  periodEnd: string | null;
  issuedAt: string;
  dueAt: string;
  paidAt: string | null;
  paidVerification: string | null;
  paymentReference: string | null;
  from: { name: string; email: string };
  to: { name: string; slug: string };
};

const dateFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Colombo",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const day = (v: string | null) => (v ? dateFmt.format(new Date(v)) : "-");

/**
 * The standard PDF fonts only cover Western European text. Swap common
 * punctuation for plain forms and anything else (e.g. Sinhala) for "?".
 */
export function pdfSafe(text: string): string {
  return text
    .replace(/[–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[  ]/g, " ")
    .replace(/[^\x20-\x7E¡-ÿ]/g, "?");
}

/** A name that may be in another script: fall back to the workspace address. */
function displayName(name: string, slug: string): string {
  const safe = pdfSafe(name).trim();
  return !safe || safe.includes("?") ? slug : safe;
}

export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Build a one-page A4 invoice (or receipt, once paid). */
export async function buildInvoicePdf(d: InvoicePdfData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const title = d.status === "paid" ? "Receipt" : "Invoice";
  doc.setTitle(`${title} ${pdfSafe(d.number)}`);
  doc.setAuthor(pdfSafe(d.from.name));
  doc.setCreator(pdfSafe(d.from.name));
  const page: PDFPage = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.42, 0.42, 0.46);
  const left = 56;
  const right = 595.28 - 56;
  const width = right - left;
  let y = 841.89 - 64;

  const text = (s: string, x: number, size = 10, f = font, color = ink) =>
    page.drawText(pdfSafe(s), { x, y, size, font: f, color });
  const textRight = (s: string, size = 10, f = font, color = ink) => {
    const safe = pdfSafe(s);
    page.drawText(safe, { x: right - f.widthOfTextAtSize(safe, size), y, size, font: f, color });
  };

  // Header
  text(d.from.name, left, 18, bold);
  textRight(title.toUpperCase(), 18, bold);
  y -= 18;
  if (d.from.email) text(d.from.email, left, 10, font, muted);
  textRight(d.number, 11, bold, muted);
  y -= 16;
  const statusText =
    d.status === "paid" ? "PAID" : d.status === "void" ? "VOID - not payable" : "OPEN";
  textRight(statusText, 10, bold, d.status === "paid" ? rgb(0.1, 0.5, 0.25) : muted);
  y -= 28;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.7, color: muted });
  y -= 28;

  // Bill to and dates
  text("Bill to", left, 9, font, muted);
  text("Issued", left + width / 2, 9, font, muted);
  text("Due", left + (3 * width) / 4, 9, font, muted);
  y -= 15;
  text(displayName(d.to.name, d.to.slug), left, 11, bold);
  text(day(d.issuedAt), left + width / 2, 11);
  text(day(d.dueAt), left + (3 * width) / 4, 11);
  y -= 14;
  text(d.to.slug, left, 9, font, muted);
  y -= 40;

  // Line item
  page.drawRectangle({ x: left, y: y - 6, width, height: 22, color: rgb(0.94, 0.94, 0.95) });
  text("Description", left + 8, 9, bold);
  textRight("Amount", 9, bold);
  y -= 30;
  const descLines = wrap(pdfSafe(d.description), font, 11, width - 150);
  textRight(d.amount, 11);
  for (const line of descLines) {
    text(line, left + 8, 11);
    y -= 15;
  }
  if (d.periodStart || d.periodEnd) {
    text(`Period: ${day(d.periodStart)} - ${day(d.periodEnd)}`, left + 8, 9, font, muted);
    y -= 15;
  }
  y -= 10;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.5, color: muted });
  y -= 22;
  text("Total", left + width - 220, 12, bold);
  textRight(d.amount, 14, bold);
  y -= 40;

  // Payment
  if (d.status === "paid" && d.paidAt) {
    const how =
      d.paidVerification === "gateway_signature"
        ? "Confirmed by the payment provider."
        : "Payment received outside an online gateway and recorded by Helixa staff.";
    text(`Paid on ${day(d.paidAt)}. ${how}`, left, 10);
    y -= 15;
    if (d.paymentReference) {
      text(`Reference: ${d.paymentReference}`, left, 10);
      y -= 15;
    }
  } else if (d.status === "void") {
    text("This invoice was cancelled and does not need to be paid.", left, 10);
    y -= 15;
  } else {
    text(`Please pay by ${day(d.dueAt)} and quote ${d.number} as the reference.`, left, 10);
    y -= 15;
  }

  // Footer
  y = 64;
  for (const line of wrap(
    "This covers the Helixa AI subscription only. WhatsApp (Meta) messaging charges are billed separately.",
    font,
    8.5,
    width,
  )) {
    text(line, left, 8.5, font, muted);
    y -= 12;
  }

  return doc.save();
}

/** A file name that is safe in a Content-Disposition header. */
export function invoiceFileName(number: string, status: InvoicePdfData["status"]): string {
  const base = number.replace(/[^A-Za-z0-9-]/g, "") || "invoice";
  return `${status === "paid" ? "receipt" : "invoice"}-${base}.pdf`;
}
