import pino from "pino";
import { redact } from "@helixa/crypto";

/**
 * JSON logs. Every log object passes through redact() (tokens, secrets, codes,
 * bearer headers), and well-known secret paths are censored by pino as well.
 * Never log message bodies or webhook payloads.
 */
export function createLogger(level: string, destination?: pino.DestinationStream) {
  return pino(
    {
      level,
      base: { service: "helixa-worker" },
      redact: {
        paths: [
          "token",
          "accessToken",
          "code",
          "ciphertext",
          "*.token",
          "*.accessToken",
          "*.code",
          "*.ciphertext",
          "data.code",
        ],
        censor: "[redacted]",
      },
      formatters: {
        log: (obj) => redact(obj) as Record<string, unknown>,
      },
    },
    destination,
  );
}
export type Logger = ReturnType<typeof createLogger>;
