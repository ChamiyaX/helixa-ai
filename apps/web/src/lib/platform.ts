import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { safeRedirectPath } from "@helixa/core/redirect";
import { REQUEST_PATH_HEADER } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { getAssurance, getUser, requireUser } from "@/lib/auth";

export type PlatformRole = "platform_admin" | "platform_support";

/** Is this user Helixa staff? (Their own row only, through RLS.) */
export const getPlatformRole = cache(async (): Promise<PlatformRole | null> => {
  const user = await getUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase
    .from("platform_admins")
    .select("role")
    .eq("user_id", user.id)
    .maybeSingle();
  return (data?.role as PlatformRole | undefined) ?? null;
});

/**
 * Resolve the platform admin area for this request. Non-staff get a 404 (the
 * area is not advertised). Staff without two-step verification are sent to set
 * it up; staff with it must have entered a code this session (aal2). The
 * database checks aal2 again on every admin RPC.
 */
export const getPlatformContext = cache(async (fallbackPath = "/admin") => {
  // The layout and the page both call this, in no fixed order. Send people back
  // to the page they actually asked for, not to whichever caller ran first.
  const requested = (await headers()).get(REQUEST_PATH_HEADER);
  const nextPath = safeRedirectPath(
    requested?.startsWith("/admin") ? requested : fallbackPath,
    fallbackPath,
  );
  const user = await requireUser(nextPath, { allowStepUp: true });
  const role = await getPlatformRole();
  if (!role) notFound();
  const assurance = await getAssurance();
  if (!assurance?.hasFactor) {
    redirect(`/account/security?required=1&next=${encodeURIComponent(nextPath)}`);
  }
  if (assurance.current !== "aal2") redirect(`/mfa?next=${encodeURIComponent(nextPath)}`);
  return { user, role, isAdmin: role === "platform_admin" };
});

/** For admin server actions. `adminOnly`: platform_admin (not support staff). */
export async function authorizePlatformAction(
  adminOnly = true,
): Promise<{ ok: true; userId: string; role: PlatformRole } | { ok: false; error: string }> {
  const user = await getUser();
  if (!user) return { ok: false, error: "Your session has expired. Please sign in again." };
  const role = await getPlatformRole();
  if (!role) return { ok: false, error: "Not found." };
  const assurance = await getAssurance();
  if (assurance?.current !== "aal2") {
    return { ok: false, error: "Enter the code from your authenticator app first." };
  }
  if (adminOnly && role !== "platform_admin") {
    return { ok: false, error: "Only platform admins can do that." };
  }
  return { ok: true, userId: user.id, role };
}
