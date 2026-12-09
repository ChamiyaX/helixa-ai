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

/**
 * Two-step verification state for this session. `current` comes from the
 * verified access token (aal1/aal2); `hasFactor` from the validated user. A user
 * with a verified authenticator must enter a code (step up to aal2) before
 * using the app.
 */
export const getAssurance = cache(async () => {
  const user = await getUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const current = data?.claims?.aal === "aal2" ? ("aal2" as const) : ("aal1" as const);
  const hasFactor = (user.factors ?? []).some((f) => f.status === "verified");
  return { current, hasFactor, needsStepUp: hasFactor && current !== "aal2" };
});

export async function requireUser(nextPath?: string, opts: { allowStepUp?: boolean } = {}) {
  const user = await getUser();
  if (!user) {
    redirect(nextPath ? `/sign-in?next=${encodeURIComponent(nextPath)}` : "/sign-in");
  }
  if (!opts.allowStepUp) {
    const assurance = await getAssurance();
    if (assurance?.needsStepUp) {
      redirect(nextPath ? `/mfa?next=${encodeURIComponent(nextPath)}` : "/mfa");
    }
  }
  return user;
}

export type TenantContext = {
  user: NonNullable<Awaited<ReturnType<typeof getUser>>>;
  tenant: { id: string; slug: string; name: string; status: string };
  role: TenantRole;
  /**
   * How the user reached this workspace: their own membership, or a platform
   * admin's time-boxed management session (acts as "admin", never "owner").
   */
  access: { via: "member" | "platform_admin"; expiresAt: string | null };
};

type SupabaseServer = Awaited<ReturnType<typeof createClient>>;

/**
 * The caller's role in a workspace, decided by the database
 * (public.my_workspace_access): their membership, or a live management grant
 * (platform admin with two-step verification). Never taken from the request.
 */
async function resolveAccess(
  supabase: SupabaseServer,
  tenantId: string,
): Promise<{ role: TenantRole; access: TenantContext["access"] } | null> {
  const { data, error } = await supabase.rpc("my_workspace_access", { p_tenant: tenantId });
  if (error) throw new Error("Failed to load membership.");
  const row = (data ?? [])[0];
  if (!row || !isTenantRole(row.role)) return null;
  return {
    role: row.role,
    access: {
      via: row.via === "platform_admin" ? "platform_admin" : "member",
      expiresAt: row.expires_at ?? null,
    },
  };
}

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

  const resolved = await resolveAccess(supabase, tenant.id);
  if (!resolved) notFound();

  return { user, tenant, role: resolved.role, access: resolved.access };
});

/** For server actions: resolve context and check a permission, without throwing redirects. */
export async function authorizeTenantAction(
  slug: string,
  permission: Permission,
  /**
   * Allow in a suspended workspace (e.g. scheduled for deletion). Only for
   * actions people must always be able to take: export their data, cancel a
   * deletion, honour a customer's erasure request. SQL re-checks each one.
   */
  opts: { allowInactive?: boolean } = {},
): Promise<{ ok: true; ctx: TenantContext } | { ok: false; error: string }> {
  const parsed = slugSchema.safeParse(slug);
  if (!parsed.success) return { ok: false, error: "Workspace not found." };

  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };
  if ((await getAssurance())?.needsStepUp) {
    return { ok: false, error: "Enter the code from your authenticator app first." };
  }

  const supabase = await createClient();
  const { data: tenant } = await supabase
    .from("tenants")
    .select("id, slug, name, status")
    .eq("slug", parsed.data)
    .maybeSingle();
  if (!tenant) return { ok: false, error: "Workspace not found." };
  if (tenant.status !== "active" && !opts.allowInactive) {
    return { ok: false, error: "This workspace is not active." };
  }

  let resolved: Awaited<ReturnType<typeof resolveAccess>>;
  try {
    resolved = await resolveAccess(supabase, tenant.id);
  } catch {
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  if (!resolved) return { ok: false, error: "Workspace not found." };
  if (!can(resolved.role, permission)) {
    return { ok: false, error: "You do not have permission to do that." };
  }
  return {
    ok: true,
    ctx: { user, tenant, role: resolved.role, access: resolved.access },
  };
}
