import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { NewOrderForm } from "../forms";
import { loadSellables } from "../sellables";

export const metadata: Metadata = { title: "New order" };

export default async function NewOrderPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "orders.manage")) return <NoAccess />;
  const supabase = await createClient();
  const [sellables, { data: zones }, { data: store }] = await Promise.all([
    loadSellables(supabase, tenant.id),
    supabase
      .from("delivery_zones")
      .select("id, name, method, fee, free_over, is_default")
      .eq("tenant_id", tenant.id)
      .eq("active", true)
      .order("name"),
    supabase.from("stores").select("currency").eq("tenant_id", tenant.id).maybeSingle(),
  ]);

  return (
    <>
      <Link href={`/t/${tenant.slug}/orders`} className="text-sm text-accent hover:underline">
        ← Orders
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">New order</h1>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Order details</CardTitle>
          <CardDescription>
            Prices, the delivery fee and the total are taken from your products and delivery areas
            when the order is saved. Stock is reserved straight away.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {sellables.length === 0 ? (
            <EmptyState
              title="No active products"
              description="Add a product and set it to Active before creating an order."
            />
          ) : (
            <NewOrderForm
              slug={tenant.slug}
              currency={store?.currency ?? "LKR"}
              sellables={sellables}
              zones={zones ?? []}
              idempotencyKey={randomUUID()}
            />
          )}
        </CardContent>
      </Card>
    </>
  );
}
