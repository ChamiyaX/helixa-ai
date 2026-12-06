import { NextResponse, type NextRequest } from "next/server";
import { safeRedirectPath } from "@helixa/core/redirect";
import { googleSignInEnabled } from "@/lib/google-auth";
import { oauthNextCookie } from "@/lib/oauth";
import { appUrl } from "@/lib/env";
import { RATE_RULES, clientIp, rateLimited } from "@/lib/rate-limit";
import { createClient } from "@/lib/supabase/server";

/**
 * Starts "Continue with Google": a plain link (GET), so no form submission is
 * redirected off-site. Supabase stores the PKCE verifier in a cookie and returns
 * Google's consent URL; the user comes back to /auth/callback.
 */
export async function GET(request: NextRequest) {
  if (!googleSignInEnabled()) return new NextResponse(null, { status: 404 });
  const next = safeRedirectPath(request.nextUrl.searchParams.get("next"));
  const back = (error: string) =>
    NextResponse.redirect(
      new URL(`/sign-in?error=${error}&next=${encodeURIComponent(next)}`, request.url),
      303,
    );

  if (await rateLimited([{ rule: RATE_RULES.oauthStartIp, id: await clientIp() }])) {
    return back("too_many");
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: appUrl("/auth/callback"),
      skipBrowserRedirect: true,
      queryParams: { prompt: "select_account" },
    },
  });
  if (error || !data.url) {
    console.error("google sign-in start failed", { code: error?.code, status: error?.status });
    return back("google");
  }
  const res = NextResponse.redirect(data.url, 303);
  res.cookies.set(oauthNextCookie(next, request.nextUrl.protocol === "https:"));
  return res;
}
