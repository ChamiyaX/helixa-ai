/**
 * Envelope encryption for secrets stored at rest (e.g. Meta business tokens).
 *
 * - A fresh 256-bit data key (DEK) encrypts each value with AES-256-GCM.
 * - The DEK is wrapped (AES-256-GCM) by the key-encryption key (KEK) from env.
 * - Associated data (AAD) binds the ciphertext to its owner (tenant + purpose),
 *   so a ciphertext copied to another tenant's row fails to decrypt.
 * - The KEK version is stored with the ciphertext; old versions stay in the
 *   keyring so values can be decrypted and re-encrypted during rotation.
 *
 * Format: "hx1.<kekVersion>.<base64url(json)>". Never log plaintext or keys.
 */
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";

const ALGO = "aes-256-gcm";
const PREFIX = "hx1";

export type Keyring = {
  activeVersion: number;
  keys: ReadonlyMap<number, Buffer>;
};

export class CryptoConfigError extends Error {
  override name = "CryptoConfigError";
}
export class DecryptionError extends Error {
  override name = "DecryptionError";
  constructor() {
    // Deliberately generic: never reveal which part failed.
    super("Unable to decrypt value.");
  }
}

function decodeKey(base64: string, label: string): Buffer {
  const key = Buffer.from(base64, "base64");
  if (key.length !== 32) throw new CryptoConfigError(`${label} must be 32 bytes (base64).`);
  return key;
}

/**
 * Build a keyring from env-style values.
 * @param active   base64 KEK used for new encryptions
 * @param version  its version number
 * @param previous optional "version:base64,version:base64" list of retired KEKs
 */
export function createKeyring(active: string, version: number, previous = ""): Keyring {
  if (!Number.isInteger(version) || version < 1) {
    throw new CryptoConfigError("Key version must be a positive integer.");
  }
  const keys = new Map<number, Buffer>([[version, decodeKey(active, "Active key")]]);
  for (const entry of previous
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [v, k] = entry.split(":");
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || !k) {
      throw new CryptoConfigError("Previous keys must look like 'version:base64'.");
    }
    if (keys.has(n)) throw new CryptoConfigError(`Duplicate key version ${n}.`);
    keys.set(n, decodeKey(k, `Key version ${n}`));
  }
  return { activeVersion: version, keys };
}

/** A random 32-byte key, base64 — for local setup scripts and rotation. */
export function generateKey(): string {
  return randomBytes(32).toString("base64");
}

type Envelope = { iv: string; ct: string; tag: string; dk: string; dkIv: string; dkTag: string };

function seal(key: Buffer, plaintext: Buffer, aad: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, ct, tag: cipher.getAuthTag() };
}

function open(key: Buffer, iv: Buffer, ct: Buffer, tag: Buffer, aad: Buffer): Buffer {
  const decipher = createDecipheriv(ALGO, key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function encrypt(keyring: Keyring, plaintext: string, context: string): string {
  if (!context) throw new CryptoConfigError("An encryption context is required.");
  const kek = keyring.keys.get(keyring.activeVersion);
  if (!kek) throw new CryptoConfigError("Active key missing from keyring.");
  const aad = Buffer.from(`${PREFIX}|${keyring.activeVersion}|${context}`, "utf8");

  const dek = randomBytes(32);
  try {
    const data = seal(dek, Buffer.from(plaintext, "utf8"), aad);
    const wrapped = seal(kek, dek, aad);
    const envelope: Envelope = {
      iv: data.iv.toString("base64url"),
      ct: data.ct.toString("base64url"),
      tag: data.tag.toString("base64url"),
      dk: wrapped.ct.toString("base64url"),
      dkIv: wrapped.iv.toString("base64url"),
      dkTag: wrapped.tag.toString("base64url"),
    };
    const body = Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
    return `${PREFIX}.${keyring.activeVersion}.${body}`;
  } finally {
    dek.fill(0);
  }
}

/** The KEK version a stored value was encrypted with (for rotation reports). */
export function keyVersionOf(value: string): number | null {
  const [prefix, version] = value.split(".");
  const n = Number(version);
  return prefix === PREFIX && Number.isInteger(n) ? n : null;
}

export function decrypt(keyring: Keyring, value: string, context: string): string {
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) throw new DecryptionError();
  const version = Number(parts[1]);
  const kek = keyring.keys.get(version);
  if (!kek) throw new DecryptionError();
  const aad = Buffer.from(`${PREFIX}|${version}|${context}`, "utf8");
  let dek: Buffer | undefined;
  try {
    const env = JSON.parse(Buffer.from(parts[2]!, "base64url").toString("utf8")) as Envelope;
    const b = (s: string) => Buffer.from(s, "base64url");
    dek = open(kek, b(env.dkIv), b(env.dk), b(env.dkTag), aad);
    return open(dek, b(env.iv), b(env.ct), b(env.tag), aad).toString("utf8");
  } catch {
    throw new DecryptionError();
  } finally {
    dek?.fill(0);
  }
}

/** Re-encrypt with the active key (no-op result if already current). */
export function reencrypt(keyring: Keyring, value: string, context: string): string {
  if (keyVersionOf(value) === keyring.activeVersion) return value;
  return encrypt(keyring, decrypt(keyring, value, context), context);
}

/** Constant-time string comparison for secrets (tokens, signatures). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) {
    // Compare against itself to keep timing independent of where lengths differ.
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

const SECRET_KEY_PATTERN =
  /(token|secret|password|passwd|authorization|cookie|signature|ciphertext|proof|kek|api_?key|private_?key)/i;
/** Keys that are secrets only as an exact name (e.g. the OAuth "code"). */
const SECRET_EXACT_KEYS = new Set(["code", "key", "state"]);

/**
 * Deep-copy an object for logging with secret-looking fields replaced.
 * Also masks bearer tokens and Meta-style access tokens inside strings.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[depth]";
  if (typeof value === "string") {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]")
      .replace(/\bEA[A-Za-z0-9]{20,}\b/g, "[redacted-token]")
      .replace(/(access_token|client_secret|code|appsecret_proof)=([^&\s]+)/g, "$1=[redacted]");
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] =
        SECRET_KEY_PATTERN.test(k) || SECRET_EXACT_KEYS.has(k.toLowerCase())
          ? "[redacted]"
          : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}
