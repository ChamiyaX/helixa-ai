import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { imageUrl, loadCatalog } from "./load";
import { CartLink, ProductCard } from "./storefront";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const catalog = await loadCatalog((await params).slug);
  return catalog
    ? { title: catalog.store.name, description: catalog.store.description || undefined }
    : { title: "Store not found" };
}

export default async function StorePage({ params }: Props) {
  const { slug } = await params;
  const catalog = await loadCatalog(slug);
  if (!catalog) notFound();
  const { store, products } = catalog;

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
      {products.length === 0 ? (
        <p className="mt-10 text-sm text-muted-foreground">There is nothing for sale yet.</p>
      ) : (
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
