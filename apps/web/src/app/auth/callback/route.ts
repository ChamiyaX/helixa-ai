import { NextResponse, type NextRequest } from "next/server";
import { safeRedirectPath } from "@helixa/core/redirect";
import { googleSignInEnabled } from "@/lib/google-auth";
import { OAUTH_NEXT_COOKIE } from "@/lib/oauth";
import { appUrl } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

/**
 * Return from Google (via Supabase Auth): exchange the one-time code for a
 * session (PKCE: the verifier cookie set by /auth/google must be present), then
 * continue to the page the user started from. Two-step verification and
 * invitation e-mail checks apply afterwards exactly as for a password sign-in.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const next = safeRedirectPath(request.cookies.get(OAUTH_NEXT_COOKIE)?.value);
  const done = (path: string) => {
    const res = NextResponse.redirect(appUrl(path), 303);
    res.cookies.set({ name: OAUTH_NEXT_COOKIE, value: "", path: "/auth", maxAge: 0 });
    return res;
  };
  const failed = (error: string) =>
    done(`/sign-in?error=${error}&next=${encodeURIComponent(next)}`);

  if (!googleSignInEnabled()) return new NextResponse(null, { status: 404 });
  // The user cancelled on Google's screen, or Google/Supabase refused.
  if (searchParams.get("error")) {
    return failed(searchParams.get("error") === "access_denied" ? "google_cancelled" : "google");
  }
  const code = searchParams.get("code");
  if (!code) return failed("google");

  const supabase = await createClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    console.error("google sign-in failed", { code: error.code, status: error.status });
    return failed("google");
  }
  return done(next);
}
