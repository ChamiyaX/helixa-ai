"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  deliveryZoneSchema,
  manualOrderSchema,
  orderDetailsSchema,
  ORDER_STATUSES,
  phoneToE164,
  REFUND_METHODS,
  storeSettingsSchema,
  businessProfileSchema,
  SOCIAL_NETWORKS,
} from "@helixa/core/commerce";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { formString, validationFailure } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;
const fail = (code: string | undefined): State => ({ ok: false, error: safeErrorMessage(code) });
const BAD: State = { ok: false, error: "Please check the details." };
const nullArg = null as unknown as string;

/**
 * An order entered by staff. Only product IDs and quantities are sent: prices,
 * the delivery fee and the total are worked out by the database.
 */
export async function createOrderAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  let items: unknown;
  try {
    items = JSON.parse(formString(formData, "items") || "[]");
  } catch {
    return BAD;
  }
  const parsed = manualOrderSchema.safeParse({
    customerName: formString(formData, "customerName"),
    phone: formString(formData, "phone"),
    line1: formString(formData, "line1"),
    line2: formString(formData, "line2"),
    city: formString(formData, "city"),
    instructions: formString(formData, "instructions"),
    zoneId: formString(formData, "zoneId"),
    note: formString(formData, "note"),
    discount: formString(formData, "discount") || "0",
    items,
    idempotencyKey: formString(formData, "idempotencyKey"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const phone = v.phone ? phoneToE164(v.phone) : null;
  if (v.phone && !phone) {
    return {
      ok: false,
      error: "Please fix the highlighted fields.",
      fieldErrors: { phone: ["Enter a full phone number, e.g. 077 123 4567."] },
    };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_manual_order", {
    p_tenant: auth.ctx.tenant.id,
    p_customer: { name: v.customerName, phone: phone ?? "" },
    p_items: v.items,
    p_zone: v.zoneId || nullArg,
    p_address: { line1: v.line1, line2: v.line2, city: v.city, instructions: v.instructions },
    p_payment_method: "cod",
    p_note: v.note,
    p_discount: v.discount,
    p_idempotency_key: v.idempotencyKey,
  });
  if (error) return fail(error.code);
  const base = `/t/${auth.ctx.tenant.slug}`;
  revalidatePath(`${base}/orders`);
  revalidatePath(`${base}/products`);
  redirect(`${base}/orders/${data}`);
}

export async function setOrderStatusAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  const order = uuidSchema.safeParse(formString(formData, "orderId"));
  const status = z.enum(ORDER_STATUSES).safeParse(formString(formData, "status"));
  const reason = formString(formData, "reason").trim().slice(0, 300);
  if (!order.success || !status.success) return BAD;
  if (status.data === "cancelled" && !reason) {
    return { ok: false, error: "Say why the order is being cancelled." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_order_status", {
    p_tenant: auth.ctx.tenant.id,
    p_order: order.data,
    p_status: status.data,
    p_reason: reason || nullArg,
  });
  if (error) return fail(error.code);
  const base = `/t/${auth.ctx.tenant.slug}`;
  revalidatePath(`${base}/orders`);
  revalidatePath(`${base}/orders/${order.data}`);
  revalidatePath(`${base}/products`);
  return { ok: true, message: "Order updated." };
}

export async function recordPaymentAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  const order = uuidSchema.safeParse(formString(formData, "orderId"));
  const amount = z.coerce
    .number()
    .positive()
    .max(9_999_999_999)
    .safeParse(formString(formData, "amount"));
  const method = z
    .enum(["cod", "bank_transfer", "other"])
    .safeParse(formString(formData, "method"));
  if (!order.success || !method.success) return BAD;
  if (!amount.success) return { ok: false, error: "Enter the amount received." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("record_order_payment", {
    p_tenant: auth.ctx.tenant.id,
    p_order: order.data,
    p_amount: amount.data,
    p_method: method.data,
    p_note: formString(formData, "note").trim().slice(0, 300) || nullArg,
  });
  if (error) {
    return error.code === "HX055"
      ? { ok: false, error: "That is more than the balance due." }
      : fail(error.code);
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders`);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders/${order.data}`);
  return { ok: true, message: "Payment recorded." };
}

