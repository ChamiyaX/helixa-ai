"use server";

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
