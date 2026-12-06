import { safeRedirectPath } from "@helixa/core/redirect";

/**
 * Where to go after Google, kept in a short-lived cookie so the redirect URL
 * registered with Supabase stays exact (/auth/callback, no query).
 */
export const OAUTH_NEXT_COOKIE = "hx_oauth_next";

export function oauthNextCookie(next: string | null | undefined, secure: boolean) {
  return {
    name: OAUTH_NEXT_COOKIE,
    value: safeRedirectPath(next),
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/auth",
    maxAge: 10 * 60,
  };
}