/** Corrections to the customer, delivery and discount of an order that has not been sent. */
export async function updateOrderDetailsAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  const order = uuidSchema.safeParse(formString(formData, "orderId"));
  if (!order.success) return BAD;
  const parsed = orderDetailsSchema.safeParse({
    customerName: formString(formData, "customerName"),
    phone: formString(formData, "phone"),
    line1: formString(formData, "line1"),
    line2: formString(formData, "line2"),
    city: formString(formData, "city"),
    instructions: formString(formData, "instructions"),
    zoneId: formString(formData, "zoneId"),
    note: formString(formData, "note"),
    discount: formString(formData, "discount") || "0",
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const phone = v.phone ? phoneToE164(v.phone) : null;
  if (v.phone && !phone) {
    return {
      ok: false,
      error: "Please fix the highlighted fields.",
      fieldErrors: { phone: ["Enter a full phone number, e.g. 077 123 4567."] },
    };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_order_details", {
    p_tenant: auth.ctx.tenant.id,
    p_order: order.data,
    p_data: {
      name: v.customerName,
      phone: phone ?? "",
      line1: v.line1,
      line2: v.line2,
      city: v.city,
      instructions: v.instructions,
      zone_id: v.zoneId,
      note: v.note,
      discount: v.discount.toFixed(2),
    },
  });
  if (error) return fail(error.code);
  const base = `/t/${auth.ctx.tenant.slug}`;
  revalidatePath(`${base}/orders`);
  revalidatePath(`${base}/orders/${order.data}`);
  redirect(`${base}/orders/${order.data}`);
}

const itemChangesSchema = z.object({
  changes: z
    .array(z.object({ item_id: uuidSchema, quantity: z.number().int().min(0).max(999) }))
    .max(50),
  add: z
    .array(
      z.object({
        product_id: uuidSchema,
        variant_id: uuidSchema.nullable(),
        quantity: z.number().int().min(1).max(999),
      }),
    )
    .max(50),
});

/** Changes to the items of an order that has not been sent. Prices come from the database. */
export async function updateOrderItemsAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  const order = uuidSchema.safeParse(formString(formData, "orderId"));
  let raw: unknown;
  try {
    raw = {
      changes: JSON.parse(formString(formData, "changes") || "[]"),
      add: JSON.parse(formString(formData, "add") || "[]"),
    };
  } catch {
    return BAD;
  }
  const parsed = itemChangesSchema.safeParse(raw);
  if (!order.success || !parsed.success) return BAD;
  if (parsed.data.changes.length + parsed.data.add.length === 0) {
    return { ok: false, error: "Nothing was changed." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("update_order_items", {
    p_tenant: auth.ctx.tenant.id,
    p_order: order.data,
    p_changes: parsed.data.changes,
    p_add: parsed.data.add,
  });
  if (error) return fail(error.code);
  const base = `/t/${auth.ctx.tenant.slug}`;
  revalidatePath(`${base}/orders`);
  revalidatePath(`${base}/orders/${order.data}`);
  revalidatePath(`${base}/products`);
  redirect(`${base}/orders/${order.data}`);
}

/**
 * Items that came back from a sent order. Quantities arrive as "qty:<item id>"
 * fields; the database checks them against what was sent.
 */
export async function recordReturnAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  const order = uuidSchema.safeParse(formString(formData, "orderId"));
  if (!order.success) return BAD;
  const reason = formString(formData, "reason").trim().slice(0, 300);
  const items: { order_item_id: string; quantity: number }[] = [];
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("qty:") || typeof value !== "string" || value.trim() === "") continue;
    const id = uuidSchema.safeParse(key.slice(4));
    const quantity = z.coerce.number().int().min(0).max(999).safeParse(value.trim());
    if (!id.success || !quantity.success) return { ok: false, error: "Enter whole numbers." };
    if (quantity.data > 0) items.push({ order_item_id: id.data, quantity: quantity.data });
  }
  if (!items.length) return { ok: false, error: "Enter how many of an item came back." };
  if (reason.length < 2) return { ok: false, error: "Say why the items came back." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("record_order_return", {
    p_tenant: auth.ctx.tenant.id,
    p_order: order.data,
    p_items: items,
    p_restock: formData.get("restock") === "on",
    p_reason: reason,
  });
  if (error) return fail(error.code);
  const base = `/t/${auth.ctx.tenant.slug}`;
  revalidatePath(`${base}/orders/${order.data}`);
  revalidatePath(`${base}/products`);
  return { ok: true, message: "Return recorded." };
}

