import { publicEnv } from "@/lib/env";

/** Public address of a product picture in the storage bucket. */
export function imageUrl(path: string): string {
  const safe = path.split("/").map(encodeURIComponent).join("/");
  return `${publicEnv.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/product-images/${safe}`;
}
