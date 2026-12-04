import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Load apps/web/.env.local (written by `npm run setup`) for tests. Local keys only. */
export function loadLocalEnv(): { url: string; anonKey: string; appUrl: string } {
  const file = path.resolve(import.meta.dirname, "..", "..", ".env.local");
  const fromFile: Record<string, string> = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) fromFile[m[1]!] = m[2]!.replace(/^"|"$/g, "");
    }
  }
  const get = (k: string) => process.env[k] ?? fromFile[k];
  const url = get("NEXT_PUBLIC_SUPABASE_URL");
  const anonKey = get("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  const appUrl = get("NEXT_PUBLIC_APP_URL") ?? "http://localhost:3000";
  if (!url || !anonKey) {
    throw new Error(
      "Supabase env missing. Run `npm run setup` (Docker required) before integration tests.",
    );
  }
  return { url, anonKey, appUrl };
}

/** Seeded local users (supabase/seed.sql). Test-only credentials. */
export const SEED_PASSWORD = "HelixaDev2026!";
export const SEED = {
  acmeTenantId: "00000000-0000-4000-b000-00000000000a",
  betaTenantId: "00000000-0000-4000-b000-00000000000b",
  acmeOwnerId: "00000000-0000-4000-a000-00000000a001",
  acmeAdminId: "00000000-0000-4000-a000-00000000a002",
  betaOwnerId: "00000000-0000-4000-a000-00000000b001",
} as const;
