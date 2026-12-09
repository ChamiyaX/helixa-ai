/**
 * API-level isolation tests against the local Supabase stack (PostgREST + Auth),
 * using real user sessions exactly as the web app does.
 * Requires: Docker + `npm run setup` (seeded database).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

/** Phase 2 RPCs. These tests never change seeded data (denials and no-op updates only). */
describe("settings and ownership RPC authorization", () => {
  let beta: SupabaseClient<Database>;
  let acmeAgent: SupabaseClient<Database>;
  let acmeAdmin: SupabaseClient<Database>;
  let acmeOwner: SupabaseClient<Database>;

  beforeAll(async () => {
    [beta, acmeAgent, acmeAdmin, acmeOwner] = await Promise.all([
      signedIn("owner@beta.test"),
      signedIn("agent@acme.test"),
      signedIn("admin@acme.test"),
      signedIn("owner@acme.test"),
    ]);
  });

  const settingsArgs = {
    p_tenant: SEED.acmeTenantId,
    p_name: "Pwned",
    p_timezone: "UTC",
    p_default_language: "en",
    p_echo_handover: false,
  };

  it("other tenants cannot change settings or ownership", async () => {
    const settings = await beta.rpc("update_tenant_settings", settingsArgs);
    expect(settings.error?.code).toBe("HX003");
    const transfer = await beta.rpc("transfer_ownership", {
      p_tenant: SEED.acmeTenantId,
      p_new_owner: SEED.betaOwnerId,
    });
    expect(transfer.error?.code).toBe("HX003");
  });

  it("agents cannot change settings; admins cannot transfer ownership", async () => {
    const settings = await acmeAgent.rpc("update_tenant_settings", settingsArgs);
    expect(settings.error?.code).toBe("HX003");
    const transfer = await acmeAdmin.rpc("transfer_ownership", {
      p_tenant: SEED.acmeTenantId,
      p_new_owner: SEED.acmeAdminId,
    });
    expect(transfer.error?.code).toBe("HX003");
  });

  it("admins may save settings (no-op save leaves no audit entry)", async () => {
    const { data: tenant } = await acmeAdmin
      .from("tenants")
      .select("name")
      .eq("id", SEED.acmeTenantId)
      .single();
    const { data: s } = await acmeAdmin
      .from("tenant_settings")
      .select("timezone, default_language, echo_handover_enabled")
      .eq("tenant_id", SEED.acmeTenantId)
      .single();
    const { data, error } = await acmeAdmin.rpc("update_tenant_settings", {
      p_tenant: SEED.acmeTenantId,
      p_name: tenant!.name,
      p_timezone: s!.timezone,
      p_default_language: s!.default_language,
      p_echo_handover: s!.echo_handover_enabled,
    });
    expect(error).toBeNull();
    expect(data).toEqual({ changed: false });
  });

  it("owners cannot transfer to non-members or to themselves", async () => {
    const outsider = await acmeOwner.rpc("transfer_ownership", {
      p_tenant: SEED.acmeTenantId,
      p_new_owner: SEED.betaOwnerId,
    });
    expect(outsider.error?.code).toBe("HX007");
    const self = await acmeOwner.rpc("transfer_ownership", {
      p_tenant: SEED.acmeTenantId,
      p_new_owner: SEED.acmeOwnerId,
    });
    expect(self.error?.code).toBe("HX008");
  });

  it("users can only edit their own profile name and locale", async () => {
    const other = await acmeAgent
      .from("profiles")
      .update({ display_name: "Pwned" })
      .eq("id", SEED.acmeOwnerId)
      .select("id");
    expect(other.data ?? []).toEqual([]);
    const email = await acmeAgent
      .from("profiles")
      .update({ email: "x@evil.test" })
      .eq("id", SEED.acmeOwnerId);
    expect(email.error?.code).toBe("42501");
  });
});

describe("audit log keyset pagination", () => {
  // The throwaway workspace is removed afterwards (LOCAL superuser, well-known local default):
  // the seeded owner may have only one unpaid workspace, so leaving it would block the next run.
  const made: string[] = [];
  afterAll(async () => {
    const admin = postgres(
      process.env.ADMIN_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      { max: 1, onnotice: () => {} },
    );
    try {
      await admin`delete from public.tenants where id = any(${made}::uuid[])`;
    } finally {
      await admin.end({ timeout: 5 });
    }
  });

  it("the cursor filter used by the audit page pages without overlap", async () => {
    // A throwaway workspace so seeded tenants are never modified.
    const owner = await signedIn("owner@acme.test");
    const created = await owner.rpc("create_tenant", {
      p_name: "Integration Audit",
      p_slug: `itest-audit-${Date.now()}`,
    });
    expect(created.error).toBeNull();
    const tenantId = (created.data as { id: string }).id;
    made.push(tenantId);
    // A new workspace is on the trial, which allows one person: invitations need a larger plan.
    const admin = postgres(
      process.env.ADMIN_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
      { max: 1, onnotice: () => {} },
    );
    try {
      await admin`update public.subscriptions set plan_id = 'growth' where tenant_id = ${tenantId}`;
    } finally {
      await admin.end({ timeout: 5 });
    }
    for (const n of [1, 2, 3]) {
      const invite = await owner.rpc("create_invitation", {
        p_tenant: tenantId,
        p_email: `pager-${n}@example.test`,
        p_role: "viewer",
      });
      expect(invite.error).toBeNull();
    }

    const base = () =>
      owner
        .from("audit_logs")
        .select("id, created_at")
        .eq("tenant_id", tenantId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });
    const { data: all, error } = await base();
    expect(error).toBeNull();
    expect(all).toHaveLength(4);

    // Walk the log one row at a time using the same cursor filter as the audit page.
    const seen: string[] = [all![0]!.id];
    let cursor = all![0]!;
    for (;;) {
      const { data: page, error: pageError } = await base()
        .or(
          `created_at.lt."${cursor.created_at}",and(created_at.eq."${cursor.created_at}",id.lt.${cursor.id})`,
        )
        .limit(1);
      expect(pageError).toBeNull();
      if (!page || page.length === 0) break;
      seen.push(page[0]!.id);
      cursor = page[0]!;
    }
    expect(seen).toEqual(all!.map((r) => r.id));
  });
});

