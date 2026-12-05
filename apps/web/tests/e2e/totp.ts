import { createHmac } from "node:crypto";

/**
 * LOCAL SEED ONLY: the TOTP key of the seeded platform admin's authenticator
 * (supabase/seed.sql). A public test value, never used outside the local stack.
 */
export const SEED_ADMIN_TOTP_SECRET = "JBSWY3DPEHPK3PXPHELIXALOCALTEST2";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 6238 code (SHA-1, 30 s step, 6 digits), as authenticator apps compute it. */
export function totp(secret: string, at = Date.now()): string {
  let bits = "";
  for (const c of secret.replace(/=+$/, "").toUpperCase()) {
    const v = BASE32.indexOf(c);
    if (v < 0) throw new Error("Not a base32 TOTP key");
    bits += v.toString(2).padStart(5, "0");
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const offset = h[h.length - 1]! & 0x0f;
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
