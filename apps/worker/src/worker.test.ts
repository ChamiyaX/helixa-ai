import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { safeError } from "./deps";
import { createLogger } from "./logger";
import { sha256Hex } from "./processors/ingest";

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  return { log: createLogger("info", stream), text: () => lines.join("") };
}

describe("worker logging", () => {
  it("never writes tokens, codes or secrets", () => {
    const { log, text } = capture();
    log.info(
      {
        token: "EAAG-secret-token",
        code: "short-lived-code",
        data: { accessToken: "EAAB-other", app_secret: "s3cr3t-app-secret", phone: "kept" },
        headers: { authorization: "Bearer abc.def" },
      },
      "finalize",
    );
    const out = text();
    for (const secret of [
      "EAAG-secret-token",
      "short-lived-code",
      "EAAB-other",
      "s3cr3t-app-secret",
      "abc.def",
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("kept");
  });
});

describe("safeError", () => {
  it("strips bearer tokens and OAuth parameters from error messages", () => {
    const msg = safeError(
      new Error(
        "GET /oauth?client_secret=zzz&code=yyy&access_token=xxx failed with Bearer EAAtoken",
      ),
    );
    expect(msg).not.toMatch(/zzz|yyy|xxx|EAAtoken/);
    expect(msg).toContain("client_secret=[redacted]");
  });

  it("caps the message length", () => {
    expect(safeError("x".repeat(1000))).toHaveLength(300);
  });
});

describe("sha256Hex", () => {
  it("is stable so duplicate webhook bodies dedupe", () => {
    expect(sha256Hex("{}")).toBe(sha256Hex("{}"));
    expect(sha256Hex("{}")).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex("{}")).not.toBe(sha256Hex("{ }"));
  });
});

describe("knowledge: storage path guard and error mapping", async () => {
  const { assertKnowledgePath, StorageError } = await import("./knowledge/storage");
  const { toFailure } = await import("./processors/knowledge");
  const { EmbeddingError } = await import("@helixa/ai/embeddings");
  const { BlockedUrlError } = await import("@helixa/ingest/safe-fetch");
  const t = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const ok = `tenant/${t}/uploads/33333333-3333-4333-8333-333333333333.pdf`;

  it("only accepts the job tenant's upload paths", () => {
    expect(() => assertKnowledgePath(ok, t)).not.toThrow();
    for (const bad of [
      `tenant/${other}/uploads/33333333-3333-4333-8333-333333333333.pdf`,
      `tenant/${t}/uploads/../../secrets.pdf`,
      `tenant/${t}/other/33333333-3333-4333-8333-333333333333.pdf`,
      `tenant/${t}/uploads/33333333-3333-4333-8333-333333333333.exe`,
    ]) {
      expect(() => assertKnowledgePath(bad, t)).toThrow(StorageError);
    }
  });

  it("maps errors to stored codes without leaking raw details", () => {
    expect(toFailure(new BlockedUrlError("private address"))).toMatchObject({
      code: "URL_BLOCKED",
      retryable: false,
    });
    expect(toFailure(new EmbeddingError("rate_limit", "slow down", 429))).toMatchObject({
      code: "AI_RATE_LIMIT",
      retryable: true,
    });
    expect(toFailure(new StorageError("The uploaded file is missing.", 404)).code).toBe(
      "FILE_MISSING",
    );
    const unknown = toFailure(new Error("connect ECONNREFUSED 10.0.0.5:5432 password=hunter2"));
    expect(unknown).toMatchObject({ code: "INDEX_FAILED", retryable: true });
    expect(unknown.message).not.toMatch(/hunter2|10\.0\.0\.5/);
  });
});
