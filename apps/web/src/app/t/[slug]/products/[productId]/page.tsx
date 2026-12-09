import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatMoney, STOCK_MOVEMENT_LABELS } from "@helixa/core/commerce";
import { can } from "@helixa/core/rbac";
import { uuidSchema } from "@helixa/core/schemas";
import { getTenantContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import {
  DeleteProductForm,
  ProductForm,
  ProductImageForm,
  RemoveImageForm,
  StockForm,
  VariantForm,
} from "../forms";

export const metadata: Metadata = { title: "Product" };

export default async function ProductPage({
  params,
}: {
  params: Promise<{ slug: string; productId: string }>;
}) {
  const { slug, productId } = await params;
  const { tenant, role } = await getTenantContext(slug);
  if (!uuidSchema.safeParse(productId).success) notFound();
  const canManage = can(role, "commerce.manage") && tenant.status === "active";
  const supabase = await createClient();
  const [{ data: product }, { data: store }, { data: categories }] = await Promise.all([
    supabase
      .from("products")
      .select(
        "id, name, description, sku, price, cost_price, compare_at_price, category_id, status, featured, track_inventory, low_stock_threshold, product_variants (id, name, sku, price_override, active, position), inventory (id, variant_id, on_hand, reserved), product_images (id, storage_path, alt, position)",
      )
      .eq("tenant_id", tenant.id)
      .eq("id", productId)
      .maybeSingle(),
    supabase.from("stores").select("currency").eq("tenant_id", tenant.id).maybeSingle(),
    supabase.from("product_categories").select("id, name").eq("tenant_id", tenant.id).order("name"),
  ]);
  if (!product) notFound();
  const currency = store?.currency ?? "LKR";
  const images = [...product.product_images]
    .sort((a, b) => a.position - b.position)
    .map((i) => ({
      ...i,
      url: supabase.storage.from("product-images").getPublicUrl(i.storage_path).data.publicUrl,
    }));
  const variants = [...product.product_variants].sort((a, b) => a.position - b.position);
  const variantName = new Map(variants.map((v) => [v.id, v.name]));
  const stockRows = product.inventory
    .map((i) => ({
      ...i,
      label: i.variant_id ? (variantName.get(i.variant_id) ?? "Option") : product.name,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const { data: movements } = await supabase
    .from("inventory_movements")
    .select("id, inventory_id, kind, delta_on_hand, delta_reserved, reason, created_at")
    .eq("tenant_id", tenant.id)
    .in(
      "inventory_id",
      stockRows.map((s) => s.id),
    )
    .order("created_at", { ascending: false })
    .limit(30);
  const stockLabel = new Map(stockRows.map((s) => [s.id, s.label]));

  return (
    <>
      <Link href={`/t/${tenant.slug}/products`} className="text-sm text-accent hover:underline">
        ← Products
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight" data-testid="product-name">
        {product.name}
      </h1>
      <p className="text-sm text-muted-foreground">{formatMoney(product.price, currency)}</p>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          {canManage ? (
            <ProductForm
              slug={tenant.slug}
              currency={currency}
              categories={categories ?? []}
              product={product}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {product.description || "No description."} Only an owner or admin can change products.
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Pictures</CardTitle>
          <CardDescription>
            Up to 8. Anyone who has a picture’s link can open it, so upload only pictures meant for
            customers.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {images.length === 0 ? (
            <p className="text-sm text-muted-foreground">No pictures yet.</p>
          ) : (
            <ul className="flex flex-wrap gap-4" data-testid="product-images">
              {images.map((i) => (
                <li key={i.id} className="space-y-2" data-testid="product-image">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={i.url}
                    alt={i.alt || product.name}
                    width={128}
                    height={128}
                    loading="lazy"
                    className="size-32 rounded-md border border-border object-cover"
                  />
                  {canManage ? (
                    <RemoveImageForm slug={tenant.slug} productId={product.id} imageId={i.id} />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {canManage && images.length < 8 ? (
            <div className="border-t border-border pt-4">
              <ProductImageForm slug={tenant.slug} productId={product.id} />
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Options</CardTitle>
          <CardDescription>
            Sizes, colours or any other choice. Each option has its own stock, and can have its own
            price.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {variants.length === 0 ? (
            <p className="text-sm text-muted-foreground">This product has no options.</p>
          ) : canManage ? (
            variants.map((v) => (
              <VariantForm key={v.id} slug={tenant.slug} productId={product.id} variant={v} />
            ))
          ) : (
            <ul className="space-y-1 text-sm" data-testid="variants">
              {variants.map((v) => (
                <li key={v.id}>
                  {v.name} · {formatMoney(v.price_override ?? product.price, currency)}
                  {v.active ? "" : " · not available"}
                </li>
              ))}
            </ul>
          )}
          {canManage ? (
            <div className="border-t border-border pt-4">
              <VariantForm slug={tenant.slug} productId={product.id} />
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Stock</CardTitle>
          <CardDescription>
            {product.track_inventory
              ? "Orders reserve stock when they are placed and take it off the count when they are shipped."
              : "Stock is not tracked for this product, so orders are never refused for lack of stock."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Table data-testid="stock">
            <THead>
              <TR>
                <TH>Item</TH>
                <TH>In stock</TH>
                <TH>Reserved</TH>
                <TH>Available</TH>
                {canManage ? <TH>Change</TH> : null}
              </TR>
            </THead>
            <TBody>
              {stockRows.map((s) => {
                const available = s.on_hand - s.reserved;
                return (
                  <TR key={s.id} data-testid="stock-row">
                    <TD>{s.label}</TD>
                    <TD data-testid="on-hand">{s.on_hand}</TD>
                    <TD>{s.reserved}</TD>
                    <TD>
                      <span className="flex items-center gap-2">
                        <span data-testid="available">{available}</span>
                        {product.track_inventory && available <= product.low_stock_threshold ? (
                          <Badge variant={available <= 0 ? "danger" : "warning"}>
                            {available <= 0 ? "Out of stock" : "Low"}
                          </Badge>
                        ) : null}
                      </span>
                    </TD>
                    {canManage ? (
                      <TD>
                        <StockForm
                          slug={tenant.slug}
                          productId={product.id}
                          inventoryId={s.id}
                          label={s.label}
                        />
                      </TD>
                    ) : null}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Stock history</CardTitle>
          <CardDescription>The last 30 changes.</CardDescription>
        </CardHeader>
        <CardContent>
          {(movements ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No stock changes yet.</p>
          ) : (
            <Table data-testid="movements">
              <THead>
                <TR>
                  <TH>When</TH>
                  <TH>Item</TH>
                  <TH>What</TH>
                  <TH>In stock</TH>
                  <TH>Reserved</TH>
                  <TH>Reason</TH>
                </TR>
              </THead>
              <TBody>
                {(movements ?? []).map((m) => (
                  <TR key={m.id}>
                    <TD>{formatDateTime(m.created_at)}</TD>
                    <TD>{stockLabel.get(m.inventory_id) ?? "—"}</TD>
                    <TD>{STOCK_MOVEMENT_LABELS[m.kind] ?? m.kind}</TD>
                    <TD>{signed(m.delta_on_hand)}</TD>
                    <TD>{signed(m.delta_reserved)}</TD>
                    <TD>{m.reason ?? "—"}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {canManage ? (
        <Card className="mt-6 border-destructive/40">
          <CardHeader>
            <CardTitle>Delete product</CardTitle>
            <CardDescription>
              To stop selling it but keep it for reference, set its status to Archived instead. A
              product in open orders cannot be deleted.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DeleteProductForm
              slug={tenant.slug}
              productId={product.id}
              productName={product.name}
            />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}

const signed = (n: number) => (n > 0 ? `+${n}` : n === 0 ? "—" : String(n));
