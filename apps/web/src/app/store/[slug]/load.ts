import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Catalog } from "./shared";

/** The published store behind this address, or null (unknown, unpublished or paused). */
export const loadCatalog = cache(async (slug: string): Promise<Catalog | null> => {
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("store_catalog", { p_slug: slug });
  if (error) throw new Error("Failed to load the store.");
  return (data as unknown as Catalog | null) ?? null;
});

export { imageUrl } from "@/lib/product-image";
