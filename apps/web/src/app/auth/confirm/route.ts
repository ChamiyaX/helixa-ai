import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeRedirectPath } from "@helixa/core/redirect";
import { createClient } from "@/lib/supabase/server";
import { publicEnv } from "@/lib/env";

const ALLOWED_TYPES: readonly EmailOtpType[] = [
  "email",
  "signup",
  "recovery",
  "email_change",
  "invite",
];

/** `next` may be a path or a full URL on our own origin (from the email template's RedirectTo). */
function resolveNext(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  try {
    const url = new URL(raw, publicEnv.NEXT_PUBLIC_APP_URL);
    if (url.origin !== new URL(publicEnv.NEXT_PUBLIC_APP_URL).origin) return fallback;
    return safeRedirectPath(url.pathname + url.search, fallback);
  } catch {
    return fallback;
  }
}

/** Email confirmation / password recovery link handler (token-hash flow). */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const fallback = type === "recovery" ? "/reset-password" : "/workspaces";
  const next = resolveNext(searchParams.get("next"), fallback);

  if (tokenHash && type && ALLOWED_TYPES.includes(type)) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) {
      return NextResponse.redirect(
        new URL(type === "recovery" ? "/reset-password" : next, request.url),
        303,
      );
    }
  }
  return NextResponse.redirect(new URL("/sign-in?error=link", request.url), 303);
}
