/**
 * Meta WhatsApp webhook endpoint.
 *
 * GET  — subscription handshake (hub.verify_token).
 * POST — verify X-Hub-Signature-256 over the RAW body with the App Secret,
 *        then hand the body to the queue and answer 200 quickly. Everything
 *        else (storage, dedupe, routing, processing) happens in the worker.
 *        If the queue is unavailable we answer 503 so Meta retries later.
 *
 * Never logs payloads, signatures or tokens.
 */
import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { SIGNATURE_HEADER, verifySignature, verifySubscription } from "@helixa/meta/signature";
import { jobs } from "@/lib/jobs";
import { metaEnv } from "@/lib/meta-env";
import { RATE_RULES, clientIpFrom, recordFailure, blockedNow } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Meta documents payloads up to 3 MB; allow some headroom. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const plain = (body: string, status: number) =>
  new NextResponse(body, {
    status,
    headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" },
  });

export async function GET(request: NextRequest) {
  const challenge = verifySubscription(
    request.nextUrl.searchParams,
    metaEnv().META_WEBHOOK_VERIFY_TOKEN,
  );
  return challenge ? plain(challenge, 200) : plain("Forbidden", 403);
}

export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return plain("Payload too large", 413);

  const raw = await request.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return plain("Payload too large", 413);

  if (!verifySignature(raw, request.headers.get(SIGNATURE_HEADER), metaEnv().META_APP_SECRET)) {
    // Only failed signatures count, so genuine Meta bursts are never limited.
    const limit = [{ rule: RATE_RULES.webhookBadSignatureIp, id: clientIpFrom(request.headers) }];
    const blocked = await blockedNow(limit);
    await recordFailure(limit);
    if (blocked) return plain("Too many requests", 429);
    console.warn("[webhooks/meta] rejected request with a missing or invalid signature");
    return plain("Invalid signature", 401);
  }

  try {
    await jobs().add("webhook.ingest", {
      body: raw,
      receivedAt: new Date().toISOString(),
      bodySha256: createHash("sha256").update(raw, "utf8").digest("hex"),
    });
  } catch {
    console.error("[webhooks/meta] queue unavailable; asking Meta to retry");
    return plain("Temporarily unavailable", 503);
  }
  return plain("OK", 200);
}
