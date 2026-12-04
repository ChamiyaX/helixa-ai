"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema, workspaceSettingsSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formString, validationFailure } from "@/lib/form";

type State = ActionResult<never> | null;

export async function updateSettingsAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "settings.manage");
  if (!auth.ok) return auth;

  const parsed = workspaceSettingsSchema.safeParse({
    name: formString(formData, "name"),
    timezone: formString(formData, "timezone"),
    defaultLanguage: formString(formData, "defaultLanguage"),
    echoHandover: formData.get("echoHandover") === "on",
  });
  if (!parsed.success) return validationFailure(parsed.error);

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("update_tenant_settings", {
    p_tenant: auth.ctx.tenant.id,
    p_name: parsed.data.name,
    p_timezone: parsed.data.timezone,
    p_default_language: parsed.data.defaultLanguage,
    p_echo_handover: parsed.data.echoHandover,
  });
  if (error) {
    if (error.code === "22023") {
      return { ok: false, error: "Some values are not valid. Check the time zone and language." };
    }
    return { ok: false, error: safeErrorMessage(error.code) };
  }

  // The layout shows the workspace name, so refresh the whole workspace.
  revalidatePath(`/t/${auth.ctx.tenant.slug}`, "layout");
  const changed = (data as { changed?: boolean } | null)?.changed;
  return { ok: true, message: changed ? "Settings saved." : "No changes to save." };
}

export async function transferOwnershipAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "tenant.delete");
  if (!auth.ok) return auth;

  const newOwner = uuidSchema.safeParse(formString(formData, "newOwner"));
  if (!newOwner.success) {
    return {
      ok: false,
      error: "Choose a member.",
      fieldErrors: { newOwner: ["Choose a member."] },
    };
  }
  if (formString(formData, "confirm").trim().toLowerCase() !== auth.ctx.tenant.slug) {
    return {
      ok: false,
      error: "Type the workspace address to confirm.",
      fieldErrors: { confirm: [`Type "${auth.ctx.tenant.slug}" to confirm.`] },
    };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("transfer_ownership", {
    p_tenant: auth.ctx.tenant.id,
    p_new_owner: newOwner.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };

  revalidatePath(`/t/${auth.ctx.tenant.slug}`, "layout");
  redirect(`/t/${auth.ctx.tenant.slug}/members`);
}
