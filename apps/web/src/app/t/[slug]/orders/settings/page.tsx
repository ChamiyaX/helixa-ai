import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StoreSettingsForm } from "../forms";

export const metadata: Metadata = { title: "Store details" };

export default async function StoreSettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "commerce.manage")) return <NoAccess />;
  const supabase = await createClient();
  const { data: store, error } = await supabase
    .from("stores")
    .select("name, description, contact_phone, contact_email, currency, order_prefix, cod_enabled")
    .eq("tenant_id", tenant.id)
    .maybeSingle();
  if (error) throw new Error("Failed to load store details.");

  return (
    <>
      <Link href={`/t/${tenant.slug}/orders`} className="text-sm text-accent hover:underline">
        ← Orders
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Store details</h1>
      <p className="text-sm text-muted-foreground">
        How your business appears on orders, and how orders are numbered and paid.
      </p>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Business</CardTitle>
          <CardDescription>
            There is no public online store yet; these details are used for orders taken by your
            team and by the assistant.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {tenant.status === "active" ? (
            <StoreSettingsForm
              slug={tenant.slug}
              store={
                store ?? {
                  name: tenant.name,
                  description: "",
                  contact_phone: null,
                  contact_email: null,
                  currency: "LKR",
                  order_prefix: "ORD",
                  cod_enabled: true,
                }
              }
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              This workspace is not active, so store details cannot be changed.
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}
