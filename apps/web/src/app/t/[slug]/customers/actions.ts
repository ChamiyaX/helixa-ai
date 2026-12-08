"use server";

import { revalidatePath } from "next/cache";
import { customerSchema } from "@helixa/core/commerce";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { formString, validationFailure } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";

type State = ActionResult<never> | null;

export async function saveCustomerAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "orders.manage");
  if (!auth.ok) return auth;
  const id = uuidSchema.safeParse(formString(formData, "customerId"));
  if (!id.success) return { ok: false, error: "Please check the details." };
  const parsed = customerSchema.safeParse({
    name: formString(formData, "name"),
    email: formString(formData, "email").trim(),
    notes: formString(formData, "notes"),
  });
  if (!parsed.success) return validationFailure(parsed.error);
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_customer", {
    p_tenant: auth.ctx.tenant.id,
    p_customer: id.data,
    p_data: parsed.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}/customers`, "layout");
  return { ok: true, message: "Customer saved." };
}
