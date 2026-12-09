"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { productSchema, stockAdjustmentSchema, variantSchema } from "@helixa/core/commerce";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { formString, validationFailure } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;
const fail = (code: string | undefined): State => ({ ok: false, error: safeErrorMessage(code) });
const BAD: State = { ok: false, error: "Please check the details." };

export async function saveProductAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const rawId = formString(formData, "productId");
  const id = rawId ? uuidSchema.safeParse(rawId) : null;
  if (id && !id.success) return BAD;
  const parsed = productSchema.safeParse({
    name: formString(formData, "name"),
    description: formString(formData, "description"),
    sku: formString(formData, "sku"),
    price: formString(formData, "price"),
    costPrice: formString(formData, "costPrice"),
    compareAtPrice: formString(formData, "compareAtPrice"),
    categoryId: formString(formData, "categoryId"),
    status: formString(formData, "status"),
    featured: formData.get("featured") === "on",
    trackInventory: formData.get("trackInventory") === "on",
    lowStockThreshold: formString(formData, "lowStockThreshold") || "0",
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_product", {
    p_tenant: auth.ctx.tenant.id,
    // null creates a product; the generated types do not model nullable arguments.
    p_product: (id?.data ?? null) as unknown as string,
    p_data: {
      name: v.name,
      description: v.description,
      sku: v.sku,
      price: v.price,
      cost_price: v.costPrice === null ? "" : String(v.costPrice),
      compare_at_price: v.compareAtPrice === null ? "" : String(v.compareAtPrice),
      category_id: v.categoryId,
      status: v.status,
      featured: v.featured,
      track_inventory: v.trackInventory,
      low_stock_threshold: v.lowStockThreshold,
    },
  });
  if (error) return fail(error.code);
  const base = `/t/${auth.ctx.tenant.slug}/products`;
  revalidatePath(base);
  if (!id) redirect(`${base}/${data}`);
  revalidatePath(`${base}/${id.data}`);
  return { ok: true, message: "Product saved." };
}

export async function saveVariantAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const product = uuidSchema.safeParse(formString(formData, "productId"));
  const rawId = formString(formData, "variantId");
  const id = rawId ? uuidSchema.safeParse(rawId) : null;
  if (!product.success || (id && !id.success)) return BAD;
  const parsed = variantSchema.safeParse({
    name: formString(formData, "name"),
    sku: formString(formData, "sku"),
    priceOverride: formString(formData, "priceOverride"),
    active: id ? formData.get("active") === "on" : true,
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_product_variant", {
    p_tenant: auth.ctx.tenant.id,
    p_product: product.data,
    p_variant: (id?.data ?? null) as unknown as string,
    p_data: {
      name: v.name,
      sku: v.sku,
      price_override: v.priceOverride === null ? "" : String(v.priceOverride),
      active: v.active,
    },
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products`);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products/${product.data}`);
  return { ok: true, message: id ? "Option saved." : "Option added." };
}

export async function adjustStockAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const inventory = uuidSchema.safeParse(formString(formData, "inventoryId"));
  const product = uuidSchema.safeParse(formString(formData, "productId"));
  if (!inventory.success || !product.success) return BAD;
  const parsed = stockAdjustmentSchema.safeParse({
    kind: formString(formData, "kind"),
    quantity: formString(formData, "quantity"),
    reason: formString(formData, "reason"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("adjust_stock", {
    p_tenant: auth.ctx.tenant.id,
    p_inventory: inventory.data,
    p_kind: parsed.data.kind,
    p_quantity: parsed.data.quantity,
    p_reason: parsed.data.reason,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products`);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products/${product.data}`);
  return { ok: true, message: "Stock updated." };
}

export async function saveCategoryAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const name = z.string().trim().min(1).max(60).safeParse(formString(formData, "name"));
  if (!name.success) return { ok: false, error: "Enter a category name (up to 60 characters)." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_product_category", {
    p_tenant: auth.ctx.tenant.id,
    p_category: null as unknown as string,
    p_name: name.data,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products`);
  return { ok: true, message: "Category added." };
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** The real type of an image, from its first bytes; the file name is not trusted. */
function imageKind(b: Uint8Array): { ext: "jpg" | "png" | "webp"; mime: string } | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
    return { ext: "png", mime: "image/png" };
  const ascii = (from: number) => String.fromCharCode(...b.slice(from, from + 4));
  if (ascii(0) === "RIFF" && ascii(8) === "WEBP") return { ext: "webp", mime: "image/webp" };
  return null;
}

export async function addProductImageAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const product = uuidSchema.safeParse(formString(formData, "productId"));
  if (!product.success) return BAD;
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: "Choose a picture to upload." };
  }
  if (file.size > MAX_IMAGE_BYTES) return { ok: false, error: "Pictures can be at most 5 MB." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = imageKind(bytes);
  if (!kind) return { ok: false, error: "Use a JPEG, PNG or WebP picture." };

  const tenantId = auth.ctx.tenant.id;
  const supabase = await createClient();
  const { data: exists } = await supabase
    .from("products")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("id", product.data)
    .maybeSingle();
  if (!exists) return BAD;
  const path = `${tenantId}/${product.data}/${randomUUID()}.${kind.ext}`;
  // Uploaded with the user's session: the storage policy only allows an owner
  // or admin to write under their own workspace's folder.
  const { error: upErr } = await supabase.storage
    .from("product-images")
    .upload(path, bytes, { contentType: kind.mime, upsert: false });
  if (upErr) return { ok: false, error: "The picture could not be uploaded. Please try again." };
  const { error } = await supabase.rpc("add_product_image", {
    p_tenant: tenantId,
    p_product: product.data,
    p_path: path,
    p_alt: formString(formData, "alt").trim().slice(0, 200),
  });
  if (error) {
    await supabase.storage.from("product-images").remove([path]);
    return {
      ok: false,
      error:
        error.message === "Too many images."
          ? "A product can have up to 8 pictures."
          : safeErrorMessage(error.code),
    };
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products/${product.data}`);
  return { ok: true, message: "Picture added." };
}

export async function removeProductImageAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const image = uuidSchema.safeParse(formString(formData, "imageId"));
  const product = uuidSchema.safeParse(formString(formData, "productId"));
  if (!image.success || !product.success) return BAD;
  const supabase = await createClient();
  const { data: path, error } = await supabase.rpc("remove_product_image", {
    p_tenant: auth.ctx.tenant.id,
    p_image: image.data,
  });
  if (error) return fail(error.code);
  // The row is gone; a file that could not be deleted is only unused storage.
  if (path) await supabase.storage.from("product-images").remove([path]);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products/${product.data}`);
  return { ok: true, message: "Picture removed." };
}

/**
 * Delete a product permanently. The database refuses while stock is reserved
 * or an open order contains it (archive instead); past orders keep their item
 * snapshots. The pictures' files are removed afterwards.
 */
export async function deleteProductAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const product = uuidSchema.safeParse(formString(formData, "productId"));
  if (!product.success) return BAD;
  if (formString(formData, "confirm") !== "delete") {
    return { ok: false, error: "Confirm that the product should be deleted." };
  }
  const supabase = await createClient();
  const { data: paths, error } = await supabase.rpc("delete_product", {
    p_tenant: auth.ctx.tenant.id,
    p_product: product.data,
  });
  if (error) return fail(error.code);
  // The rows are gone; a file that could not be deleted is only unused storage.
  if (paths && paths.length > 0) await supabase.storage.from("product-images").remove(paths);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products`);
  redirect(`/t/${auth.ctx.tenant.slug}/products?deleted=1`);
}
