import "server-only";
import { parseBaileysWebEnv, type BaileysWebEnv } from "@helixa/config/env";

let cached: BaileysWebEnv | undefined;

/** Optional, experimental WhatsApp Web (Baileys) provider flags (off by default). */
export function baileysEnv(): BaileysWebEnv {
  cached ??= parseBaileysWebEnv(process.env);
  return cached;
}
