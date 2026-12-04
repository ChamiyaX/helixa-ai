import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { publicEnv } from "@/lib/env";

/** POST-only sign-out (a GET link could be triggered cross-site). */
export async function POST(request: NextRequest) {
  // CSRF defence for this non-server-action POST: browsers always send Origin on POST.
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(publicEnv.NEXT_PUBLIC_APP_URL).origin) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const supabase = await createClient();
  await supabase.auth.signOut();
  return NextResponse.redirect(new URL("/", request.url), 303);
}
