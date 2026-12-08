import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  EDITABLE_ORDER_STATUSES,
  formatMoney,
  NEXT_ORDER_STATUSES,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  REFUND_METHOD_LABELS,
  type OrderStatus,
} from "@helixa/core/commerce";
import { can } from "@helixa/core/rbac";
import { uuidSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { hasUnprintableText } from "@/lib/sales-invoice-pdf";
import { IssueInvoiceForm, OrderStatusForm, PaymentForm, RefundForm, ReturnForm } from "../forms";
import { ORDER_STATUS_BADGE } from "../shared";

export const metadata: Metadata = { title: "Order" };

type Snapshot = Record<string, string | number | null | undefined>;

export default async function OrderPage({
  params,
}: {
  params: Promise<{ slug: string; orderId: string }>;
}) {
  const { slug, orderId } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!uuidSchema.safeParse(orderId).success) notFound();
  const supabase = await createClient();
  const [
    { data: updates },
    { data: invoice },
    { data: order },
    { data: items },
    { data: history },
    { data: payments },
    { data: returns },
    { data: refunds },
  ] = await Promise.all([
    supabase
      .from("order_customer_messages")
      .select("status, state, reason")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId),
    supabase
      .from("sales_invoices")
      .select("invoice_number, issued_at")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .maybeSingle(),
    supabase
      .from("orders")
      .select(
        "id, order_number, order_status, payment_status, payment_method, source, subtotal, discount_total, delivery_fee, tax_total, grand_total, amount_paid, amount_refunded, currency, customer_snapshot, delivery_snapshot, delivery_address_snapshot, customer_note, cancel_reason, conversation_id, customer_id, created_at, items_edited_at, details_edited_at",
      )
      .eq("tenant_id", tenant.id)
      .eq("id", orderId)
      .maybeSingle(),
    supabase
      .from("order_items")
      .select(
        "id, product_name_snapshot, variant_snapshot, sku_snapshot, unit_price, quantity, returned_quantity, line_total",
      )
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .order("position"),
    supabase
      .from("order_status_history")
      .select("id, from_status, to_status, reason, actor_type, created_at")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .order("created_at"),
    supabase
      .from("order_payments")
      .select("id, method, amount, note, created_at")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .order("created_at"),
    supabase
      .from("order_returns")
      .select("id, reason, restocked, created_at, order_return_items(order_item_id, quantity)")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .order("created_at"),
    supabase
      .from("order_refunds")
      .select("id, amount, method, reason, created_at")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .order("created_at"),
  ]);
  if (!order) notFound();
  const canManage = can(role, "orders.manage") && tenant.status === "active";
  const status = order.order_status as OrderStatus;
  const customer = (order.customer_snapshot ?? {}) as Snapshot;
  const delivery = (order.delivery_snapshot ?? {}) as Snapshot;
  const address = (order.delivery_address_snapshot ?? {}) as Snapshot;
  const money = (n: number) => formatMoney(n, order.currency);
  const balance = order.grand_total - order.amount_paid;
  const refundable = order.amount_paid - order.amount_refunded;
  const canRefund = can(role, "commerce.manage") && tenant.status === "active";
  const itemLabel = (i: { product_name_snapshot: string; variant_snapshot: string | null }) =>
    `${i.product_name_snapshot}${i.variant_snapshot ? ` (${i.variant_snapshot})` : ""}`;
  const returnable = (items ?? [])
    .filter((i) => i.quantity > i.returned_quantity)
    .map((i) => ({ id: i.id, label: itemLabel(i), remaining: i.quantity - i.returned_quantity }));
  const wasSent = status === "shipped" || status === "delivered";
  const unprintable = [
    customer.name,
    [address.line1, address.line2, address.city].filter(Boolean).join(" "),
    ...(items ?? []).map((i) => i.product_name_snapshot),
  ].some((t) => typeof t === "string" && hasUnprintableText(t));
  const addressLine = [address.line1, address.line2, address.city].filter(Boolean).join(", ");

  return (
    <>
      <Link href={`/t/${tenant.slug}/orders`} className="text-sm text-accent hover:underline">
        ← Orders
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight" data-testid="order-number">
          {order.order_number}
        </h1>
        <Badge variant={ORDER_STATUS_BADGE[status] ?? "neutral"} data-testid="order-status">
          {ORDER_STATUS_LABELS[status] ?? status}
        </Badge>
        <Badge
          variant={order.payment_status === "paid" ? "success" : "neutral"}
          data-testid="payment-status"
        >
          {PAYMENT_STATUS_LABELS[order.payment_status] ?? order.payment_status}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {ORDER_SOURCE_LABELS[order.source] ?? order.source} · {formatDateTime(order.created_at)}
      </p>

      {canManage && NEXT_ORDER_STATUSES[status]?.length ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Next step</CardTitle>
            <CardDescription>
              Shipping takes the items off your stock count. Cancelling puts the reserved stock
              back.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <OrderStatusForm
              key={status}
              slug={tenant.slug}
              orderId={order.id}
              next={NEXT_ORDER_STATUSES[status]}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Items</CardTitle>
          <CardDescription>
            Names and prices as they were when the order was placed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {order.items_edited_at ? (
            <p className="mb-3 text-xs text-muted-foreground" data-testid="items-edited">
              Items were changed on {formatDateTime(order.items_edited_at)}.
            </p>
          ) : null}
          <Table data-testid="order-items">
            <THead>
              <TR>
                <TH>Item</TH>
                <TH>Unit price</TH>
                <TH>Qty</TH>
                <TH className="text-right">Total</TH>
              </TR>
            </THead>
            <TBody>
              {(items ?? []).map((i) => (
                <TR key={i.id}>
                  <TD>
                    {i.product_name_snapshot}
                    {i.variant_snapshot ? ` (${i.variant_snapshot})` : ""}
                    {i.sku_snapshot ? (
                      <span className="block text-xs text-muted-foreground">{i.sku_snapshot}</span>
                    ) : null}
                  </TD>
                  <TD>{money(i.unit_price)}</TD>
                  <TD>
                    {i.quantity}
                    {i.returned_quantity > 0 ? (
                      <span className="block text-xs text-muted-foreground">
                        {i.returned_quantity} returned
                      </span>
                    ) : null}
                  </TD>
                  <TD className="text-right">{money(i.line_total)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
          <dl className="ml-auto mt-4 max-w-xs space-y-1 text-sm" data-testid="order-totals">
            <Line label="Subtotal" value={money(order.subtotal)} />
            {order.discount_total > 0 ? (
              <Line label="Discount" value={`− ${money(order.discount_total)}`} />
            ) : null}
            <Line label="Delivery" value={money(order.delivery_fee)} />
            {order.tax_total > 0 ? <Line label="Tax" value={money(order.tax_total)} /> : null}
            <Line label="Total" value={money(order.grand_total)} bold />
            <Line label="Paid" value={money(order.amount_paid)} />
            {order.amount_refunded > 0 ? (
              <Line label="Refunded" value={money(order.amount_refunded)} />
            ) : null}
            <Line label="Balance due" value={money(balance)} />
          </dl>
          {canManage &&
          !invoice &&
          (EDITABLE_ORDER_STATUSES as readonly string[]).includes(status) ? (
            <p className="mt-4 text-sm">
              <Link
                href={`/t/${tenant.slug}/orders/${order.id}/edit`}
                className="text-accent hover:underline"
                data-testid="edit-items"
              >
                Change items
              </Link>
            </p>
          ) : null}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Invoice</CardTitle>
          <CardDescription>
            A numbered PDF for this order, to send to the customer yourself. It is not a tax
            invoice: no tax is calculated or shown.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {invoice ? (
            <p>
              <span className="font-medium" data-testid="invoice-number">
                {invoice.invoice_number}
              </span>{" "}
              · created {formatDateTime(invoice.issued_at)} ·{" "}
              <a
                href={`/t/${tenant.slug}/orders/${order.id}/invoice`}
                className="text-accent hover:underline"
                data-testid="invoice-pdf"
              >
                Download PDF
              </a>
            </p>
          ) : status === "cancelled" ? (
            <p className="text-muted-foreground">A cancelled order cannot be invoiced.</p>
          ) : canManage ? (
            <IssueInvoiceForm slug={tenant.slug} orderId={order.id} />
          ) : (
            <p className="text-muted-foreground">No invoice has been created for this order.</p>
          )}
          {unprintable && status !== "cancelled" ? (
            <p className="text-xs text-muted-foreground" data-testid="invoice-script-note">
              Sinhala and Tamil text cannot be printed in the PDF yet; it appears as question marks.
              Names written in English letters print normally.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {canManage && !invoice && (EDITABLE_ORDER_STATUSES as readonly string[]).includes(status) ? (
        <p className="mt-6 text-sm">
          <Link
            href={`/t/${tenant.slug}/orders/${order.id}/details`}
            className="text-accent hover:underline"
            data-testid="edit-details"
          >
            Change customer, delivery or discount
          </Link>
        </p>
      ) : null}
      {order.details_edited_at ? (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="details-edited">
          Details were changed on {formatDateTime(order.details_edited_at)}.
        </p>
      ) : null}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Customer</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p className="font-medium">
              {order.customer_id ? (
                <Link
                  href={`/t/${tenant.slug}/customers/${order.customer_id}`}
                  className="text-accent hover:underline"
                  data-testid="order-customer"
                >
                  {customer.name ?? "Customer"}
                </Link>
              ) : (
                (customer.name ?? "—")
              )}
            </p>
            {customer.phone ? <p>{customer.phone}</p> : null}
            {customer.email ? <p>{customer.email}</p> : null}
            {order.customer_note ? (
              <p className="pt-2 text-muted-foreground">Note: {order.customer_note}</p>
            ) : null}
            {order.conversation_id ? (
              <p className="pt-2">
                <Link
                  href={`/t/${tenant.slug}/inbox/${order.conversation_id}`}
                  className="text-accent hover:underline"
                >
                  Open the WhatsApp conversation
                </Link>
              </p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Delivery</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p className="font-medium">
              {delivery.name
                ? `${delivery.name}${delivery.method === "pickup" ? " (pickup)" : ""}`
                : "No delivery area"}
            </p>
            {delivery.eta ? <p className="text-muted-foreground">Usually {delivery.eta}</p> : null}
            <p>{addressLine || "No address given."}</p>
            {address.instructions ? (
              <p className="text-muted-foreground">{address.instructions}</p>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Payment</CardTitle>
          <CardDescription>
            {PAYMENT_METHOD_LABELS[order.payment_method] ?? order.payment_method}. Record money when
            you actually receive it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {(payments ?? []).length ? (
            <ul className="space-y-1 text-sm" data-testid="payments">
              {(payments ?? []).map((p) => (
                <li key={p.id}>
                  {money(p.amount)} · {PAYMENT_METHOD_LABELS[p.method] ?? p.method} ·{" "}
                  {formatDateTime(p.created_at)}
                  {p.note ? ` · ${p.note}` : ""}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No payment recorded yet.</p>
          )}
          {canManage && status !== "cancelled" && balance > 0 ? (
            <PaymentForm
              slug={tenant.slug}
              orderId={order.id}
              balance={balance}
              currency={order.currency}
            />
          ) : null}
          {(refunds ?? []).length ? (
            <ul className="space-y-1 text-sm" data-testid="refunds">
              {(refunds ?? []).map((r) => (
                <li key={r.id}>
                  Refunded {money(r.amount)} · {REFUND_METHOD_LABELS[r.method] ?? r.method} ·{" "}
                  {formatDateTime(r.created_at)} · {r.reason}
                </li>
              ))}
            </ul>
          ) : null}
          {canRefund && refundable > 0 ? (
            <div className="space-y-2 border-t border-border pt-4">
              <p className="text-sm text-muted-foreground">
                Gave money back? Record it here. This only keeps the record: it does not send money
                to the customer.
              </p>
              <RefundForm
                key={refundable}
                slug={tenant.slug}
                orderId={order.id}
                refundable={refundable}
                currency={order.currency}
              />
            </div>
          ) : null}
        </CardContent>
      </Card>

      {wasSent || (returns ?? []).length ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Returns</CardTitle>
            <CardDescription>
              Items the customer sent back. Recording a return does not change the order total or
              refund any money.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {(returns ?? []).length ? (
              <ul className="space-y-1 text-sm" data-testid="returns">
                {(returns ?? []).map((r) => (
                  <li key={r.id}>
                    <span className="text-muted-foreground">{formatDateTime(r.created_at)}</span> ·{" "}
                    {r.order_return_items
                      .map((ri) => {
                        const item = (items ?? []).find((i) => i.id === ri.order_item_id);
                        return `${ri.quantity} × ${item ? itemLabel(item) : "item"}`;
                      })
                      .join(", ")}{" "}
                    · {r.restocked ? "put back in stock" : "not put back in stock"} · {r.reason}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing has been returned.</p>
            )}
            {canManage && wasSent && returnable.length ? (
              <ReturnForm
                key={returnable.map((i) => `${i.id}:${i.remaining}`).join(",")}
                slug={tenant.slug}
                orderId={order.id}
                items={returnable}
              />
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="space-y-1 text-sm" data-testid="order-history">
            {(history ?? []).map((h) => (
              <li key={h.id}>
                <span className="text-muted-foreground">{formatDateTime(h.created_at)}</span> ·{" "}
                {ORDER_STATUS_LABELS[h.to_status as OrderStatus] ?? h.to_status}
                {h.reason ? ` · ${h.reason}` : ""}
                {customerUpdate(updates, h.to_status)}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </>
  );
}

const UPDATE_SKIPPED: Record<string, string> = {
  WINDOW_CLOSED: "more than 24 hours since their last message",
  OPTED_OUT: "they asked not to be messaged",
  NOT_CONNECTED: "WhatsApp was not connected",
  AUTOMATION_OFF: "automated messages are off for this WhatsApp connection",
  SUPERSEDED: "the order had already moved on",
  STALE: "it could not be sent in time",
  DISABLED: "order updates were switched off",
  SERVICE_PAUSED: "the workspace was not active",
};

/** Whether the customer was told about this step (only for WhatsApp orders with updates on). */
function customerUpdate(
  updates: { status: string; state: string; reason: string | null }[] | null,
  status: string,
) {
  const u = (updates ?? []).find((x) => x.status === status);
  if (!u) return null;
  const text =
    u.state === "sent"
      ? "update added to the customer&rsquo;s WhatsApp chat"
      : u.state === "queued"
        ? "telling the customer…"
        : `customer not told: ${UPDATE_SKIPPED[u.reason ?? ""] ?? "it could not be sent"}`;
  return (
    <span className="block text-xs text-muted-foreground" data-testid="customer-update">
      {text}
    </span>
  );
}

function Line({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div
      className={`flex justify-between gap-4 ${bold ? "border-y border-border py-1 font-semibold" : ""}`}
    >
      <dt className={bold ? "" : "text-muted-foreground"}>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
