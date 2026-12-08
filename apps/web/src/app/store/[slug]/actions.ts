"use server";

import { phoneToE164, storeCartSchema, storeCheckoutSchema } from "@helixa/core/commerce";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { slugSchema, uuidSchema } from "@helixa/core/schemas";
import { formString, validationFailure } from "@/lib/form";
import { clientIp, RATE_RULES, rateLimited } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/database.types";
import { refusalMessage, type Quote } from "./shared";

/**
 * Public store actions. The caller is anyone on the internet: nothing they
 * send is trusted, every figure comes back from the database, and both actions
 * are rate limited per address here (the database enforces its own limits too).
 */

/** Price a cart. Returns the database's quote, or its refusal. */
export async function quoteCartAction(
  slug: string,
  items: unknown,
  zoneId: string | null,
): Promise<Quote> {
  const s = slugSchema.safeParse(slug);
  const cart = storeCartSchema.safeParse(items);
  const zone = zoneId ? uuidSchema.safeParse(zoneId) : null;
  if (!s.success) return { ok: false, code: "closed" };
  if (!cart.success)
    return { ok: false, code: Array.isArray(items) && !items.length ? "empty" : "quantity" };
  if (zone && !zone.success) return { ok: false, code: "zone_unknown" };
  if (await rateLimited([{ rule: RATE_RULES.storeQuoteIp, id: await clientIp() }])) {
    return { ok: false, code: "busy" };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("store_quote", {
    p_slug: s.data,
    p_items: cart.data as unknown as Json,
    p_zone: (zone?.data ?? null) as unknown as string,
  });
  if (error || !data) return { ok: false, code: "error" };
  return data as unknown as Quote;
}

type CheckoutState = ActionResult<{ token: string; orderNumber: string }> | null;

/** Place a cash-on-delivery order as a guest. */
export async function checkoutAction(
  _prev: CheckoutState,
  formData: FormData,
): Promise<CheckoutState> {
  const slug = slugSchema.safeParse(formString(formData, "slug"));
  if (!slug.success) return { ok: false, error: refusalMessage({ code: "closed" }) };
  // A field people never see. Something that fills it in is not a person.
  if (formString(formData, "website"))
    return { ok: false, error: refusalMessage({ code: "error" }) };

  let rawItems: unknown;
  try {
    rawItems = JSON.parse(formString(formData, "items") || "[]");
  } catch {
    rawItems = null;
  }
  const cart = storeCartSchema.safeParse(rawItems);
  if (!cart.success) return { ok: false, error: refusalMessage({ code: "empty" }) };
  const parsed = storeCheckoutSchema.safeParse({
    name: formString(formData, "name"),
    phone: formString(formData, "phone"),
    email: formString(formData, "email").trim(),
    zoneId: formString(formData, "zoneId"),
    line1: formString(formData, "line1"),
    city: formString(formData, "city"),
    note: formString(formData, "note"),
    key: formString(formData, "key"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const v = parsed.data;

  const limited = await rateLimited([{ rule: RATE_RULES.storeCheckoutIp, id: await clientIp() }]);
  if (limited) return { ok: false, error: limited };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("store_checkout", {
    p_slug: slug.data,
    p_customer: { name: v.name, phone: phoneToE164(v.phone), email: v.email },
    p_items: cart.data as unknown as Json,
    p_zone: (v.zoneId || null) as unknown as string,
    p_address: v.line1 ? { line1: v.line1, city: v.city } : {},
    p_note: v.note,
    p_key: v.key,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  const result = data as unknown as
    | { ok: true; order_number: string; tracking_token: string }
    | { ok: false; code: string; product?: string; available?: number };
  if (!result?.ok) return { ok: false, error: refusalMessage(result ?? { code: "error" }) };
  return { ok: true, data: { token: result.tracking_token, orderNumber: result.order_number } };
}
