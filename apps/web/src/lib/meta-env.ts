import "server-only";
import { parseWebMetaEnv, type WebMetaEnv } from "@helixa/config/env";

let cached: WebMetaEnv | undefined;

/** Server-only WhatsApp/Meta configuration (validated on first use). */
export function metaEnv(): WebMetaEnv {
  cached ??= parseWebMetaEnv(process.env);
  return cached;
}
