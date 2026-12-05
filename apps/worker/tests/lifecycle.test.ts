/**
 * Phase 9 data lifecycle against the local Supabase stack (database, Storage,
 * RLS-bound worker role) and the LOCAL MOCK Graph API: workspace export,
 * customer erasure, message retention, workspace deletion (grace period,
 * cancel, purge) and alerts.
 * Requires: Docker + `npm run setup`.
 */
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createKeyring, decrypt, generateKey } from "@helixa/crypto";
import { MockEmbeddings } from "@helixa/ai/embeddings";
import { MockChat } from "@helixa/ai/chat";
import type { Enqueuer, JobMap, JobName } from "@helixa/jobs";
import { GraphClient } from "@helixa/meta/graph";
import { createMockGraphFetch, mockInboundWebhook, mockSignupIds } from "@helixa/meta/mock";
import { createSql, withTenant } from "../src/db";
import { createLogger } from "../src/logger";
import { tokenContext, type Deps } from "../src/deps";
import { finalizeConnection } from "../src/processors/connection";
import { ingestWebhook } from "../src/processors/ingest";
import { processEvent } from "../src/processors/process-event";
import {
  alertsFrom,
  buildExport,
  evaluateAlerts,
  purgeTenant,
  retention,
  type LifecycleDeps,
} from "../src/lifecycle/processors";
import { createLifecycleStorage } from "../src/lifecycle/storage";
import { reencryptCredentials } from "../src/lifecycle/reencrypt";
import { freshOwner, localEnv } from "./env";

const env = localEnv();
const sql = createSql(env.workerDatabaseUrl, 4);
// LOCAL superuser: only to move dates into the past and inspect results.
const admin = postgres(env.adminDatabaseUrl, { max: 1, onnotice: () => {} });

const queued: { name: JobName; data: unknown }[] = [];
const KEK_V1 = generateKey();
const enqueue: Enqueuer = {
  async add<K extends JobName>(name: K, data: JobMap[K]) {
    queued.push({ name, data });
  },
  async close() {},
};
const ai = { chat: new MockChat(), embeddings: new MockEmbeddings(), minSimilarity: 0.05, topK: 6 };
const deps: Deps = {
  sql,
  graph: new GraphClient({
    version: "v27.0",
    appId: "1",
    appSecret: "lifecycle-test-app-secret",
    fetch: createMockGraphFetch({}),
  }),
  keyring: createKeyring(KEK_V1, 1),
  enqueue,
  log: createLogger("silent"),
  mock: true,
  knowledge: {
    embeddings: ai.embeddings,
    storage: { download: () => Promise.reject(new Error("unused")), remove: async () => {} },
    scan: null,
  },
  ai,
};
const notifications: string[] = [];
const life: LifecycleDeps = {
  storage: createLifecycleStorage({ url: env.supabaseUrl, serviceRoleKey: env.serviceRoleKey! }),
  queueCounts: async () => ({}),
  alertWebhookUrl: "http://alerts.invalid/hook",
  fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
    notifications.push(JSON.parse(String(init?.body)).text as string);
    return new Response("ok");
  }) as typeof fetch,
};

type Workspace = {
  client: SupabaseClient;
  tenantId: string;
  slug: string;
  accountId: string;
  phoneNumberId: string;
};

async function rpc<T>(client: SupabaseClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw Object.assign(new Error(`${fn}: ${error.message}`), { code: error.code });
  return data as T;
}

async function workspace(label: string): Promise<Workspace> {
  const client = await freshOwner(label);
  const slug = `itest-${label}-${Date.now()}`;
  const { id: tenantId } = await rpc<{ id: string }>(client, "create_tenant", {
    p_name: `Lifecycle ${label}`,
    p_slug: slug,
  });
  const ids = mockSignupIds();
  const state = await rpc<string>(client, "start_whatsapp_signup", { p_tenant: tenantId });
  const connectionId = await rpc<string>(client, "begin_whatsapp_connection", {
    p_tenant: tenantId,
    p_state: state,
    p_business_id: ids.businessId,
    p_messaging_account_id: ids.accountId,
    p_phone_number_id: ids.phoneNumberId,
    p_is_mock: true,
  });
  expect(
    await finalizeConnection(
      deps,
      { tenantId, connectionId, code: "mock-code-ok" },
      { final: false },
    ),
  ).toBe("connected");
  return { client, tenantId, slug, accountId: ids.accountId, phoneNumberId: ids.phoneNumberId };
}

