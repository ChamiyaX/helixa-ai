import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { NewOrderForm, type Sellable } from "../forms";

export const metadata: Metadata = { title: "New order" };

export default async function NewOrderPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "orders.manage")) return <NoAccess />;
  const supabase = await createClient();
  const [{ data: products, error }, { data: zones }, { data: store }] = await Promise.all([
    supabase
      .from("products")
      .select(
        "id, name, price, track_inventory, product_variants (id, name, price_override, active, position), inventory (variant_id, on_hand, reserved)",
      )
      .eq("tenant_id", tenant.id)
      .eq("status", "active")
      .order("name")
      .limit(500),
    supabase
      .from("delivery_zones")
      .select("id, name, method, fee, free_over, is_default")
      .eq("tenant_id", tenant.id)
      .eq("active", true)
      .order("name"),
    supabase.from("stores").select("currency").eq("tenant_id", tenant.id).maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load products.");

  const sellables: Sellable[] = [];
  for (const p of products ?? []) {
    const stock = (variantId: string | null) => {
      if (!p.track_inventory) return null;
      const row = p.inventory.find((i) => i.variant_id === variantId);
      return row ? row.on_hand - row.reserved : 0;
    };
    const variants = p.product_variants
      .filter((v) => v.active)
      .sort((a, b) => a.position - b.position);
    if (variants.length === 0) {
      sellables.push({
        key: p.id,
        productId: p.id,
        variantId: null,
        label: p.name,
        price: p.price,
        available: stock(null),
      });
    }
    for (const v of variants) {
      sellables.push({
        key: `${p.id}:${v.id}`,
        productId: p.id,
        variantId: v.id,
        label: `${p.name} (${v.name})`,
        price: v.price_override ?? p.price,
        available: stock(v.id),
      });
    }
  }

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
