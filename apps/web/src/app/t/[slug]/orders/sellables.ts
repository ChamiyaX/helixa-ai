import type { createClient } from "@/lib/supabase/server";
import type { Sellable } from "./forms";

/** Everything that can be put on an order: active products, one entry per option. */
export async function loadSellables(
  supabase: Awaited<ReturnType<typeof createClient>>,
  tenantId: string,
): Promise<Sellable[]> {
  const { data: products, error } = await supabase
    .from("products")
    .select(
      "id, name, price, track_inventory, product_variants (id, name, price_override, active, position), inventory (variant_id, on_hand, reserved)",
    )
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .order("name")
    .limit(500);
  if (error) throw new Error("Failed to load products.");

  const sellables: Sellable[] = [];
  for (const p of products ?? []) {
    const stock = (variantId: string | null) => {
      if (!p.track_inventory) return null;
      const row = p.inventory.find((i) => i.variant_id === variantId);
      return row ? row.on_hand - row.reserved : 0;
    };
    const variants = p.product_variants
      .filter((v) => v.active)
      .sort((a, b) => a.position - b.position);
    if (variants.length === 0) {
      sellables.push({
        key: p.id,
        productId: p.id,
        variantId: null,
        label: p.name,
        price: p.price,
        available: stock(null),
      });
    }
    for (const v of variants) {
      sellables.push({
        key: `${p.id}:${v.id}`,
        productId: p.id,
        variantId: v.id,
        label: `${p.name} (${v.name})`,
        price: v.price_override ?? p.price,
        available: stock(v.id),
      });
    }
  }
  return sellables;
}
