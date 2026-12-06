import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  parseGoogleAuthEnv,
  parsePublicEnv,
  parseServerEnv,
  parseWebMetaEnv,
  parseWorkerEnv,
} from "./env";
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

describe("Meta / worker env", () => {
  const base = {
    META_APP_SECRET: "s".repeat(32),
    META_WEBHOOK_VERIFY_TOKEN: "v".repeat(32),
    REDIS_URL: "redis://localhost:6379",
  };

  it("allows the mock in development without Meta app ids", () => {
    const env = parseWebMetaEnv({ ...base, META_USE_MOCK: "true" });
    expect(env.META_USE_MOCK).toBe(true);
    expect(env.META_GRAPH_API_VERSION).toBe("v27.0");
    expect(env.META_EMBEDDED_SIGNUP_VERSION).toBe("v5");
  });

  it("refuses the mock in production and staging", () => {
    for (const APP_ENV of ["production", "staging"]) {
      expect(() =>
        parseWebMetaEnv({
          ...base,
          APP_ENV,
          META_USE_MOCK: "true",
          META_APP_ID: "1",
          META_EMBEDDED_SIGNUP_CONFIG_ID: "2",
        }),
      ).toThrow(/META_USE_MOCK/);
    }
  });

  it("requires real Meta app ids when not mocking", () => {
    expect(() => parseWebMetaEnv(base)).toThrow(/META_APP_ID/);
    expect(
      parseWebMetaEnv({ ...base, META_APP_ID: "123", META_EMBEDDED_SIGNUP_CONFIG_ID: "456" })
        .META_USE_MOCK,
    ).toBe(false);
  });

  it("validates worker settings without echoing secrets", () => {
    const secret = "postgres-password-that-must-not-leak";
    try {
      parseWorkerEnv({
        ...base,
        META_USE_MOCK: "true",
        WORKER_DATABASE_URL: `nope-${secret}`,
        ENCRYPTION_KEK_BASE64: "short",
      });
      expect.unreachable();
    } catch (e) {
      const message = (e as Error).message;
      expect(message).toContain("WORKER_DATABASE_URL");
      expect(message).toContain("ENCRYPTION_KEK_BASE64");
      expect(message).not.toContain(secret);
    }
    const ok = parseWorkerEnv(workerBase);
    expect(ok.ENCRYPTION_KEK_VERSION).toBe(1);
    expect(ok.WORKER_HEALTH_PORT).toBe(8081);
    expect(ok.AI_EMBEDDING_MODEL).toBe("text-embedding-3-small");
  });

  it("has safe AI reply defaults and validates the AI settings", () => {
    const ok = parseWorkerEnv(workerBase);
    expect(ok.AI_CHAT_MODEL).toBe("gpt-5.4-mini");
    expect(ok.AI_REASONING_EFFORT).toBeUndefined();
    expect(ok.AI_MIN_SIMILARITY).toBeUndefined();
    expect(parseWorkerEnv({ ...workerBase, AI_MIN_SIMILARITY: "0.3" }).AI_MIN_SIMILARITY).toBe(0.3);
    expect(() => parseWorkerEnv({ ...workerBase, AI_MIN_SIMILARITY: "2" })).toThrow(
      /AI_MIN_SIMILARITY/,
    );
    expect(() => parseWorkerEnv({ ...workerBase, AI_REASONING_EFFORT: "low; drop" })).toThrow(
      /AI_REASONING_EFFORT/,
    );
  });

  const workerBase = {
    ...base,
    META_USE_MOCK: "true",
    AI_USE_MOCK: "true",
    WORKER_DATABASE_URL: "postgresql://u:p@127.0.0.1:54322/postgres",
    ENCRYPTION_KEK_BASE64: Buffer.alloc(32, 1).toString("base64"),
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key-for-tests",
  };

  it("requires an OpenAI key unless mock embeddings are on", () => {
    expect(() => parseWorkerEnv({ ...workerBase, AI_USE_MOCK: "false" })).toThrow(/OPENAI_API_KEY/);
    expect(
      parseWorkerEnv({ ...workerBase, AI_USE_MOCK: "false", OPENAI_API_KEY: "k" }).AI_USE_MOCK,
    ).toBe(false);
  });

  it("refuses mock embeddings and a missing malware scanner when deployed", () => {
    const prod = { ...workerBase, APP_ENV: "production", META_USE_MOCK: "false", META_APP_ID: "1" };
    expect(() => parseWorkerEnv(prod)).toThrow(/AI_USE_MOCK/);
    expect(() => parseWorkerEnv({ ...prod, AI_USE_MOCK: "false", OPENAI_API_KEY: "k" })).toThrow(
      /CLAMAV_HOST/,
    );
    expect(
      parseWorkerEnv({ ...prod, AI_USE_MOCK: "false", OPENAI_API_KEY: "k", CLAMAV_HOST: "clamav" })
        .CLAMAV_PORT,
    ).toBe(3310);
  });
});

describe("Google sign-in env", () => {
  it("is off unless explicitly true", () => {
    expect(parseGoogleAuthEnv({}).AUTH_GOOGLE_ENABLED).toBe(false);
    expect(parseGoogleAuthEnv({ AUTH_GOOGLE_ENABLED: "" }).AUTH_GOOGLE_ENABLED).toBe(false);
    expect(parseGoogleAuthEnv({ AUTH_GOOGLE_ENABLED: "true" }).AUTH_GOOGLE_ENABLED).toBe(true);
    expect(() => parseGoogleAuthEnv({ AUTH_GOOGLE_ENABLED: "yes" })).toThrow(EnvValidationError);
  });
});
