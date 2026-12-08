"use client";

import { useState } from "react";
import Link from "next/link";
import { formatMoney } from "@helixa/core/commerce";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/form-controls";
import { setLine, useCart } from "./cart";
import type { CatalogProduct } from "./shared";

export type ShownProduct = CatalogProduct & { imageUrl: string | null; imageAlt: string };

export function CartLink({ slug }: { slug: string }) {
  const cart = useCart(slug);
  const count = (cart ?? []).reduce((n, l) => n + l.quantity, 0);
  return (
    <Link
      href={`/store/${slug}/checkout`}
      className={buttonVariants({ variant: count ? "default" : "outline" })}
      data-testid="cart-link"
    >
      Cart ({count})
    </Link>
  );
}

/** Price, option choice and the add-to-cart button for one product. */
export function BuyBox({
  slug,
  currency,
  product,
  canOrder,
}: {
  slug: string;
  currency: string;
  product: CatalogProduct;
  canOrder: boolean;
}) {
  const [optionId, setOptionId] = useState(product.options[0]?.id ?? "");
  const [added, setAdded] = useState(false);
  const option = product.options.find((o) => o.id === optionId) ?? null;
  const price = option?.price ?? product.price;
  const available = product.options.length ? (option?.available ?? null) : product.available;
  const soldOut = available !== null && available <= 0;

  return (
    <>
      <p className="mt-2 text-lg font-semibold tabular-nums" data-testid="store-price">
        {formatMoney(price, currency)}
        {product.compare_at_price && product.compare_at_price > price ? (
          <span className="ml-2 text-sm font-normal text-muted-foreground line-through">
            {formatMoney(product.compare_at_price, currency)}
          </span>
        ) : null}
      </p>
      <div className="mt-auto space-y-2 pt-3">
        {product.options.length ? (
          <Select
            aria-label={`Option for ${product.name}`}
            value={optionId}
            onChange={(e) => {
              setOptionId(e.target.value);
              setAdded(false);
            }}
          >
            {product.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
                {o.available !== null && o.available <= 0 ? " (sold out)" : ""}
              </option>
            ))}
          </Select>
        ) : null}
        {soldOut ? (
          <p className="text-sm text-muted-foreground">Sold out</p>
        ) : canOrder ? (
          <Button
            className="w-full"
            onClick={() => {
              setLine(
                slug,
                { product_id: product.id, variant_id: option?.id ?? null, quantity: 1 },
                "add",
              );
              setAdded(true);
            }}
          >
            {added ? "Added. Add another" : "Add to cart"}
          </Button>
        ) : null}
        {!soldOut && available !== null && available <= 5 ? (
          <p className="text-xs text-muted-foreground">Only {available} left</p>
        ) : null}
      </div>
    </>
  );
}

export function ProductCard({
  slug,
  currency,
  product,
  canOrder,
}: {
  slug: string;
  currency: string;
  product: ShownProduct;
  canOrder: boolean;
}) {
  const href = `/store/${slug}/p/${product.id}`;
  return (
    <li
      className="flex flex-col rounded-lg border border-border bg-card p-4"
      data-testid="store-product"
    >
      {product.imageUrl ? (
        <Link href={href} tabIndex={-1} aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={product.imageUrl}
            alt=""
            loading="lazy"
            className="mb-3 aspect-square w-full rounded-md object-cover"
          />
        </Link>
      ) : null}
      <h2 className="font-medium">
        <Link href={href} className="hover:underline" data-testid="store-product-link">
          {product.name}
        </Link>
      </h2>
      {product.category ? (
        <p className="text-xs text-muted-foreground">{product.category}</p>
      ) : null}
      {product.description ? (
        <p className="mt-1 line-clamp-3 text-sm text-muted-foreground">{product.description}</p>
      ) : null}
      <BuyBox slug={slug} currency={currency} product={product} canOrder={canOrder} />
    </li>
  );
}
