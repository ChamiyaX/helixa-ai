import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { imageUrl, loadCatalog } from "../../load";
import { BuyBox, CartLink } from "../../storefront";

type Props = { params: Promise<{ slug: string; productId: string }> };

async function load(params: Props["params"]) {
  const { slug, productId } = await params;
  const catalog = await loadCatalog(slug);
  const product = catalog?.products.find((p) => p.id === productId) ?? null;
  return catalog && product ? { catalog, product } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const found = await load(params);
  return found
    ? {
        title: `${found.product.name} · ${found.catalog.store.name}`,
        description: found.product.description.slice(0, 160) || undefined,
      }
    : { title: "Not found" };
}

export default async function StoreProductPage({ params }: Props) {
  const found = await load(params);
  if (!found) notFound();
  const { store } = found.catalog;
  const product = found.product;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Link href={`/store/${store.slug}`} className="text-sm text-accent hover:underline">
          ← {store.name}
        </Link>
        <CartLink slug={store.slug} />
      </header>
      <div className="mt-6 grid gap-8 md:grid-cols-2">
        <div className="space-y-3" data-testid="product-pictures">
          {product.images.length ? (
            product.images.map((image, n) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={image.path}
                src={imageUrl(image.path)}
                alt={image.alt || product.name}
                loading={n === 0 ? "eager" : "lazy"}
                className="w-full rounded-lg border border-border object-cover"
              />
            ))
          ) : (
            <p className="rounded-lg border border-border px-4 py-10 text-center text-sm text-muted-foreground">
              No picture yet.
            </p>
          )}
        </div>
        <div className="flex flex-col">
          <h1 className="text-2xl font-semibold tracking-tight" data-testid="product-title">
            {product.name}
          </h1>
          {product.category ? (
            <p className="text-sm text-muted-foreground">
              <Link
                href={`/store/${store.slug}?category=${encodeURIComponent(product.category)}`}
                className="hover:underline"
              >
                {product.category}
              </Link>
            </p>
          ) : null}
          <BuyBox
            slug={store.slug}
            currency={store.currency}
            product={product}
            canOrder={store.cod_enabled}
          />
          {!store.cod_enabled ? (
            <p className="mt-3 text-sm text-muted-foreground">
              This shop is not taking orders online right now. Please contact them directly.
            </p>
          ) : null}
          {product.description ? (
            <p
              className="mt-6 whitespace-pre-line text-sm leading-relaxed"
              data-testid="product-description"
            >
              {product.description}
            </p>
          ) : null}
        </div>
      </div>
    </>
  );
}
