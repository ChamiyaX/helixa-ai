import { describe, expect, it } from "vitest";
import {
  CryptoConfigError,
  DecryptionError,
  createKeyring,
  decrypt,
  encrypt,
  generateKey,
  keyVersionOf,
  redact,
  reencrypt,
  safeEqual,
} from "./index";

const k1 = generateKey();
const k2 = generateKey();

describe("envelope encryption", () => {
  const ring = createKeyring(k1, 1);

  it("round-trips and never contains the plaintext", () => {
    const secret = "EAAGexampleTokenValue1234567890";
    const box = encrypt(ring, secret, "tenant:a|meta_business_token");
    expect(box.startsWith("hx1.1.")).toBe(true);
    expect(box).not.toContain(secret);
    expect(decrypt(ring, box, "tenant:a|meta_business_token")).toBe(secret);
  });

  it("uses a fresh data key and IV every time", () => {
    expect(encrypt(ring, "same", "ctx")).not.toBe(encrypt(ring, "same", "ctx"));
  });

  it("fails closed on a different context (copied to another tenant)", () => {
    const box = encrypt(ring, "secret", "tenant:a|meta_business_token");
    expect(() => decrypt(ring, box, "tenant:b|meta_business_token")).toThrow(DecryptionError);
  });

  it("fails closed on tampering", () => {
    const box = encrypt(ring, "secret", "ctx");
    const [p, v, body] = box.split(".");
    const env = JSON.parse(Buffer.from(body!, "base64url").toString());
    const ct = Buffer.from(env.ct, "base64url");
    ct[0] = ct[0]! ^ 1;
    env.ct = ct.toString("base64url");
    const tampered = `${p}.${v}.${Buffer.from(JSON.stringify(env)).toString("base64url")}`;
    expect(() => decrypt(ring, tampered, "ctx")).toThrow(DecryptionError);
    expect(() => decrypt(ring, "garbage", "ctx")).toThrow(DecryptionError);
    expect(() => decrypt(ring, box.replace("hx1.1.", "hx1.9."), "ctx")).toThrow(DecryptionError);
  });

  it("supports key rotation", () => {
    const old = encrypt(ring, "secret", "ctx");
    const rotated = createKeyring(k2, 2, `1:${k1}`);
    expect(decrypt(rotated, old, "ctx")).toBe("secret");
    const fresh = reencrypt(rotated, old, "ctx");
    expect(keyVersionOf(fresh)).toBe(2);
    expect(decrypt(rotated, fresh, "ctx")).toBe("secret");
    expect(reencrypt(rotated, fresh, "ctx")).toBe(fresh);
    // Without the old key the old value is unreadable.
    expect(() => decrypt(createKeyring(k2, 2), old, "ctx")).toThrow(DecryptionError);
  });

  it("validates key configuration", () => {
    expect(() => createKeyring("c2hvcnQ=", 1)).toThrow(CryptoConfigError);
    expect(() => createKeyring(k1, 0)).toThrow(CryptoConfigError);
    expect(() => createKeyring(k1, 1, "x")).toThrow(CryptoConfigError);
    expect(() => createKeyring(k1, 1, `1:${k2}`)).toThrow(CryptoConfigError);
    expect(() => encrypt(ring, "x", "")).toThrow(CryptoConfigError);
  });
});

describe("safeEqual", () => {
  it("compares strings", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("redact", () => {
  it("removes secrets from objects and strings", () => {
    const out = JSON.stringify(
      redact({
        access_token: "EAAGsecretsecretsecretsecret123",
        nested: {
          Authorization: "Bearer abc.def",
          note: "token EAAGsecretsecretsecretsecret123 here",
        },
        url: "https://graph.facebook.com/v27.0/oauth/access_token?client_id=1&client_secret=s3cr3t&code=c0de",
        list: [{ appSecret: "x" }],
        phone: "94771234567",
        code: "oauth-code-value",
        error_code: 131047,
      }),
    );
    expect(out).not.toContain("oauth-code-value");
    expect(out).toContain("131047");
    expect(out).not.toContain("EAAGsecret");
    expect(out).not.toContain("s3cr3t");
    expect(out).not.toContain("c0de");
    expect(out).not.toContain("abc.def");
    expect(out).toContain("94771234567");
  });
});
