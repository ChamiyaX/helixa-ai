import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env";
import { redisReachable } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Health check. Never returns configuration values or secrets.
 *   ?probe=live  → 200 while the process answers (container liveness).
 *   default      → 200 only when Supabase Auth and Redis answer, else 503.
 */
export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get("probe") === "live") {
    return NextResponse.json({ status: "ok" }, { headers: NO_STORE });
  }
  const checks: Record<string, "ok" | "fail"> = {};
  const [auth, redis] = await Promise.allSettled([
    fetch(new URL("/auth/v1/health", publicEnv.NEXT_PUBLIC_SUPABASE_URL), {
      headers: { apikey: publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY },
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    }).then((r) => r.ok),
    redisReachable(),
  ]);
  checks.auth = auth.status === "fulfilled" && auth.value ? "ok" : "fail";
  checks.redis = redis.status === "fulfilled" && redis.value ? "ok" : "fail";
  const healthy = Object.values(checks).every((v) => v === "ok");
  return NextResponse.json(
    { status: healthy ? "ok" : "degraded", checks, time: new Date().toISOString() },
    { status: healthy ? 200 : 503, headers: NO_STORE },
  );
}
