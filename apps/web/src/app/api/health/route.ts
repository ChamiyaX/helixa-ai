import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

/** Liveness + dependency check. Never returns configuration values or secrets. */
export async function GET() {
  const checks: Record<string, "ok" | "fail"> = {};
  try {
    const res = await fetch(new URL("/auth/v1/health", publicEnv.NEXT_PUBLIC_SUPABASE_URL), {
      headers: { apikey: publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY },
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    checks.auth = res.ok ? "ok" : "fail";
  } catch {
    checks.auth = "fail";
  }
  const healthy = Object.values(checks).every((v) => v === "ok");
  return NextResponse.json(
    { status: healthy ? "ok" : "degraded", checks, time: new Date().toISOString() },
    { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