let seq = 0;
async function customerSays(w: Workspace, text: string) {
  const waId = `9478${String(Date.now()).slice(-5)}${String(++seq).padStart(2, "0")}`;
  const ids = await ingestWebhook(
    deps,
    JSON.stringify(
      mockInboundWebhook({
        accountId: w.accountId,
        phoneNumberId: w.phoneNumberId,
        from: { waId, bsuid: `LK.life.${waId}`, name: "Kasun" },
        text,
      }),
    ),
  );
  for (const id of ids) await processEvent(deps, id);
  return withTenant(sql, w.tenantId, async (tx) => {
    const [row] = await tx<{ contact_id: string; conversation_id: string }[]>`
      select c.id as contact_id, v.id as conversation_id
        from public.contacts c join public.conversations v on v.contact_id = c.id
       where c.wa_id = ${waId}`;
    return row!;
  });
}

let A: Workspace;
let B: Workspace;

beforeAll(async () => {
  A = await workspace("life-a");
  B = await workspace("life-b");
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
  await admin.end({ timeout: 5 });
});

describe("workspace data export", () => {
  it("builds a gzip JSON bundle only the owner can download, without secrets", async () => {
    await customerSays(A, "Export me: do you deliver to Kandy?");
    const exportId = await rpc<string>(A.client, "request_data_export", { p_tenant: A.tenantId });
    // One at a time.
    await expect(
      rpc(A.client, "request_data_export", { p_tenant: A.tenantId }),
    ).rejects.toMatchObject({ code: "HX035" });
    // Another workspace's owner cannot export A.
    await expect(
      rpc(B.client, "request_data_export", { p_tenant: A.tenantId }),
    ).rejects.toMatchObject({ code: "HX003" });

    expect(await buildExport(deps, life, { tenantId: A.tenantId, exportId })).toBe("ready");
    // A second run does nothing.
    expect(await buildExport(deps, life, { tenantId: A.tenantId, exportId })).toBe("skipped");

    const path = await rpc<string>(A.client, "record_export_download", { p_export: exportId });
    expect(path).toBe(`tenant/${A.tenantId}/exports/${exportId}.json.gz`);
    const { data: blob, error } = await A.client.storage.from("exports").download(path);
    expect(error).toBeNull();
    const text = gunzipSync(Buffer.from(await blob!.arrayBuffer())).toString("utf8");
    const bundle = JSON.parse(text);
    expect(bundle.format).toBe("helixa-ai-export");
    expect(bundle.workspace.workspace.slug).toBe(A.slug);
    expect(bundle.members).toHaveLength(1);
    expect(bundle.members[0].role).toBe("owner");
    expect(bundle.messages.some((m: { body: string }) => m.body?.includes("Kandy"))).toBe(true);
    expect(bundle.contacts).toHaveLength(1);
    expect(bundle.whatsapp_connections).toHaveLength(1);
    for (const secret of ["ciphertext", "token_hash", "file_path", "ip_hash", "state_hash"]) {
      expect(text).not.toContain(`"${secret}"`);
    }

    // B's owner can neither download the file nor learn its path.
    const other = await B.client.storage.from("exports").download(path);
    expect(other.error).not.toBeNull();
    await expect(
      rpc(B.client, "record_export_download", { p_export: exportId }),
    ).rejects.toMatchObject({ code: "HX003" });

    const [audit] = await admin<{ n: number }[]>`
      select count(*)::int as n from public.audit_logs
       where tenant_id = ${A.tenantId} and action in
         ('data_export.requested', 'data_export.ready', 'data_export.downloaded')`;
    expect(audit!.n).toBe(3);
  });

  it("expires the file after 7 days", async () => {
    const [e] = await admin<{ id: string; file_path: string }[]>`
      select id, file_path from public.data_exports where tenant_id = ${A.tenantId} and status = 'ready'`;
    await admin`update public.data_exports set expires_at = now() - interval '1 minute' where id = ${e!.id}`;
    const counts = await retention(deps, life);
    expect(counts.exports_expired).toBeGreaterThanOrEqual(1);
    const [after] = await admin<{ status: string; file_path: string | null }[]>`
      select status, file_path from public.data_exports where id = ${e!.id}`;
    expect(after).toEqual({ status: "expired", file_path: null });
    const [obj] = await admin<{ n: number }[]>`
      select count(*)::int as n from storage.objects where bucket_id = 'exports' and name = ${e!.file_path}`;
    expect(obj!.n).toBe(0);
  });
});

