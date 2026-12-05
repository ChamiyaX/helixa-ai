"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { uuidSchema, workspaceSettingsSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formString, validationFailure } from "@/lib/form";
import { jobs } from "@/lib/jobs";
import { formatDateTime } from "@/lib/utils";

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

// ---------------------------------------------------------------------------
// Data and privacy (owner only). Export, download and canceling a deletion
// stay available while the workspace is suspended or scheduled for deletion.
// ---------------------------------------------------------------------------

const RETENTION_CHOICES = ["", "3", "6", "12", "24", "36", "60"] as const;

export async function setRetentionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "tenant.delete");
  if (!auth.ok) return auth;
  const raw = formString(formData, "months");
  if (!(RETENTION_CHOICES as readonly string[]).includes(raw)) {
    return {
      ok: false,
      error: "Choose a retention period.",
      fieldErrors: { months: ["Choose one."] },
    };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_message_retention", {
    p_tenant: auth.ctx.tenant.id,
    p_months: (raw ? Number(raw) : null) as number,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}/settings`);
  return {
    ok: true,
    message: raw
      ? `Conversations with no activity for ${raw} months will be deleted.`
      : "Conversations are kept until you delete them.",
  };
}

export async function requestExportAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "tenant.export", {
    allowInactive: true,
  });
  if (!auth.ok) return auth;
  const supabase = await createClient();
  const { data: exportId, error } = await supabase.rpc("request_data_export", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (error || !exportId) return { ok: false, error: safeErrorMessage(error?.code) };
  try {
    await jobs().add("export.build", { tenantId: auth.ctx.tenant.id, exportId, attempt: 0 });
  } catch {
    // The worker's sweeper picks up pending exports within a minute or two.
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}/settings`);
  return { ok: true, message: "Preparing your export. Refresh this page in a minute." };
}

/**
 * Returns a 60-second signed link; the form starts the download. (A redirect to
 * the file would leave this action pending, since the browser downloads instead
 * of navigating, and Next runs a page's actions one at a time.)
 */
export async function downloadExportAction(
  _prev: ActionResult<{ url: string }> | null,
  formData: FormData,
): Promise<ActionResult<{ url: string }> | null> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "tenant.export", {
    allowInactive: true,
  });
  if (!auth.ok) return auth;
  const exportId = uuidSchema.safeParse(formString(formData, "exportId"));
  if (!exportId.success) return { ok: false, error: "Export not found." };
  const supabase = await createClient();
  const { data: path, error } = await supabase.rpc("record_export_download", {
    p_export: exportId.data,
  });
  if (error || !path) return { ok: false, error: safeErrorMessage(error?.code) };
  const day = new Date().toISOString().slice(0, 10);
  // Storage checks the owner again (RLS) before signing; the link lasts 60 seconds.
  const { data: signed, error: signError } = await supabase.storage
    .from("exports")
    .createSignedUrl(path, 60, { download: `helixa-${auth.ctx.tenant.slug}-${day}.json.gz` });
  if (signError || !signed)
    return { ok: false, error: "The file could not be prepared. Try again." };
  return { ok: true, data: { url: signed.signedUrl }, message: "Download started." };
}

export async function requestDeletionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "tenant.delete", {
    allowInactive: true,
  });
  if (!auth.ok) return auth;
  if (formData.get("understand") !== "yes") {
    return {
      ok: false,
      error: "Confirm that you understand what will be deleted.",
      fieldErrors: { understand: ["Required."] },
    };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("request_workspace_deletion", {
    p_tenant: auth.ctx.tenant.id,
    p_confirm: formString(formData, "confirm").trim(),
  });
  if (error) {
    const message = safeErrorMessage(error.code);
    return error.code === "HX036"
      ? { ok: false, error: message, fieldErrors: { confirm: [message] } }
      : { ok: false, error: message };
  }
  revalidatePath(`/t/${auth.ctx.tenant.slug}`, "layout");
  return {
    ok: true,
    message: `Deletion scheduled for ${formatDateTime(String(data))}. You can cancel until then.`,
  };
}

export async function cancelDeletionAction(_prev: State, formData: FormData): Promise<State> {
  const auth = await authorizeTenantAction(formString(formData, "slug"), "tenant.delete", {
    allowInactive: true,
  });
  if (!auth.ok) return auth;
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_workspace_deletion", {
    p_tenant: auth.ctx.tenant.id,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };
  revalidatePath(`/t/${auth.ctx.tenant.slug}`, "layout");
  return { ok: true, message: "Deletion canceled. The workspace is back as it was." };
}
