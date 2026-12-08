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
    /** LOCAL service role key (worker storage access); written by `npm run setup`. */
    serviceRoleKey: get("SUPABASE_SERVICE_ROLE_KEY"),
    /** LOCAL superuser (well-known local default), for test setup that users cannot do. */
    adminDatabaseUrl:
      get("ADMIN_DATABASE_URL") ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    // Local-only login created by supabase/seed.sql.
    workerDatabaseUrl:
      get("WORKER_DATABASE_URL") ??
      "postgresql://helixa_worker_local:helixa-worker-local-dev@127.0.0.1:54322/postgres",
  };
}

export const SEED_PASSWORD = "HelixaDev2026!"; // local seed only

/**
 * A fresh, confirmed LOCAL test user per test file (via the local service role),
 * so repeated runs never hit the per-user workspace limit of the seeded logins.
 */
export async function freshOwner(label: string) {
  const { createClient } = await import("@supabase/supabase-js");
  const { randomBytes } = await import("node:crypto");
  const env = localEnv();
  if (!env.serviceRoleKey)
    throw new Error("SUPABASE_SERVICE_ROLE_KEY missing. Run `npm run setup`.");
  const admin = createClient(env.supabaseUrl, env.serviceRoleKey, {
    auth: { persistSession: false },
  });
  const email = `itest-${label}-${Date.now()}-${randomBytes(3).toString("hex")}@example.test`;
  // Random part plus a fixed tail so the password always has a lower-case letter,
  // an upper-case letter and a digit (Supabase's password policy); random base64url
  // alone lacks a digit about 1.7% of the time, which made CI flaky.
  const password = `${randomBytes(18).toString("base64url")}aA1`;
  const { error: e1 } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (e1) throw new Error(e1.message);
  const client = createClient(env.supabaseUrl, env.anonKey, { auth: { persistSession: false } });
  const { error: e2 } = await client.auth.signInWithPassword({ email, password });
  if (e2) throw new Error(e2.message);
  return client;
}

/**
 * The free plan includes one workspace per owner. A test that needs one user to
 * own several marks the ones made so far as paid for while it creates the next,
 * then puts their subscriptions back exactly as they were.
 */
export async function withRoomForAnotherWorkspace<T>(
  existingTenantIds: string[],
  create: () => PromiseLike<T>,
): Promise<T> {
  if (existingTenantIds.length === 0) return create();
  const { default: postgres } = await import("postgres");
  const admin = postgres(localEnv().adminDatabaseUrl, { max: 1, onnotice: () => {} });
  try {
    const before = await admin<
      { tenant_id: string; plan_id: string; status: string; trial_ends_at: Date | null }[]
    >`select tenant_id, plan_id, status, trial_ends_at from public.subscriptions
       where tenant_id = any(${existingTenantIds}::uuid[])`;
    await admin`update public.subscriptions set plan_id = 'growth', status = 'active', trial_ends_at = null
                 where tenant_id = any(${existingTenantIds}::uuid[])`;
    try {
      return await create();
    } finally {
      for (const s of before) {
        await admin`update public.subscriptions
                       set plan_id = ${s.plan_id}, status = ${s.status}, trial_ends_at = ${s.trial_ends_at}
                     where tenant_id = ${s.tenant_id}`;
      }
    }
  } finally {
    await admin.end({ timeout: 5 });
  }
}
