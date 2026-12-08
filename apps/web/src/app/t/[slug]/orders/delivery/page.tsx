import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DeliveryZoneForm } from "../forms";

export const metadata: Metadata = { title: "Delivery areas" };

export default async function DeliveryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "commerce.manage")) return <NoAccess />;
  const supabase = await createClient();
  const [{ data: zones, error }, { data: store }] = await Promise.all([
    supabase
      .from("delivery_zones")
      .select("id, name, method, fee, free_over, eta_text, active, is_default")
      .eq("tenant_id", tenant.id)
      .order("name"),
    supabase.from("stores").select("currency").eq("tenant_id", tenant.id).maybeSingle(),
  ]);
  if (error) throw new Error("Failed to load delivery areas.");
  const currency = store?.currency ?? "LKR";

  return (
    <>
      <Link href={`/t/${tenant.slug}/orders`} className="text-sm text-accent hover:underline">
        ← Orders
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Delivery areas</h1>
      <p className="text-sm text-muted-foreground">
        Where you deliver and what it costs. The fee is added to each order automatically; orders
        already placed keep the fee they had.
      </p>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Your areas</CardTitle>
          <CardDescription>
            The default area is used when an order does not name one. With no areas, orders have no
            delivery fee.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {(zones ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No delivery areas yet.</p>
          ) : (
            (zones ?? []).map((z) => (
              <DeliveryZoneForm key={z.id} slug={tenant.slug} currency={currency} zone={z} />
            ))
          )}
          <div className="border-t border-border pt-6">
            <DeliveryZoneForm slug={tenant.slug} currency={currency} />
          </div>
        </CardContent>
      </Card>
    </>
  );
}