describe("customer erasure", () => {
  it("deletes the customer and their conversations, audited without personal data", async () => {
    const { contact_id, conversation_id } = await customerSays(A, "Please delete my data");
    // Leave the consent ledger (append-only) with a row for this customer.
    await rpc(A.client, "mark_contact_opted_out", {
      p_contact: contact_id,
      p_note: "asked",
    });
    await expect(
      rpc(B.client, "erase_contact", { p_tenant: A.tenantId, p_contact: contact_id }),
    ).rejects.toMatchObject({ code: "HX003" });
    await rpc(A.client, "erase_contact", { p_tenant: A.tenantId, p_contact: contact_id });

    const [left] = await admin<{ contacts: number; conversations: number; consents: number }[]>`
      select (select count(*)::int from public.contacts where id = ${contact_id}) as contacts,
             (select count(*)::int from public.conversations where id = ${conversation_id}) as conversations,
             (select count(*)::int from public.contact_consents where contact_id = ${contact_id}) as consents`;
    expect(left).toEqual({ contacts: 0, conversations: 0, consents: 0 });
    const [audit] = await admin<{ metadata: unknown }[]>`
      select metadata from public.audit_logs
       where tenant_id = ${A.tenantId} and action = 'contact.erased' and target_id = ${contact_id}`;
    expect(audit!.metadata).toEqual({});
    // The append-only ledger is still append-only outside a purge.
    const other = await customerSays(A, "Stop please");
    await rpc(A.client, "mark_contact_opted_out", { p_contact: other.contact_id, p_note: "asked" });
    await expect(
      admin`update public.contact_consents set evidence = null where tenant_id = ${A.tenantId}`,
    ).rejects.toThrow(/append-only/);
  });
});

describe("message retention", () => {
  it("deletes conversations inactive longer than the workspace's setting", async () => {
    const old = await customerSays(A, "An old conversation");
    const recent = await customerSays(A, "A recent conversation");
    await admin`update public.conversations set last_message_at = now() - interval '4 months',
                  created_at = now() - interval '4 months' where id = ${old.conversation_id}`;
    await expect(
      rpc(A.client, "set_message_retention", { p_tenant: A.tenantId, p_months: 1 }),
    ).rejects.toMatchObject({ code: "22023" });
    await rpc(A.client, "set_message_retention", { p_tenant: A.tenantId, p_months: 3 });
    await retention(deps, life);
    const rows = await admin<{ id: string }[]>`
      select id from public.conversations where id in (${old.conversation_id}, ${recent.conversation_id})`;
    expect(rows.map((r) => r.id)).toEqual([recent.conversation_id]);
  });
});

describe("workspace deletion", () => {
  it("needs the typed address, suspends at once, and can be canceled", async () => {
    await expect(
      rpc(B.client, "request_workspace_deletion", { p_tenant: B.tenantId, p_confirm: "nope" }),
    ).rejects.toMatchObject({ code: "HX036" });
    await rpc(B.client, "request_workspace_deletion", { p_tenant: B.tenantId, p_confirm: B.slug });
    const [t] = await admin<{ status: string; days: number }[]>`
      select status::text, round(extract(epoch from deletion_scheduled_for - now()) / 86400)::int as days
        from public.tenants where id = ${B.tenantId}`;
    expect(t).toEqual({ status: "suspended", days: 14 });
    // Reactivating without canceling is refused.
    await expect(
      admin`update public.tenants set status = 'active' where id = ${B.tenantId}`,
    ).rejects.toThrow(/deletion is scheduled/);
    await rpc(B.client, "cancel_workspace_deletion", { p_tenant: B.tenantId });
    const [c] = await admin<{ status: string; scheduled: string | null }[]>`
      select status::text, deletion_scheduled_for as scheduled from public.tenants where id = ${B.tenantId}`;
    expect(c).toEqual({ status: "active", scheduled: null });
  });

  it("purges everything after the grace period but keeps invoices and the audit trail", async () => {
    await customerSays(B, "Data that must disappear");
    const exportId = await rpc<string>(B.client, "request_data_export", { p_tenant: B.tenantId });
    expect(await buildExport(deps, life, { tenantId: B.tenantId, exportId })).toBe("ready");
    const [inv] = await admin<{ id: string }[]>`
      insert into public.billing_invoices (tenant_id, number, amount_minor, currency, description,
                                           period_start, period_end, due_at)
      values (${B.tenantId}, 'HX-2099-' || lpad((floor(random() * 999999))::text, 6, '0'), 100000, 'LKR',
              'Lifecycle test', now(), now() + interval '1 month', now() + interval '7 days')
      returning id`;

    await rpc(B.client, "request_workspace_deletion", { p_tenant: B.tenantId, p_confirm: B.slug });
    // Not due yet: nothing happens.
    expect(await purgeTenant(deps, life, { tenantId: B.tenantId })).toBe("not_due");
    await admin`update public.tenants set deletion_scheduled_for = now() - interval '1 minute' where id = ${B.tenantId}`;

    queued.length = 0;
    await retention(deps, life);
    expect(queued).toContainEqual({ name: "tenant.purge", data: { tenantId: B.tenantId } });
    expect(await purgeTenant(deps, life, { tenantId: B.tenantId })).toBe("purged");

    const [left] = await admin<
      { tenants: number; contacts: number; messages: number; files: number; creds: number }[]
    >`
      select (select count(*)::int from public.tenants where id = ${B.tenantId}) as tenants,
             (select count(*)::int from public.contacts where tenant_id = ${B.tenantId}) as contacts,
             (select count(*)::int from public.messages where tenant_id = ${B.tenantId}) as messages,
             (select count(*)::int from storage.objects where name like ${`tenant/${B.tenantId}/%`}) as files,
             (select count(*)::int from public.encrypted_credentials where tenant_id = ${B.tenantId}) as creds`;
    expect(left).toEqual({ tenants: 0, contacts: 0, messages: 0, files: 0, creds: 0 });
    const [invoice] = await admin<{ tenant_id: string | null; bill_to_name: string }[]>`
      select tenant_id, bill_to_name from public.billing_invoices where id = ${inv!.id}`;
    expect(invoice).toEqual({ tenant_id: null, bill_to_name: "Lifecycle life-b" });
    const [audit] = await admin<{ n: number }[]>`
      select count(*)::int as n from public.audit_logs where tenant_id = ${B.tenantId} and action = 'tenant.purged'`;
    expect(audit!.n).toBe(1);
  });
});

