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
