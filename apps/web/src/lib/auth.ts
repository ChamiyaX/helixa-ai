import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { can, isTenantRole, type Permission, type TenantRole } from "@helixa/core/rbac";
import { slugSchema } from "@helixa/core/schemas";
import { createClient } from "@/lib/supabase/server";

/** The verified user for this request (validated with Supabase Auth), or null. */
export const getUser = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
});

export async function requireUser(nextPath?: string) {
  const user = await getUser();
  if (!user) {
    redirect(nextPath ? `/sign-in?next=${encodeURIComponent(nextPath)}` : "/sign-in");
  }
  return user;
}

export type TenantContext = {
  user: NonNullable<Awaited<ReturnType<typeof getUser>>>;
  tenant: { id: string; slug: string; name: string; status: string };
  role: TenantRole;
};

/**
 * Resolve /t/[slug] for the current user. The slug comes from the URL and is
 * never trusted on its own: the tenant is loaded through RLS (only visible to
 * members) and the membership role is then read for this user explicitly.
 * Non-members get a 404 so workspace existence is not revealed.
 */
export const getTenantContext = cache(async (slug: string): Promise<TenantContext> => {
  const parsed = slugSchema.safeParse(slug);
  if (!parsed.success) notFound();

  const user = await requireUser(`/t/${parsed.data}`);
  const supabase = await createClient();

  const { data: tenant, error: tenantError } = await supabase
    .from("tenants")
    .select("id, slug, name, status")
    .eq("slug", parsed.data)
    .maybeSingle();
  if (tenantError) throw new Error("Failed to load workspace.");
  if (!tenant) notFound();

  const { data: membership, error: membershipError } = await supabase
    .from("tenant_memberships")
    .select("role")
    .eq("tenant_id", tenant.id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (membershipError) throw new Error("Failed to load membership.");
  if (!membership || !isTenantRole(membership.role)) notFound();

  return { user, tenant, role: membership.role };
});

/** For server actions: resolve context and check a permission, without throwing redirects. */
export async function authorizeTenantAction(
  slug: string,
  permission: Permission,
): Promise<{ ok: true; ctx: TenantContext } | { ok: false; error: string }> {
  const parsed = slugSchema.safeParse(slug);
  if (!parsed.success) return { ok: false, error: "Workspace not found." };

  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };

  const supabase = await createClient();
  const { data: tenant } = await supabase
    .from("tenants")
    .select("id, slug, name, status")
    .eq("slug", parsed.data)
    .maybeSingle();
  if (!tenant) return { ok: false, error: "Workspace not found." };
  if (tenant.status !== "active") return { ok: false, error: "This workspace is not active." };

  const { data: membership } = await supabase
    .from("tenant_memberships")
    .select("role")
    .eq("tenant_id", tenant.id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!membership || !isTenantRole(membership.role)) {
    return { ok: false, error: "Workspace not found." };
  }
  if (!can(membership.role, permission)) {
    return { ok: false, error: "You do not have permission to do that." };
  }
  return { ok: true, ctx: { user, tenant, role: membership.role } };
}
