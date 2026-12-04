import { describe, expect, it } from "vitest";
import { EnvValidationError, parsePublicEnv, parseServerEnv } from "./env";
import { brand } from "./brand";

describe("parsePublicEnv", () => {
  it("accepts a valid configuration", () => {
    const env = parsePublicEnv({
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "x".repeat(40),
    });
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe("http://127.0.0.1:54321");
  });

  it("reports missing variables by name without leaking values", () => {
    const secretLooking = "super-secret-value-that-must-not-leak";
    try {
      parsePublicEnv({ NEXT_PUBLIC_APP_URL: secretLooking });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(EnvValidationError);
      const message = (e as Error).message;
      expect(message).toContain("NEXT_PUBLIC_SUPABASE_URL");
      expect(message).not.toContain(secretLooking);
    }
  });
});

describe("parseServerEnv", () => {
  it("defaults APP_ENV to development", () => {
    expect(parseServerEnv({}).APP_ENV).toBe("development");
  });

  it("rejects unknown APP_ENV values", () => {
    expect(() => parseServerEnv({ APP_ENV: "prod" })).toThrow(EnvValidationError);
  });
});

describe("brand", () => {
  it("uses the Helixa AI product name", () => {
    expect(brand.productName).toBe("Helixa AI");
  });
});
