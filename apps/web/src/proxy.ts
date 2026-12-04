import type { NextRequest } from "next/server";
import { buildCsp, generateNonce } from "@/lib/csp";
import { updateSession } from "@/lib/supabase/proxy";
import { publicEnv } from "@/lib/env";

/** Pages that launch Meta Embedded Signup (Facebook SDK popup). */
const EMBEDDED_SIGNUP_PAGE = /^\/t\/[a-z0-9-]+\/whatsapp\/?$/;

export async function proxy(request: NextRequest) {
  const nonce = generateNonce();
  const facebookSdk = EMBEDDED_SIGNUP_PAGE.test(request.nextUrl.pathname);
  const csp = buildCsp(nonce, {
    isDev: process.env.NODE_ENV !== "production",
    supabaseUrl: publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    facebookSdk,
  });

  // Next.js reads the nonce from the request CSP header and applies it to its scripts.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = await updateSession(request, requestHeaders);
  response.headers.set("Content-Security-Policy", csp);
  // The Facebook login popup must be able to message its opener on the signup page.
  response.headers.set(
    "Cross-Origin-Opener-Policy",
    facebookSdk ? "same-origin-allow-popups" : "same-origin",
  );
  return response;
}

export const config = {
  matcher: [
    // Everything except static assets, the health check and Meta webhooks (no session/CSP needed).
    "/((?!_next/static|_next/image|favicon.ico|api/health|api/webhooks|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
