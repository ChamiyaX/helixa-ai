"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema } from "@helixa/core/schemas";
import { formString, validationFailure } from "@/lib/form";
import { authorizePlatformAction } from "@/lib/platform";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

function fail(error: { code?: string; message?: string }): State {
  return { ok: false, error: safeErrorMessage(error.code) };
}

/**
 * Open a management session for one business (platform admin only). The
 * database checks the admin role and two-step verification again, records the
 * reason in the audit log, and only then lets the admin into /t/<slug>.
 */
export async function startManagementAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction();
  if (!auth.ok) return auth;
  const parsed = z
    .object({
      tenantId: uuidSchema,
      reason: z
        .string()
        .trim()
        .min(10, "Describe why you need to manage this business (10+ characters).")
        .max(300),
      hours: z.coerce.number().int().min(1).max(12),
      next: z.enum([
        "overview",
        "products",
        "orders",
        "customers",
        "knowledge",
        "whatsapp",
        "store",
      ]),
    })
    .safeParse({
      tenantId: formString(formData, "tenantId"),
      reason: formString(formData, "reason"),
      hours: formString(formData, "hours") || "4",
      next: formString(formData, "next") || "overview",
    });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_start_management", {
    p_tenant: parsed.data.tenantId,
    p_reason: parsed.data.reason,
    p_hours: parsed.data.hours,
  });
  if (error) return fail(error);
  // The slug is read after the grant exists, from the database (never the form).
  const { data: tenant } = await supabase
    .from("tenants")
    .select("slug")
    .eq("id", parsed.data.tenantId)
    .maybeSingle();
  if (!tenant) return { ok: false, error: "Workspace not found." };
  const section = {
    overview: "",
    products: "/products",
    orders: "/orders",
    customers: "/customers",
    knowledge: "/knowledge",
    whatsapp: "/whatsapp",
    store: "/orders/settings",
  }[parsed.data.next];
  redirect(`/t/${tenant.slug}${section}`);
}

/** End the caller's own management session for a business. */
export async function endManagementAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizePlatformAction(false);
  if (!auth.ok) return auth;
  const tenantId = uuidSchema.safeParse(formString(formData, "tenantId"));
  if (!tenantId.success) return { ok: false, error: "Not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_end_management", { p_tenant: tenantId.data });
  if (error) return fail(error);
  revalidatePath("/admin/businesses");
  redirect(`/admin/businesses/${tenantId.data}`);
}
