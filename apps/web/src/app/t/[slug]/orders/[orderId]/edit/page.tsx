import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EDITABLE_ORDER_STATUSES } from "@helixa/core/commerce";
import { can } from "@helixa/core/rbac";
import { uuidSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EditItemsForm } from "../../forms";
import { loadSellables } from "../../sellables";

export const metadata: Metadata = { title: "Change items" };

export default async function EditOrderItemsPage({
  params,
}: {
  params: Promise<{ slug: string; orderId: string }>;
}) {
  const { slug, orderId } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "orders.manage")) return <NoAccess />;
  if (!uuidSchema.safeParse(orderId).success) notFound();
  const supabase = await createClient();
  const [{ data: order }, { data: items }, { data: invoice }] = await Promise.all([
    supabase
      .from("orders")
      .select("id, order_number, order_status, currency")
      .eq("tenant_id", tenant.id)
      .eq("id", orderId)
      .maybeSingle(),
    supabase
      .from("order_items")
      .select(
        "id, product_id, variant_id, product_name_snapshot, variant_snapshot, unit_price, quantity",
      )
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .order("position"),
    supabase
      .from("sales_invoices")
      .select("invoice_number")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .maybeSingle(),
  ]);
  if (!order) notFound();
  const back = `/t/${tenant.slug}/orders/${order.id}`;
  const blocked = invoice
    ? "This order has an invoice, so its items can no longer be changed."
    : !(EDITABLE_ORDER_STATUSES as readonly string[]).includes(order.order_status)
      ? "Items can only be changed before the order is ready to ship."
      : tenant.status !== "active"
        ? "This workspace is not active, so orders cannot be changed."
        : null;
  const onOrder = new Set((items ?? []).map((i) => `${i.product_id}:${i.variant_id ?? ""}`));
  const sellables = blocked
    ? []
    : (await loadSellables(supabase, tenant.id)).filter(
        (s) => !onOrder.has(`${s.productId}:${s.variantId ?? ""}`),
      );

  return (
    <>
      <Link href={back} className="text-sm text-accent hover:underline">
        ← {order.order_number}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Change items</h1>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{order.order_number}</CardTitle>
          <CardDescription>
            Items already on the order keep the price they were ordered at. Items you add take
            today&rsquo;s price. Stock, the delivery fee and the total are updated when you save.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {blocked ? (
            <p className="text-sm text-muted-foreground" data-testid="edit-blocked">
              {blocked}
            </p>
          ) : (
            <EditItemsForm
              slug={tenant.slug}
              orderId={order.id}
              currency={order.currency}
              items={(items ?? []).map((i) => ({
                id: i.id,
                label: `${i.product_name_snapshot}${i.variant_snapshot ? ` (${i.variant_snapshot})` : ""}`,
                unitPrice: i.unit_price,
                quantity: i.quantity,
              }))}
              sellables={sellables}
            />
          )}
        </CardContent>
      </Card>
    </>
  );
}
