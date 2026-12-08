import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadCatalog } from "../load";
import { Checkout } from "./checkout";

export const metadata: Metadata = { title: "Checkout" };

export default async function CheckoutPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const catalog = await loadCatalog(slug);
  if (!catalog) notFound();
  const { store, products, zones } = catalog;

  return (
    <>
      <Link href={`/store/${store.slug}`} className="text-sm text-accent hover:underline">
        ← {store.name}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Your order</h1>
      {store.cod_enabled ? (
        <Checkout
          slug={store.slug}
          storeName={store.name}
          currency={store.currency}
          zones={zones}
          names={Object.fromEntries(
            products.flatMap((p) => [
              [`${p.id}:`, p.name],
              ...p.options.map((o) => [`${p.id}:${o.id}`, `${p.name} (${o.name})`]),
            ]),
          )}
          // Made once per page view: pressing the button twice cannot create two orders.
          idempotencyKey={randomUUID()}
        />
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">
          This shop is not taking orders online right now. Please contact them directly.
        </p>
      )}
    </>
  );
}
