import { NextResponse } from "next/server";
import { formatMoney, PAYMENT_METHOD_LABELS } from "@helixa/core/commerce";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { buildSalesInvoicePdf, salesInvoiceFileName } from "@/lib/sales-invoice-pdf";
import { createClient } from "@/lib/supabase/server";

const notFound = () => new NextResponse("Not found", { status: 404 });
type Snapshot = Record<string, string | null | undefined>;

/**
 * Download an order's invoice as a PDF. Any member of the workspace who can
 * see the order can download it; the rows are read with the member's own
 * session, so row-level security decides. The invoice must have been issued.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ slug: string; orderId: string }> },
) {
  const { slug, orderId } = await params;
  const auth = await authorizeTenantAction(slug, "tenant.read", { allowInactive: true });
  if (!auth.ok) return notFound();
  const id = uuidSchema.safeParse(orderId);
  if (!id.success) return notFound();
  const tenantId = auth.ctx.tenant.id;

  const supabase = await createClient();
  const [{ data: invoice }, { data: order }, { data: items }, { data: settings }] =
    await Promise.all([
      supabase
        .from("sales_invoices")
        .select("invoice_number, seller_snapshot, issued_at")
        .eq("tenant_id", tenantId)
        .eq("order_id", id.data)
        .maybeSingle(),
      supabase
        .from("orders")
        .select(
          "order_number, order_status, payment_method, subtotal, discount_total, delivery_fee, tax_total, grand_total, amount_paid, currency, customer_snapshot, delivery_snapshot, delivery_address_snapshot, customer_note, created_at",
        )
        .eq("tenant_id", tenantId)
        .eq("id", id.data)
        .maybeSingle(),
      supabase
        .from("order_items")
        .select(
          "product_name_snapshot, variant_snapshot, sku_snapshot, unit_price, quantity, line_total",
        )
        .eq("tenant_id", tenantId)
        .eq("order_id", id.data)
        .order("position"),
      supabase.from("tenant_settings").select("timezone").eq("tenant_id", tenantId).maybeSingle(),
    ]);
  if (!invoice || !order) return notFound();

  const money = (n: number) => formatMoney(n, order.currency);
  const dateFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: settings?.timezone ?? "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const seller = (invoice.seller_snapshot ?? {}) as Snapshot;
  const customer = (order.customer_snapshot ?? {}) as Snapshot;
  const delivery = (order.delivery_snapshot ?? {}) as Snapshot;
  const address = (order.delivery_address_snapshot ?? {}) as Snapshot;
  const cancelled = order.order_status === "cancelled";
  const balance = Math.max(order.grand_total - order.amount_paid, 0);

  const pdf = await buildSalesInvoicePdf({
    number: invoice.invoice_number,
    orderNumber: order.order_number,
    issuedOn: dateFmt.format(new Date(invoice.issued_at)),
    orderedOn: dateFmt.format(new Date(order.created_at)),
    cancelled,
    seller: { name: seller.name ?? auth.ctx.tenant.name, phone: seller.phone, email: seller.email },
    customer: { name: customer.name ?? "Customer", phone: customer.phone, email: customer.email },
    addressLines: [address.line1, address.line2, address.city].filter((l): l is string => !!l),
    deliveryLabel: delivery.name
      ? `${delivery.name}${delivery.method === "pickup" ? " (pickup)" : ""}`
      : "-",
    items: (items ?? []).map((i) => ({
      name: i.product_name_snapshot,
      detail: [i.variant_snapshot, i.sku_snapshot ? `SKU ${i.sku_snapshot}` : null]
        .filter(Boolean)
        .join("  |  "),
      quantity: i.quantity,
      unitPrice: money(i.unit_price),
      total: money(i.line_total),
    })),
    totals: [
      { label: "Subtotal", value: money(order.subtotal) },
      ...(order.discount_total > 0
        ? [{ label: "Discount", value: `- ${money(order.discount_total)}` }]
        : []),
      { label: "Delivery", value: money(order.delivery_fee) },
    ],
    total: money(order.grand_total),
    paid: money(order.amount_paid),
    balance: money(balance),
    isPaid: balance === 0 && order.grand_total > 0,
    paymentMethod: PAYMENT_METHOD_LABELS[order.payment_method] ?? order.payment_method,
    note: order.customer_note,
  });

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${salesInvoiceFileName(invoice.invoice_number)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