describe("alerts", () => {
  it("turns signals and queue counts into alerts", () => {
    const alerts = alertsFrom(
      { outbound_stuck: 3, ai_errors_1h: 6, ai_replies_1h: 4, deletions_overdue: 0 },
      { outbound: { waiting: 1200, active: 0, delayed: 0, failed: 30, completed: 0 } },
    );
    expect(alerts.map((a) => a.key).sort()).toEqual([
      "ai.errors",
      "outbound.stuck",
      "queue.outbound.backlog",
      "queue.outbound.failed",
    ]);
    expect(alertsFrom({}, null).map((a) => a.key)).toEqual(["redis.unreachable"]);
    // A few AI errors among many replies is not an alert.
    expect(alertsFrom({ ai_errors_1h: 5, ai_replies_1h: 500 }, {})).toEqual([]);
  });

  it("opens once, notifies, and resolves when the condition clears", async () => {
    const [ev] = await admin<{ id: string }[]>`
      insert into public.webhook_events (body_sha256, item_index, field, payload, status, attempts, last_error)
      values (encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 0, 'messages', '{}'::jsonb,
              'failed', 5, 'lifecycle test')
      returning id`;
    notifications.length = 0;
    await evaluateAlerts(deps, life);
    await evaluateAlerts(deps, life);
    const opened = notifications.filter((t) => t.includes("webhook events failed"));
    expect(opened).toHaveLength(1);
    const [open] = await admin<{ n: number }[]>`
      select count(*)::int as n from public.system_alerts where key = 'webhooks.failed' and resolved_at is null`;
    expect(open!.n).toBe(1);

    await admin`delete from public.webhook_events where id = ${ev!.id}`;
    // Other failed events from earlier tests may exist; clear the signal for this check.
    await admin`update public.webhook_events set status = 'processed' where status = 'failed'`;
    await evaluateAlerts(deps, life);
    expect(
      notifications.some((t) => t.startsWith("[Helixa AI] resolved") && t.includes("webhook")),
    ).toBe(true);
    const [still] = await admin<{ n: number }[]>`
      select count(*)::int as n from public.system_alerts where key = 'webhooks.failed' and resolved_at is null`;
    expect(still!.n).toBe(0);
  });
});

describe("key rotation", () => {
  it("re-encrypts stored tokens with the new key, keeping the token", async () => {
    const read = () =>
      withTenant(
        sql,
        A.tenantId,
        (tx) =>
          tx<{ ciphertext: string; key_version: number; connection_id: string }[]>`
          select ciphertext, key_version, connection_id from public.encrypted_credentials
           where revoked_at is null`,
      );
    const [before] = await read();
    expect(before!.key_version).toBe(1);
    const context = tokenContext(A.tenantId, before!.connection_id);
    const token = decrypt(deps.keyring, before!.ciphertext, context);

    const v2 = generateKey();
    const rotated = createKeyring(v2, 2, `1:${KEK_V1}`);
    const result = await reencryptCredentials(sql, rotated, createLogger("silent"));
    expect(result.reencrypted).toBeGreaterThanOrEqual(1);

    const [after] = await read();
    expect(after!.key_version).toBe(2);
    expect(after!.ciphertext.startsWith("hx1.2.")).toBe(true);
    // Readable with the new key alone, so the old key can be retired.
    expect(decrypt(createKeyring(v2, 2), after!.ciphertext, context)).toBe(token);
    // Credentials of other test runs (other keys) fail without being changed or logged.
    expect(result.remaining).toBe(result.failed);
  });
});