/** Money given back to the customer by hand. Owners and admins only. */
export async function recordRefundAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const order = uuidSchema.safeParse(formString(formData, "orderId"));
  const amount = z.coerce
    .number()
    .positive()
    .max(9_999_999_999)
    .safeParse(formString(formData, "amount"));
  const method = z.enum(REFUND_METHODS).safeParse(formString(formData, "method"));
  const reason = formString(formData, "reason").trim().slice(0, 300);
  if (!order.success || !method.success) return BAD;
  if (!amount.success) return { ok: false, error: "Enter the amount given back." };
  if (reason.length < 2) return { ok: false, error: "Say why the money was given back." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("record_order_refund", {
    p_tenant: auth.ctx.tenant.id,
    p_order: order.data,
    p_amount: amount.data,
    p_method: method.data,
    p_reason: reason,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders`);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders/${order.data}`);
  return { ok: true, message: "Refund recorded." };
}

export async function saveDeliveryZoneAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const rawId = formString(formData, "zoneId");
  const id = rawId ? uuidSchema.safeParse(rawId) : null;
  if (id && !id.success) return BAD;
  const parsed = deliveryZoneSchema.safeParse({
    name: formString(formData, "name"),
    method: formString(formData, "method"),
    fee: formString(formData, "fee") || "0",
    freeOver: formString(formData, "freeOver"),
    etaText: formString(formData, "etaText"),
    active: id ? formData.get("active") === "on" : true,
    isDefault: formData.get("isDefault") === "on",
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_delivery_zone", {
    p_tenant: auth.ctx.tenant.id,
    p_zone: id?.data ?? nullArg,
    p_data: {
      name: v.name,
      method: v.method,
      fee: v.fee,
      free_over: v.freeOver === null || v.freeOver === 0 ? "" : String(v.freeOver),
      eta_text: v.etaText,
      active: v.active,
      is_default: v.isDefault,
    },
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders/delivery`);
  return { ok: true, message: id ? "Area saved." : "Area added." };
}

export async function deleteDeliveryZoneAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const id = uuidSchema.safeParse(formString(formData, "zoneId"));
  if (!id.success) return BAD;
  const supabase = await createClient();
  const { error } = await supabase.rpc("delete_delivery_zone", {
    p_tenant: auth.ctx.tenant.id,
    p_zone: id.data,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders/delivery`);
  return { ok: true, message: "Area removed." };
}

/** Let (or stop) the WhatsApp assistant take orders. Owner and admin only. */
export async function setAssistantOrdersAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const enabled = formData.get("enabled") === "on";
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_assistant_orders", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: enabled,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders`);
  return {
    ok: true,
    message: enabled
      ? "Saved. The assistant can now take orders on WhatsApp."
      : "Saved. The assistant no longer takes orders.",
  };
}

export async function saveStoreSettingsAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const parsed = storeSettingsSchema.safeParse({
    name: formString(formData, "name"),
    description: formString(formData, "description"),
    contactPhone: formString(formData, "contactPhone"),
    contactEmail: formString(formData, "contactEmail").trim(),
    currency: formString(formData, "currency"),
    orderPrefix: formString(formData, "orderPrefix"),
    codEnabled: formData.get("codEnabled") === "on",
    slug: formString(formData, "storeSlug"),
    published: formData.get("published") === "on",
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_store_settings", {
    p_tenant: auth.ctx.tenant.id,
    p_data: {
      name: v.name,
      description: v.description,
      contact_phone: v.contactPhone ? (phoneToE164(v.contactPhone) ?? "") : "",
      contact_email: v.contactEmail,
      currency: v.currency,
      order_prefix: v.orderPrefix,
      cod_enabled: v.codEnabled,
      slug: v.slug,
      published: v.published,
    },
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders`, "layout");
  revalidatePath(`/t/${auth.ctx.tenant.slug}/products`, "layout");
  return {
    ok: true,
    message: v.published
      ? "Saved. Your store is open to the public."
      : "Saved. Your store is not public.",
  };
}

/** Category, address, website and social pages (the rest is in the store details form). */
export async function saveBusinessProfileAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const parsed = businessProfileSchema.safeParse({
    businessCategory: formString(formData, "businessCategory"),
    address: formString(formData, "address"),
    website: formString(formData, "website"),
    social: Object.fromEntries(
      SOCIAL_NETWORKS.map((n) => [n, formString(formData, `social_${n}`)]),
    ),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_business_profile", {
    // The workspace id comes from the server-side context, never from the form.
    p_tenant: auth.ctx.tenant.id,
    p_data: {
      business_category: v.businessCategory,
      address: v.address,
      website: v.website,
      social_links: Object.fromEntries(Object.entries(v.social).filter(([, url]) => url)),
    },
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders/settings`);
  return { ok: true, message: "Business profile saved." };
}

export async function issueInvoiceAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  const order = uuidSchema.safeParse(formString(formData, "orderId"));
  if (!order.success) return BAD;
  const supabase = await createClient();
  const { data: number, error } = await supabase.rpc("issue_order_invoice", {
    p_tenant: auth.ctx.tenant.id,
    p_order: order.data,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders/${order.data}`);
  return { ok: true, message: `Invoice ${number} created.` };
}

export async function setCustomerOrderMessagesAction(
  _prev: State,
  formData: FormData,
): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "commerce.manage");
  if (!auth.ok) return auth;
  const enabled = formData.get("enabled") === "on";
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_customer_order_messages", {
    p_tenant: auth.ctx.tenant.id,
    p_enabled: enabled,
  });
  if (error) return fail(error.code);
  revalidatePath(`/t/${auth.ctx.tenant.slug}/orders`);
  return {
    ok: true,
    message: enabled
      ? "Saved. Customers will be told when their WhatsApp order moves on."
      : "Saved. Customers are no longer sent order updates.",
  };
}