describe("WhatsApp data and RPC authorization", () => {
  let beta: SupabaseClient<Database>;
  let acmeAgent: SupabaseClient<Database>;
  let acmeViewer: SupabaseClient<Database>;

  beforeAll(async () => {
    beta = await signedIn("owner@beta.test");
    acmeAgent = await signedIn("agent@acme.test");
    acmeViewer = await signedIn("viewer@acme.test");
  });

  it("users can never read stored credentials or signup sessions", async () => {
    for (const table of ["encrypted_credentials", "meta_signup_sessions"] as const) {
      const { data, error } = await beta.from(table).select("*");
      expect(data ?? []).toHaveLength(0);
      expect(error?.code).toBe("42501");
    }
  });

  it("raw webhook payloads are not readable by users", async () => {
    const { error } = await beta.from("webhook_events").select("payload").limit(1);
    expect(error?.code).toBe("42501");
  });

  it("WhatsApp tables do not leak across tenants", async () => {
    for (const table of [
      "whatsapp_connections",
      "contacts",
      "conversations",
      "messages",
    ] as const) {
      const { data, error } = await beta
        .from(table)
        .select("id")
        .eq("tenant_id", SEED.acmeTenantId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
  });

  it("users cannot connect, disconnect or start signup for another tenant", async () => {
    const start = await beta.rpc("start_whatsapp_signup", { p_tenant: SEED.acmeTenantId });
    expect(start.error?.code).toBe("HX003");
    const disconnect = await beta.rpc("disconnect_whatsapp", { p_tenant: SEED.acmeTenantId });
    expect(disconnect.error?.code).toBe("HX003");
    const begin = await beta.rpc("begin_whatsapp_connection", {
      p_tenant: SEED.acmeTenantId,
      p_state: "0".repeat(64),
      p_business_id: "",
      p_messaging_account_id: "1",
      p_phone_number_id: "2",
      p_is_mock: true,
    });
    expect(begin.error?.code).toBe("HX003");
  });

  it("agents and viewers cannot manage WhatsApp in their own tenant", async () => {
    for (const client of [acmeAgent, acmeViewer]) {
      const { error } = await client.rpc("start_whatsapp_signup", { p_tenant: SEED.acmeTenantId });
      expect(error?.code).toBe("HX003");
    }
  });

  it("sending to an unknown or foreign conversation is rejected", async () => {
    const { error } = await beta.rpc("send_text_message", {
      p_conversation: "00000000-0000-4000-8000-000000000000",
      p_body: "hello",
    });
    expect(error?.code).toBe("HX003");
  });
});

describe("inbox RPC authorization", () => {
  const foreign = "00000000-0000-4000-8000-000000000000";
  let beta: SupabaseClient<Database>;

  beforeAll(async () => {
    beta = await signedIn("owner@beta.test");
  });

  it("every conversation RPC refuses a conversation the caller cannot see", async () => {
    const calls = [
      beta.rpc("take_over_conversation", { p_conversation: foreign }),
      beta.rpc("resume_ai", { p_conversation: foreign }),
      beta.rpc("add_internal_note", { p_conversation: foreign, p_body: "x" }),
      beta.rpc("set_conversation_status", { p_conversation: foreign, p_status: "resolved" }),
      beta.rpc("assign_conversation", { p_conversation: foreign, p_user: SEED.acmeOwnerId }),
      beta.rpc("mark_conversation_read", { p_conversation: foreign }),
    ];
    for (const { error } of await Promise.all(calls)) expect(error?.code).toBe("HX003");
  });

  it("search never returns another tenant's conversations", async () => {
    const { data, error } = await beta.rpc("search_conversations", {
      p_tenant: SEED.acmeTenantId,
      p_query: "hello",
      p_limit: 50,
    });
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("notes and the handover trail are read-only and tenant-scoped", async () => {
    const notes = await beta.from("internal_notes").select("id").eq("tenant_id", SEED.acmeTenantId);
    expect(notes.data).toEqual([]);
    const events = await beta
      .from("conversation_events")
      .select("id")
      .eq("tenant_id", SEED.acmeTenantId);
    expect(events.data).toEqual([]);
    const insert = await beta
      .from("internal_notes")
      .insert({ tenant_id: SEED.acmeTenantId, conversation_id: foreign, body: "x" });
    expect(insert.error?.code).toBe("42501");
  });
});
