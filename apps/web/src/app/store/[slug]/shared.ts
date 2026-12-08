import type { StoreCartLine } from "@helixa/core/commerce";

/** The shape public.store_catalog returns. */
export type Catalog = {
  store: {
    slug: string;
    name: string;
    description: string;
    currency: string;
    contact_phone: string | null;
    contact_email: string | null;
    cod_enabled: boolean;
  };
  products: CatalogProduct[];
  zones: CatalogZone[];
};
export type CatalogProduct = {
  id: string;
  name: string;
  description: string;
  price: number;
  compare_at_price: number | null;
  featured: boolean;
  category: string | null;
  images: { path: string; alt: string }[];
  /** null: stock is not tracked. Capped at 20 by the database. */
  available: number | null;
  options: { id: string; name: string; price: number; available: number | null }[];
};
export type CatalogZone = {
  id: string;
  name: string;
  method: string;
  fee: number;
  free_over: number | null;
  eta: string | null;
  is_default: boolean;
};

/** The shape app.quote_order returns. */
export type Quote =
  | {
      ok: true;
      currency: string;
      lines: {
        product_id: string;
        variant_id: string | null;
        name: string;
        variant: string | null;
        unit_price: number;
        quantity: number;
        line_total: number;
      }[];
      subtotal: number;
      delivery: { name: string; method: string; fee: number; eta: string | null } | null;
      total: number;
    }
  | { ok: false; code: string; product?: string; available?: number; options?: string[] };

export type CartLine = StoreCartLine;
export const lineKey = (l: { product_id: string; variant_id: string | null }) =>
  `${l.product_id}:${l.variant_id ?? ""}`;

/** A sentence for each reason the database can refuse a cart or an order. */
export function refusalMessage(q: { code: string; product?: string; available?: number }): string {
  switch (q.code) {
    case "closed":
      return "This store is not taking orders right now.";
    case "cod_off":
      return "This store is not taking orders online right now. Please contact the shop.";
    case "empty":
      return "Your cart is empty.";
    case "quantity":
      return "You can order up to 20 of an item, and up to 20 different items.";
    case "unavailable":
      return q.product
        ? `${q.product} is no longer available in that option. Please remove it from your cart.`
        : "One of the items is no longer available. Please remove it from your cart.";
    case "choose_option":
      return `Please choose an option for ${q.product ?? "one of the items"}.`;
    case "stock":
      return q.available && q.available > 0
        ? `Only ${q.available} of ${q.product ?? "one item"} left. Please lower the quantity.`
        : `${q.product ?? "One of the items"} is out of stock. Please remove it from your cart.`;
    case "zone_required":
    case "zone_unknown":
      return "Please choose a delivery area.";
    case "address_required":
      return "Please enter the delivery address.";
    case "details":
      return "Please check your name and phone number.";
    case "too_many_open":
      return "You already have orders waiting to be confirmed. Please wait for the shop to confirm them.";
    case "busy":
      return "This store cannot take more online orders right now. Please try later or contact the shop.";
    default:
      return "Something went wrong. Please try again.";
  }
}

/** Category names used by the products of a catalog, in alphabetical order. */
export function catalogCategories(products: CatalogProduct[]): string[] {
  return [...new Set(products.map((p) => p.category).filter((c): c is string => !!c))].sort(
    (a, b) => a.localeCompare(b),
  );
}

/**
 * Products matching what a shopper typed and the category they chose. Every
 * word typed must appear in the name, description, category or an option name.
 */
export function filterProducts(
  products: CatalogProduct[],
  query: string,
  category: string,
): CatalogProduct[] {
  const words = query.toLowerCase().trim().slice(0, 60).split(/\s+/).filter(Boolean);
  return products.filter((p) => {
    if (category && p.category !== category) return false;
    if (!words.length) return true;
    const text = [p.name, p.description, p.category ?? "", ...p.options.map((o) => o.name)]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
