import type { Metadata } from "next";
import Link from "next/link";
import {
  formatMoney,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  PAYMENT_STATUS_LABELS,
  type OrderStatus,
} from "@helixa/core/commerce";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { cn, formatDateTime } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge, EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { AssistantOrdersForm, CustomerOrderMessagesForm } from "./forms";
import { ORDER_STATUS_BADGE } from "./shared";

export const metadata: Metadata = { title: "Orders" };

export default async function OrdersPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  const { slug } = await params;
  const { status: rawStatus } = await searchParams;
  const status = (ORDER_STATUSES as readonly string[]).includes(rawStatus ?? "")
    ? (rawStatus as OrderStatus)
    : null;
  const { tenant, role } = await getTenantContext(slug);
  const active = tenant.status === "active";
  const supabase = await createClient();
  let query = supabase
    .from("orders")
    .select(
      "id, order_number, order_status, payment_status, source, grand_total, currency, customer_snapshot, created_at",
    )
    .eq("tenant_id", tenant.id)
    .order("created_at", { ascending: false })
    .limit(200);
  if (status) query = query.eq("order_status", status);
  const [{ data: orders, error }, { data: store }] = await Promise.all([
    query,
    supabase
      .from("stores")
      .select("assistant_orders_enabled, customer_order_messages_enabled")
      .eq("tenant_id", tenant.id)
      .maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load orders.");
  const base = `/t/${tenant.slug}/orders`;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Orders</h1>
          <p className="text-sm text-muted-foreground">Newest first (up to 200).</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`${base}/reports`}
            className={buttonVariants({ variant: "outline" })}
            data-testid="sales-report"
          >
            Sales report
          </Link>
          {can(role, "commerce.manage") ? (
            <Link
              href={`${base}/settings`}
              className={buttonVariants({ variant: "outline" })}
              data-testid="store-settings"
            >
              Store details
            </Link>
          ) : null}
          {can(role, "commerce.manage") ? (
            <Link href={`${base}/delivery`} className={buttonVariants({ variant: "outline" })}>
              Delivery areas
            </Link>
          ) : null}
          {can(role, "orders.manage") && active ? (
            <Link href={`${base}/new`} className={buttonVariants()} data-testid="new-order">
              New order
            </Link>
          ) : null}
        </div>
      </div>
      {can(role, "commerce.manage") && active ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Orders on WhatsApp</CardTitle>
            <CardDescription>
              Needs the assistant to be switched on (Assistant page) and at least one active
              product.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <AssistantOrdersForm
              slug={tenant.slug}
              enabled={store?.assistant_orders_enabled ?? false}
            />
            <div className="border-t border-border pt-6">
              <CustomerOrderMessagesForm
                slug={tenant.slug}
                enabled={store?.customer_order_messages_enabled ?? false}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}
      <nav aria-label="Filter by status" className="mt-4 flex flex-wrap gap-1.5 text-sm">
        {[null, ...ORDER_STATUSES].map((s) => (
          <Link
            key={s ?? "all"}
            href={s ? `${base}?status=${s}` : base}
            aria-current={status === s ? "page" : undefined}
            className={cn(
              "rounded-full border px-3 py-1",
              status === s
                ? "border-accent/50 bg-primary/20 text-accent"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {s ? ORDER_STATUS_LABELS[s] : "All"}
          </Link>
        ))}
      </nav>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>{status ? ORDER_STATUS_LABELS[status] : "All orders"}</CardTitle>
          <CardDescription>
            The order status and whether it has been paid are tracked separately.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(orders ?? []).length === 0 ? (
            <EmptyState
              title="No orders here"
              description="Orders entered by your team appear here as soon as they are created."
            />
          ) : (
            <Table data-testid="orders">
              <THead>
                <TR>
                  <TH>Order</TH>
                  <TH>Customer</TH>
                  <TH>Total</TH>
                  <TH>Status</TH>
                  <TH>Payment</TH>
                  <TH>From</TH>
                  <TH>Placed</TH>
                </TR>
              </THead>
              <TBody>
                {(orders ?? []).map((o) => {
                  const customer = (o.customer_snapshot ?? {}) as { name?: string; phone?: string };
                  return (
                    <TR key={o.id} data-testid="order-row">
                      <TD>
                        <Link
                          href={`${base}/${o.id}`}
                          className="font-medium text-accent hover:underline"
                        >
                          {o.order_number}
                        </Link>
                      </TD>
                      <TD>
                        {customer.name ?? "—"}
                        {customer.phone ? (
                          <span className="block text-xs text-muted-foreground">
                            {customer.phone}
                          </span>
                        ) : null}
                      </TD>
                      <TD>{formatMoney(o.grand_total, o.currency)}</TD>
                      <TD>
                        <Badge variant={ORDER_STATUS_BADGE[o.order_status] ?? "neutral"}>
                          {ORDER_STATUS_LABELS[o.order_status as OrderStatus] ?? o.order_status}
                        </Badge>
                      </TD>
                      <TD>
                        <Badge variant={o.payment_status === "paid" ? "success" : "neutral"}>
                          {PAYMENT_STATUS_LABELS[o.payment_status] ?? o.payment_status}
                        </Badge>
                      </TD>
                      <TD>{ORDER_SOURCE_LABELS[o.source] ?? o.source}</TD>
                      <TD>{formatDateTime(o.created_at)}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
