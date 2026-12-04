/**
 * API-level isolation tests against the local Supabase stack (PostgREST + Auth),
 * using real user sessions exactly as the web app does.
 * Requires: Docker + `npm run setup` (seeded database).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/lib/database.types";
import { SEED, SEED_PASSWORD, loadLocalEnv } from "../helpers/env";

const env = loadLocalEnv();

function anonClient(): SupabaseClient<Database> {
  return createClient<Database>(env.url, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function signedIn(email: string): Promise<SupabaseClient<Database>> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({ email, password: SEED_PASSWORD });
  if (error) throw new Error(`Sign-in failed for ${email}: ${error.message}`);
  return client;
}

describe("tenant isolation over the Data API", () => {
  let beta: SupabaseClient<Database>;
  let acmeAgent: SupabaseClient<Database>;

  beforeAll(async () => {
    beta = await signedIn("owner@beta.test");
    acmeAgent = await signedIn("agent@acme.test");
  });

  it("anonymous requests cannot read tenant data", async () => {
    const { data, error } = await anonClient().from("tenants").select("id");
    expect(data ?? []).toHaveLength(0);
    expect(error?.code).toBe("42501");
  });

  it("a user only sees their own tenants", async () => {
    const { data, error } = await beta.from("tenants").select("slug");
    expect(error).toBeNull();
    expect(data?.map((t) => t.slug)).toEqual(["beta-stores"]);
  });

  it("a forged slug or tenant id returns no rows", async () => {
    const bySlug = await beta.from("tenants").select("id").eq("slug", "acme-lanka");
    expect(bySlug.data).toEqual([]);
    const members = await beta
      .from("tenant_memberships")
      .select("user_id")
      .eq("tenant_id", SEED.acmeTenantId);
    expect(members.data).toEqual([]);
    const audit = await beta.from("audit_logs").select("id").eq("tenant_id", SEED.acmeTenantId);
    expect(audit.data).toEqual([]);
    const profiles = await beta.from("profiles").select("id").eq("id", SEED.acmeOwnerId);
    expect(profiles.data).toEqual([]);
  });

  it("cross-tenant RPCs are rejected", async () => {
    const invite = await beta.rpc("create_invitation", {
      p_tenant: SEED.acmeTenantId,
      p_email: "attacker@example.test",
      p_role: "admin",
    });
    expect(invite.error?.code).toBe("HX003");

    const role = await beta.rpc("update_member_role", {
      p_tenant: SEED.acmeTenantId,
      p_user: SEED.acmeAdminId,
      p_role: "viewer",
    });
    expect(role.error?.code).toBe("HX003");

    const remove = await beta.rpc("remove_member", {
      p_tenant: SEED.acmeTenantId,
      p_user: SEED.acmeOwnerId,
    });
    expect(remove.error?.code).toBe("HX003");
  });

  it("direct table writes are denied", async () => {
    const insert = await beta
      .from("tenant_memberships")
      .insert({ tenant_id: SEED.acmeTenantId, user_id: SEED.betaOwnerId, role: "owner" });
    expect(insert.error?.code).toBe("42501");

    const update = await beta.from("tenants").update({ name: "pwned" }).eq("id", SEED.acmeTenantId);
    expect(update.error?.code).toBe("42501");
  });

  it("role checks apply inside a tenant", async () => {
    const invite = await acmeAgent.rpc("create_invitation", {
      p_tenant: SEED.acmeTenantId,
      p_email: "someone@example.test",
      p_role: "agent",
    });
    expect(invite.error?.code).toBe("HX003");

    const audit = await acmeAgent
      .from("audit_logs")
      .select("id")
      .eq("tenant_id", SEED.acmeTenantId);
    expect(audit.data).toEqual([]);

    const members = await acmeAgent
      .from("tenant_memberships")
      .select("user_id")
      .eq("tenant_id", SEED.acmeTenantId);
    expect(members.data?.length).toBe(5);
  });

  it("invitation token hashes are never exposed", async () => {
    const owner = await signedIn("owner@acme.test");
    const { error } = await owner.from("tenant_invitations").select("token_hash");
    expect(error?.code).toBe("42501");
  });
});
