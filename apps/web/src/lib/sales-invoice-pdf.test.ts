import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  buildSalesInvoicePdf,
  hasUnprintableText,
  salesInvoiceFileName,
  type SalesInvoicePdfData,
} from "./sales-invoice-pdf";

const data: SalesInvoicePdfData = {
  number: "INV-00001",
  orderNumber: "ORD-00007",
  issuedOn: "8 Dec 2026",
  orderedOn: "7 Dec 2026",
  cancelled: false,
  seller: { name: "Acme Lanka", phone: "+94771234567", email: "shop@example.com" },
  customer: { name: "Nimal Perera", phone: "+94771112233" },
  addressLines: ["12 Galle Road", "Colombo"],
  deliveryLabel: "Colombo",
  items: [
    { name: "Mug", detail: "Blue", quantity: 2, unitPrice: "LKR 800.00", total: "LKR 1,600.00" },
  ],
  totals: [
    { label: "Subtotal", value: "LKR 1,600.00" },
    { label: "Delivery", value: "LKR 350.00" },
  ],
  total: "LKR 1,950.00",
  paid: "LKR 0.00",
  balance: "LKR 1,950.00",
  isPaid: false,
  paymentMethod: "Cash on delivery",
  note: "Call first",
};

describe("sales invoice PDF", () => {
  it("builds a one-page PDF with the invoice number as its title", async () => {
    const bytes = await buildSalesInvoicePdf(data);
    expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getTitle()).toBe("Invoice INV-00001");
    expect(doc.getAuthor()).toBe("Acme Lanka");
  });

  it("continues on another page when there are many items", async () => {
    const items = Array.from({ length: 60 }, (_, i) => ({
      name: `Product number ${i + 1} with a fairly long name that has to wrap onto a second line`,
      detail: "Option",
      quantity: 1,
      unitPrice: "LKR 100.00",
      total: "LKR 100.00",
    }));
    const doc = await PDFDocument.load(await buildSalesInvoicePdf({ ...data, items }));
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it("does not fail on text the standard fonts cannot print", async () => {
    const bytes = await buildSalesInvoicePdf({
      ...data,
      cancelled: true,
      seller: { name: "සාප්පුව" },
      customer: { name: "නිමල් “පෙරේරා”" },
      items: [{ name: "කෝප්පය — නිල්", quantity: 1, unitPrice: "LKR 1.00", total: "LKR 1.00" }],
      addressLines: [],
      note: null,
    });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });

  it("knows which text will not print", () => {
    expect(hasUnprintableText("Nimal Perera")).toBe(false);
    expect(hasUnprintableText("Is this right?")).toBe(false);
    expect(hasUnprintableText("Café – “Blue”")).toBe(false);
    expect(hasUnprintableText("නිමල්")).toBe(true);
    expect(hasUnprintableText("Why? නිමල්")).toBe(true);
  });

  it("makes a safe file name", () => {
    expect(salesInvoiceFileName("INV-00012")).toBe("invoice-INV-00012.pdf");
    expect(salesInvoiceFileName('x"\r\n/../y')).toBe("invoice-xy.pdf");
    expect(salesInvoiceFileName("")).toBe("invoice-order.pdf");
  });
});
