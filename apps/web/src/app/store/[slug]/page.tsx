import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/form-controls";
import { imageUrl, loadCatalog } from "./load";
import { catalogCategories, filterProducts } from "./shared";
import { CartLink, ProductCard } from "./storefront";

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ q?: string | string[]; category?: string | string[] }>;
};
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const catalog = await loadCatalog((await params).slug);
  return catalog
    ? { title: catalog.store.name, description: catalog.store.description || undefined }
    : { title: "Store not found" };
}

export default async function StorePage({ params, searchParams }: Props) {
  const { slug } = await params;
  const catalog = await loadCatalog(slug);
  if (!catalog) notFound();
  const { store } = catalog;
  const sp = await searchParams;
  const query = one(sp.q).trim().slice(0, 60);
  const categories = catalogCategories(catalog.products);
  const category = categories.includes(one(sp.category)) ? one(sp.category) : "";
  const products = filterProducts(catalog.products, query, category);
  const filtered = query !== "" || category !== "";

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight" data-testid="store-name">
            {store.name}
          </h1>
          {store.description ? (
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{store.description}</p>
          ) : null}
          {store.contact_phone || store.contact_email ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {[store.contact_phone, store.contact_email].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </div>
        <CartLink slug={store.slug} />
      </header>
      {!store.cod_enabled ? (
        <p
          className="mt-4 rounded-lg border border-border px-4 py-3 text-sm"
          data-testid="store-closed"
        >
          This shop is not taking orders online right now. Please contact them directly.
        </p>
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">Payment is cash on delivery.</p>
      )}
      {catalog.products.length > 1 ? (
        <form
          method="get"
          role="search"
          className="mt-6 flex flex-wrap items-center gap-2"
          data-testid="store-search"
        >
          <Input
            type="search"
            name="q"
            defaultValue={query}
            maxLength={60}
            placeholder="Search products"
            aria-label="Search products"
            className="w-full sm:w-72"
          />
          {categories.length ? (
            <Select name="category" defaultValue={category} aria-label="Category" className="w-48">
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          ) : null}
          <Button type="submit" variant="outline">
            Search
          </Button>
          {filtered ? (
            <Link href={`/store/${store.slug}`} className="text-sm text-accent hover:underline">
              Show everything
            </Link>
          ) : null}
        </form>
      ) : null}
      {filtered ? (
        <p className="mt-3 text-sm text-muted-foreground" data-testid="store-result-count">
          {products.length === 0
            ? "Nothing matches. Try another word."
            : `${products.length} of ${catalog.products.length} products`}
        </p>
      ) : null}
      {catalog.products.length === 0 ? (
        <p className="mt-10 text-sm text-muted-foreground">There is nothing for sale yet.</p>
      ) : products.length === 0 ? null : (
        <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="store-products">
          {products.map((p) => (
            <ProductCard
              key={p.id}
              slug={store.slug}
              currency={store.currency}
              canOrder={store.cod_enabled}
              product={{
                ...p,
                imageUrl: p.images[0] ? imageUrl(p.images[0].path) : null,
                imageAlt: p.images[0]?.alt || p.name,
              }}
            />
          ))}
        </ul>
      )}
    </>
  );
}
