import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { pdfSafe, wrap } from "./invoice-pdf";

/**
 * A sales invoice for one order of a workspace's own shop. Every figure is
 * passed in already formatted: this file only lays the document out.
 */
export type SalesInvoicePdfData = {
  number: string;
  orderNumber: string;
  issuedOn: string;
  orderedOn: string;
  cancelled: boolean;
  seller: { name: string; phone?: string | null; email?: string | null };
  customer: { name: string; phone?: string | null; email?: string | null };
  addressLines: string[];
  deliveryLabel: string;
  items: {
    name: string;
    detail?: string | null;
    quantity: number;
    unitPrice: string;
    total: string;
  }[];
  totals: { label: string; value: string }[];
  total: string;
  paid: string;
  balance: string;
  isPaid: boolean;
  paymentMethod: string;
  note?: string | null;
};

/** True when the standard PDF fonts cannot print this text (e.g. Sinhala, Tamil). */
export function hasUnprintableText(text: string): boolean {
  const marks = (t: string) => t.split("?").length;
  return marks(pdfSafe(text)) > marks(text);
}

const A4: [number, number] = [595.28, 841.89];
const LEFT = 56;
const RIGHT = A4[0] - 56;
const WIDTH = RIGHT - LEFT;
const BOTTOM = 90;

export async function buildSalesInvoicePdf(d: SalesInvoicePdfData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Invoice ${pdfSafe(d.number)}`);
  doc.setAuthor(pdfSafe(d.seller.name));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.12);
  const muted = rgb(0.42, 0.42, 0.46);
  const shade = rgb(0.94, 0.94, 0.95);
  let page: PDFPage = doc.addPage(A4);
  let y = A4[1] - 64;

  const text = (s: string, x: number, size = 10, f: PDFFont = font, color = ink) =>
    page.drawText(pdfSafe(s), { x, y, size, font: f, color });
  const textRight = (s: string, x = RIGHT, size = 10, f: PDFFont = font, color = ink) => {
    const safe = pdfSafe(s);
    page.drawText(safe, { x: x - f.widthOfTextAtSize(safe, size), y, size, font: f, color });
  };
  const rule = (thickness = 0.5) =>
    page.drawLine({ start: { x: LEFT, y }, end: { x: RIGHT, y }, thickness, color: muted });

  // Columns of the items table (right edges for the numeric ones).
  const qtyRight = LEFT + WIDTH - 190;
  const priceRight = LEFT + WIDTH - 95;
  const nameWidth = qtyRight - LEFT - 50;
  const tableHead = () => {
    page.drawRectangle({ x: LEFT, y: y - 6, width: WIDTH, height: 22, color: shade });
    text("Item", LEFT + 8, 9, bold);
    textRight("Qty", qtyRight, 9, bold);
    textRight("Price", priceRight, 9, bold);
    textRight("Amount", RIGHT - 8, 9, bold);
    y -= 28;
  };
  const room = (needed: number, repeatHead = false) => {
    if (y - needed >= BOTTOM) return;
    page = doc.addPage(A4);
    y = A4[1] - 64;
    text(`${d.number} (continued)`, LEFT, 9, font, muted);
    y -= 24;
    if (repeatHead) tableHead();
  };

  // Header
  text(d.seller.name, LEFT, 18, bold);
  textRight("INVOICE", RIGHT, 18, bold);
  y -= 18;
  const contact = [d.seller.phone, d.seller.email].filter(Boolean).join("  |  ");
  if (contact) text(contact, LEFT, 10, font, muted);
  textRight(d.number, RIGHT, 11, bold, muted);
  y -= 16;
  textRight(
    d.cancelled ? "ORDER CANCELLED" : d.isPaid ? "PAID" : "PAYMENT DUE",
    RIGHT,
    10,
    bold,
    d.isPaid && !d.cancelled ? rgb(0.1, 0.5, 0.25) : muted,
  );
  y -= 26;
  rule(0.7);
  y -= 26;

  // Bill to / references
  const refX = LEFT + WIDTH / 2 + 20;
  const billTop = y;
  text("Bill to", LEFT, 9, font, muted);
  y -= 15;
  text(d.customer.name || "Customer", LEFT, 11, bold);
  y -= 14;
  for (const line of [d.customer.phone, d.customer.email, ...d.addressLines]) {
    if (!line) continue;
    for (const part of wrap(pdfSafe(line), font, 10, WIDTH / 2 - 10)) {
      text(part, LEFT, 10);
      y -= 13;
    }
  }
  const billBottom = y;
  y = billTop;
  for (const [label, value] of [
    ["Invoice date", d.issuedOn],
    ["Order", d.orderNumber],
    ["Order date", d.orderedOn],
    ["Delivery", d.deliveryLabel],
    ["Payment", d.paymentMethod],
  ] as const) {
    text(label, refX, 9, font, muted);
    textRight(value, RIGHT, 10);
    y -= 15;
  }
  y = Math.min(billBottom, y) - 22;

  // Items
  tableHead();
  for (const item of d.items) {
    const nameLines = wrap(pdfSafe(item.name), font, 10.5, nameWidth);
    room(nameLines.length * 14 + (item.detail ? 12 : 0) + 8, true);
    textRight(String(item.quantity), qtyRight, 10.5);
    textRight(item.unitPrice, priceRight, 10.5);
    textRight(item.total, RIGHT - 8, 10.5);
    for (const line of nameLines) {
      text(line, LEFT + 8, 10.5);
      y -= 14;
    }
    if (item.detail) {
      text(item.detail, LEFT + 8, 8.5, font, muted);
      y -= 12;
    }
    y -= 6;
  }
  y -= 2;
  rule();
  y -= 20;

  // Totals
  room((d.totals.length + 3) * 16 + 30);
  const labelX = LEFT + WIDTH - 230;
  for (const t of d.totals) {
    text(t.label, labelX, 10, font, muted);
    textRight(t.value, RIGHT - 8, 10);
    y -= 16;
  }
  y -= 4;
  text("Total", labelX, 12, bold);
  textRight(d.total, RIGHT - 8, 13, bold);
  y -= 20;
  text("Paid", labelX, 10, font, muted);
  textRight(d.paid, RIGHT - 8, 10);
  y -= 16;
  text(d.cancelled ? "Balance" : "Balance due", labelX, 10, bold);
  textRight(d.cancelled ? "-" : d.balance, RIGHT - 8, 10, bold);
  y -= 30;

  if (d.cancelled) {
    room(20);
    text("This order was cancelled. Nothing is payable on this invoice.", LEFT, 10);
    y -= 18;
  }
  if (d.note) {
    const lines = wrap(pdfSafe(`Note: ${d.note}`), font, 9.5, WIDTH);
    room(lines.length * 13 + 6);
    for (const line of lines) {
      text(line, LEFT, 9.5, font, muted);
      y -= 13;
    }
  }

  // Footer on the last page. Deliberately modest: there is no tax calculation.
  y = 64;
  for (const line of wrap(
    `Generated from order ${d.orderNumber}. This is not a tax invoice; no tax is calculated or shown.`,
    font,
    8.5,
    WIDTH,
  )) {
    text(line, LEFT, 8.5, font, muted);
    y -= 12;
  }

  return doc.save();
}

/** A file name that is safe in a Content-Disposition header. */
export function salesInvoiceFileName(number: string): string {
  return `invoice-${number.replace(/[^A-Za-z0-9-]/g, "") || "order"}.pdf`;
}
