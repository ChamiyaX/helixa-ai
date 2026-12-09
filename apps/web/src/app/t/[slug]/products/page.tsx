import type { Metadata } from "next";
import Link from "next/link";
import { formatMoney, PRODUCT_STATUS_LABELS } from "@helixa/core/commerce";
import { can } from "@helixa/core/rbac";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge, EmptyState } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { CategoryForm } from "./forms";

export const metadata: Metadata = { title: "Products" };

const STATUS_BADGE: Record<string, "success" | "neutral" | "warning"> = {
  active: "success",
  draft: "warning",
  archived: "neutral",
};

export default async function ProductsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ deleted?: string }>;
}) {
  const { slug } = await params;
  const { deleted } = await searchParams;
  const { tenant, role } = await getTenantContext(slug);
  const canManage = can(role, "commerce.manage") && tenant.status === "active";
  const supabase = await createClient();
  const [{ data: products, error }, { data: store }, { data: categories }] = await Promise.all([
    supabase
      .from("products")
      .select(
        "id, name, sku, price, status, track_inventory, low_stock_threshold, product_categories (name), product_variants (id), inventory (on_hand, reserved)",
      )
      .eq("tenant_id", tenant.id)
      .order("created_at", { ascending: false })
      .limit(500),
    supabase.from("stores").select("currency").eq("tenant_id", tenant.id).maybeSingle(),
    supabase.from("product_categories").select("id, name").eq("tenant_id", tenant.id).order("name"),
  ]);
  if (error) throw new Error("Failed to load products.");
  const currency = store?.currency ?? "LKR";

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Products</h1>
          <p className="text-sm text-muted-foreground">
            What you sell, its price and how much is in stock.
          </p>
        </div>
        {canManage ? (
          <Link
            href={`/t/${tenant.slug}/products/new`}
            className={buttonVariants()}
            data-testid="add-product"
          >
            Add product
          </Link>
        ) : null}
      </div>
      {deleted === "1" ? (
        <Alert variant="success" className="mt-4" data-testid="product-deleted">
          Product deleted.
        </Alert>
      ) : null}
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>All products</CardTitle>
          <CardDescription>
            Available = in stock minus what is reserved for open orders.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(products ?? []).length === 0 ? (
            <EmptyState
              title="No products yet"
              description={
                canManage
                  ? "Add your first product to start taking orders."
                  : "An owner or admin can add products."
              }
            />
          ) : (
            <Table data-testid="products">
              <THead>
                <TR>
                  <TH>Product</TH>
                  <TH>Category</TH>
                  <TH>Price</TH>
                  <TH>Available</TH>
                  <TH>Reserved</TH>
                  <TH>Status</TH>
                </TR>
              </THead>
              <TBody>
                {(products ?? []).map((p) => {
                  const onHand = p.inventory.reduce((n, i) => n + i.on_hand, 0);
                  const reserved = p.inventory.reduce((n, i) => n + i.reserved, 0);
                  const available = onHand - reserved;
                  return (
                    <TR key={p.id} data-testid="product-row">
                      <TD>
                        <Link
                          href={`/t/${tenant.slug}/products/${p.id}`}
                          className="font-medium text-accent hover:underline"
                        >
                          {p.name}
                        </Link>
                        <span className="block text-xs text-muted-foreground">
                          {[
                            p.sku,
                            p.product_variants.length
                              ? `${p.product_variants.length} options`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </TD>
                      <TD>{p.product_categories?.name ?? "—"}</TD>
                      <TD>{formatMoney(p.price, currency)}</TD>
                      <TD>
                        {p.track_inventory ? (
                          <span className="flex items-center gap-2">
                            {available}
                            {available <= 0 ? (
                              <Badge variant="danger">Out of stock</Badge>
                            ) : available <= p.low_stock_threshold ? (
                              <Badge variant="warning">Low</Badge>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Not tracked</span>
                        )}
                      </TD>
                      <TD>{p.track_inventory ? reserved : "—"}</TD>
                      <TD>
                        <Badge variant={STATUS_BADGE[p.status] ?? "neutral"}>
                          {PRODUCT_STATUS_LABELS[p.status as keyof typeof PRODUCT_STATUS_LABELS] ??
                            p.status}
                        </Badge>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Categories</CardTitle>
          <CardDescription>Group products so they are easier to find.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {(categories ?? []).length ? (
            <ul className="flex flex-wrap gap-2" data-testid="categories">
              {(categories ?? []).map((c) => (
                <li key={c.id}>
                  <Badge variant="neutral">{c.name}</Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No categories yet.</p>
          )}
          {canManage ? <CategoryForm slug={tenant.slug} /> : null}
        </CardContent>
      </Card>
    </>
  );
}
