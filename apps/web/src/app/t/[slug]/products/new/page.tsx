import type { Metadata } from "next";
import Link from "next/link";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { NoAccess } from "@/components/no-access";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ProductForm } from "../forms";

export const metadata: Metadata = { title: "Add product" };

export default async function NewProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!can(role, "commerce.manage")) return <NoAccess />;
  const supabase = await createClient();
  const [{ data: store }, { data: categories }] = await Promise.all([
    supabase.from("stores").select("currency").eq("tenant_id", tenant.id).maybeSingle(),
    supabase.from("product_categories").select("id, name").eq("tenant_id", tenant.id).order("name"),
  ]);
  return (
    <>
      <Link href={`/t/${tenant.slug}/products`} className="text-sm text-accent hover:underline">
        ← Products
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Add product</h1>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          <ProductForm
            slug={tenant.slug}
            currency={store?.currency ?? "LKR"}
            categories={categories ?? []}
          />
        </CardContent>
      </Card>
    </>
  );
}
