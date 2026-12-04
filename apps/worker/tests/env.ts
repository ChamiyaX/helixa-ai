import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]!] = m[2]!.replace(/^"|"$/g, "");
  }
  return out;
}

/** Local-only settings written by `npm run setup`. */
export function localEnv() {
  const web = readEnvFile(path.resolve(import.meta.dirname, "..", "..", "web", ".env.local"));
  const worker = readEnvFile(path.resolve(import.meta.dirname, "..", ".env.local"));
  const get = (k: string) => process.env[k] ?? worker[k] ?? web[k];
  const supabaseUrl = get("NEXT_PUBLIC_SUPABASE_URL");
  const anonKey = get("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) {
    throw new Error("Supabase env missing. Run `npm run setup` (Docker required) first.");
  }
  return {
    supabaseUrl,
    anonKey,
    // Local-only login created by supabase/seed.sql.
    workerDatabaseUrl:
      get("WORKER_DATABASE_URL") ??
      "postgresql://helixa_worker_local:helixa-worker-local-dev@127.0.0.1:54322/postgres",
  };
}

export const SEED_PASSWORD = "HelixaDev2026!"; // local seed only
