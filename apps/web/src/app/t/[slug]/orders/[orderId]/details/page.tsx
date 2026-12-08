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
import { EditDetailsForm } from "../../forms";

export const metadata: Metadata = { title: "Change details" };

type Snapshot = Record<string, string | number | null | undefined>;
const text = (v: Snapshot[string]) => (typeof v === "string" ? v : "");

export default async function EditOrderDetailsPage({
  params,
}: {
  params: Promise<{ slug: string; orderId: string }>;
}) {
  const { slug, orderId } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "orders.manage")) return <NoAccess />;
  if (!uuidSchema.safeParse(orderId).success) notFound();
  const supabase = await createClient();
  const [{ data: order }, { data: invoice }, { data: zones }] = await Promise.all([
    supabase
      .from("orders")
      .select(
        "id, order_number, order_status, currency, discount_total, customer_snapshot, delivery_zone_id, delivery_snapshot, delivery_address_snapshot, customer_note",
      )
      .eq("tenant_id", tenant.id)
      .eq("id", orderId)
      .maybeSingle(),
    supabase
      .from("sales_invoices")
      .select("invoice_number")
      .eq("tenant_id", tenant.id)
      .eq("order_id", orderId)
      .maybeSingle(),
    supabase
      .from("delivery_zones")
      .select("id, name, method, fee, free_over, is_default")
      .eq("tenant_id", tenant.id)
      .eq("active", true)
      .order("name"),
  ]);
  if (!order) notFound();
  const blocked = invoice
    ? "This order has an invoice, so its details can no longer be changed."
    : !(EDITABLE_ORDER_STATUSES as readonly string[]).includes(order.order_status)
      ? "Details can only be changed before the order is ready to ship."
      : tenant.status !== "active"
        ? "This workspace is not active, so orders cannot be changed."
        : null;
  const customer = (order.customer_snapshot ?? {}) as Snapshot;
  const delivery = (order.delivery_snapshot ?? {}) as Snapshot;
  const address = (order.delivery_address_snapshot ?? {}) as Snapshot;

  return (
    <>
      <Link
        href={`/t/${tenant.slug}/orders/${order.id}`}
        className="text-sm text-accent hover:underline"
      >
        ← {order.order_number}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Change details</h1>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>{order.order_number}</CardTitle>
          <CardDescription>
            These changes apply to this order only. The saved customer keeps their own name and
            phone number, and the order stays under that customer.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {blocked ? (
            <p className="text-sm text-muted-foreground" data-testid="edit-blocked">
              {blocked}
            </p>
          ) : (
            <EditDetailsForm
              slug={tenant.slug}
              orderId={order.id}
              currency={order.currency}
              currentZone={text(delivery.name) || null}
              zones={(zones ?? []).filter((z) => z.id !== order.delivery_zone_id)}
              values={{
                name: text(customer.name),
                phone: text(customer.phone),
                line1: text(address.line1),
                line2: text(address.line2),
                city: text(address.city),
                instructions: text(address.instructions),
                note: order.customer_note ?? "",
                discount: order.discount_total,
              }}
            />
          )}
        </CardContent>
      </Card>
    </>
  );
}
