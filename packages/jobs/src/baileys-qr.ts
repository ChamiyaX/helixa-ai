/**
 * Short-lived WhatsApp Web (Baileys) QR codes, shared between the baileys
 * service (writer) and the web app (reader, owner/admin only).
 *
 * A QR code is a credential for linking a device, so it is:
 *   - kept only in Redis, with a short TTL, and deleted as soon as the link
 *     opens, is cancelled, or fails (never in Postgres, URLs, logs or the browser's storage);
 *   - stored as a module matrix ("0"/"1" per module), not as the raw pairing string.
 * Redis persistence (AOF) may keep a copy on disk until the next rewrite; the
 * codes expire within a minute and are useless after linking (see docs/security.md).
 */
import { Redis } from "ioredis";
import { redisConnection } from "./index";

export const QR_TTL_SECONDS = 60;

export type QrMatrix = { size: number; modules: string; expiresAt: number };

const key = (connectionId: string) => `baileys:qr:${connectionId}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isQrMatrix(v: unknown): v is QrMatrix {
  const q = v as QrMatrix;
  return (
    typeof q === "object" &&
    q !== null &&
    Number.isInteger(q.size) &&
    q.size >= 21 &&
    q.size <= 177 &&
    typeof q.modules === "string" &&
    q.modules.length === q.size * q.size &&
    /^[01]+$/.test(q.modules) &&
    typeof q.expiresAt === "number"
  );
}

export async function writeQr(redis: Redis, connectionId: string, matrix: QrMatrix): Promise<void> {
  if (!UUID.test(connectionId) || !isQrMatrix(matrix)) throw new Error("Invalid QR data.");
  await redis.set(key(connectionId), JSON.stringify(matrix), "EX", QR_TTL_SECONDS);
}

export async function clearQr(redis: Redis, connectionId: string): Promise<void> {
  if (!UUID.test(connectionId)) return;
  await redis.del(key(connectionId));
}

export async function readQr(redis: Redis, connectionId: string): Promise<QrMatrix | null> {
  if (!UUID.test(connectionId)) return null;
  const raw = await redis.get(key(connectionId));
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isQrMatrix(parsed) && parsed.expiresAt > Date.now() ? parsed : null;
  } catch {
    return null;
  }
}

/** One short-lived connection for a web request (fails fast if Redis is down). */
export async function withRedis<T>(redisUrl: string, fn: (r: Redis) => Promise<T>): Promise<T> {
  const redis = new Redis({ ...(redisConnection(redisUrl) as object), lazyConnect: true });
  redis.on("error", () => {
    /* surfaced by the awaited command */
  });
  try {
    await redis.connect();
    return await fn(redis);
  } finally {
    redis.disconnect();
  }
}
