/**
 * Webhook authenticity (Graph API webhooks, "X-Hub-Signature-256").
 * Meta signs the raw request body with the App Secret using SHA-256 (HMAC);
 * verification must use the exact raw bytes, before any JSON parsing.
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "@helixa/crypto";

export const SIGNATURE_HEADER = "x-hub-signature-256";

export function signBody(rawBody: string | Buffer, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
}

export function verifySignature(
  rawBody: string | Buffer,
  header: string | null | undefined,
  appSecret: string,
): boolean {
  if (!header || !appSecret) return false;
  const value = header.trim();
  if (!/^sha256=[0-9a-f]{64}$/i.test(value)) return false;
  return safeEqual(value.toLowerCase(), signBody(rawBody, appSecret));
}

/**
 * Subscription handshake (GET): returns the challenge to echo back,
 * or null when the request must be rejected.
 */
export function verifySubscription(params: URLSearchParams, verifyToken: string): string | null {
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");
  if (mode !== "subscribe" || !token || !challenge || !verifyToken) return null;
  if (!safeEqual(token, verifyToken)) return null;
  // Echo only a sane challenge value (Meta sends digits).
  return /^[A-Za-z0-9_-]{1,128}$/.test(challenge) ? challenge : null;
}
