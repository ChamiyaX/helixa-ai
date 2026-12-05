"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { safeErrorMessage, type ActionResult } from "@helixa/core/errors";
import { inviteSchema, roleSchema, uuidSchema } from "@helixa/core/schemas";
import { authorizeTenantAction } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { appUrl } from "@/lib/env";
import { formString, validationFailure } from "@/lib/form";
import { RATE_RULES, rateLimited } from "@/lib/rate-limit";

// The tenant is always resolved server-side from the slug + the caller's membership;
// no tenant id is accepted from the browser. SQL RPCs re-check authorization.

export async function inviteMemberAction(
  _prev: ActionResult<{ inviteUrl: string; email: string }> | null,
  formData: FormData,
): Promise<ActionResult<{ inviteUrl: string; email: string }>> {
  const slug = formString(formData, "slug");
  const auth = await authorizeTenantAction(slug, "invitations.manage");
  if (!auth.ok) return auth;

  const parsed = inviteSchema.safeParse({
    email: formString(formData, "email"),
    role: formString(formData, "role"),
  });
  if (!parsed.success) return validationFailure(parsed.error);

  const tooMany = await rateLimited([{ rule: RATE_RULES.inviteTenant, id: auth.ctx.tenant.id }]);
  if (tooMany) return { ok: false, error: tooMany };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_invitation", {
    p_tenant: auth.ctx.tenant.id,
    p_email: parsed.data.email,
    p_role: parsed.data.role,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };

  const token = (data as { token?: string } | null)?.token;
  if (!token) return { ok: false, error: safeErrorMessage(undefined) };

  revalidatePath(`/t/${auth.ctx.tenant.slug}/members`);
  // The token is shown once to the inviter and never stored in plain text.
  return {
    ok: true,
    data: { inviteUrl: appUrl(`/invite/${token}`), email: parsed.data.email },
    message: "Invitation created.",
  };
}

type SimpleState = ActionResult<never> | null;

export async function revokeInvitationAction(
  _prev: SimpleState,
  formData: FormData,
): Promise<SimpleState> {
  const slug = formString(formData, "slug");
  const auth = await authorizeTenantAction(slug, "invitations.manage");
  if (!auth.ok) return auth;

  const id = uuidSchema.safeParse(formString(formData, "invitationId"));
  if (!id.success) return { ok: false, error: "Invitation not found." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("revoke_invitation", { p_invitation: id.data });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };

  revalidatePath(`/t/${auth.ctx.tenant.slug}/members`);
  return { ok: true, message: "Invitation revoked." };
}

export async function changeRoleAction(
  _prev: SimpleState,
  formData: FormData,
): Promise<SimpleState> {
  const slug = formString(formData, "slug");
  const auth = await authorizeTenantAction(slug, "members.manage");
  if (!auth.ok) return auth;

  const userId = uuidSchema.safeParse(formString(formData, "userId"));
  const role = roleSchema.safeParse(formString(formData, "role"));
  if (!userId.success || !role.success) return { ok: false, error: "Invalid request." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("update_member_role", {
    p_tenant: auth.ctx.tenant.id,
    p_user: userId.data,
    p_role: role.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };

  revalidatePath(`/t/${auth.ctx.tenant.slug}/members`);
  return { ok: true, message: "Role updated." };
}

export async function removeMemberAction(
  _prev: SimpleState,
  formData: FormData,
): Promise<SimpleState> {
  const slug = formString(formData, "slug");
  const userId = uuidSchema.safeParse(formString(formData, "userId"));
  if (!userId.success) return { ok: false, error: "Invalid request." };

  // Leaving is allowed for any member; removing others needs members.manage.
  const auth = await authorizeTenantAction(slug, "tenant.read");
  if (!auth.ok) return auth;
  const leaving = userId.data === auth.ctx.user.id;
  if (!leaving) {
    const manage = await authorizeTenantAction(slug, "members.manage");
    if (!manage.ok) return manage;
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_member", {
    p_tenant: auth.ctx.tenant.id,
    p_user: userId.data,
  });
  if (error) return { ok: false, error: safeErrorMessage(error.code) };

  if (leaving) redirect("/workspaces");
  revalidatePath(`/t/${auth.ctx.tenant.slug}/members`);
  return { ok: true, message: "Member removed." };
}
