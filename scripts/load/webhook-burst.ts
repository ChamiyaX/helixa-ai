/**
 * Load test: a burst of signed WhatsApp webhooks against the LOCAL stack.
 *
 *   npx tsx scripts/load/webhook-burst.ts            # 20 msg/s for 30 s, AI on
 *   RATE=40 SECONDS=60 AI=0 npx tsx scripts/load/webhook-burst.ts
 *
 * Needs `npm run setup`, then the web app (production build) and the worker running
 * with META_USE_MOCK=true and AI_USE_MOCK=true. It refuses any non-local target.
 *
 * What it measures:
 *   1. Webhook ingress: HTTP status and latency of POST /api/webhooks/meta.
 *   2. Processing: time from sending a webhook until its message is stored.
 *   3. AI queue: time from sending until the AI decision is recorded. The AI is the
 *      labelled LOCAL MOCK, so this measures queueing and pipeline overhead, not a
 *      real model's latency (add the model's own latency for production estimates).
 *
 * Setup (local fixture only): a fresh workspace owned by the seeded Acme owner, a
 * LOCAL MOCK WhatsApp connection marked connected, the assistant switched on and the
 * "business" plan so AI limits do not cut the run short. The workspace is deleted at
 * the end unless KEEP=1.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { createClient } from "@supabase/supabase-js";
import { mockInboundWebhook, mockSignupIds } from "@helixa/meta/mock";
import { signBody } from "@helixa/meta/signature";

const root = path.resolve(import.meta.dirname, "..", "..");
function envFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]!] = m[2]!.replace(/^"|"$/g, "");
  }
  return out;
}
const webEnv = envFile(path.join(root, "apps", "web", ".env.local"));
const get = (k: string, d?: string) => process.env[k] ?? webEnv[k] ?? d;

const TARGET = get("TARGET", "http://localhost:3000")!;
const DB_URL = get(
  "ADMIN_DATABASE_URL",
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
)!;
const RATE = Number(get("RATE", "20"));
const SECONDS = Number(get("SECONDS", "30"));
const AI = get("AI", "1") !== "0";
const KEEP = get("KEEP", "0") === "1";
const SETTLE_TIMEOUT_MS = Number(get("SETTLE_TIMEOUT_MS", "180000"));
const SEED_PASSWORD = "HelixaDev2026!"; // local seed only

for (const u of [TARGET, DB_URL, get("NEXT_PUBLIC_SUPABASE_URL")!]) {
  const host = new URL(u.replace(/^postgres(ql)?:/, "http:")).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`Refusing to run against a non-local host (${host}).`);
  }
}
const APP_SECRET = get("META_APP_SECRET");
if (!APP_SECRET || get("META_USE_MOCK") !== "true") {
  throw new Error("Run `npm run setup` first: this needs the LOCAL MOCK app secret.");
}

const sql = postgres(DB_URL, { max: 4, onnotice: () => {} });

function pct(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
}
const summary = (v: number[]) =>
  v.length
    ? `n=${v.length} p50=${pct(v, 50)} p95=${pct(v, 95)} p99=${pct(v, 99)} max=${Math.max(...v)} (ms)`
    : "n=0";

async function setup() {
  const supabase = createClient(
    get("NEXT_PUBLIC_SUPABASE_URL")!,
    get("NEXT_PUBLIC_SUPABASE_ANON_KEY")!,
    {
      auth: { persistSession: false },
    },
  );
  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: "owner@acme.test",
    password: SEED_PASSWORD,
  });
  if (signInError) throw new Error(`Sign-in failed: ${signInError.message}`);
  const stamp = Date.now();
  const { data: tenant, error } = await supabase.rpc("create_tenant", {
    p_name: `Load test ${stamp}`,
    p_slug: `load-${stamp}`,
  });
  if (error) throw new Error(error.message);
  const tenantId = (tenant as { id: string }).id;
  const ids = mockSignupIds();
  const { data: state, error: e1 } = await supabase.rpc("start_whatsapp_signup", {
    p_tenant: tenantId,
  });
  if (e1) throw new Error(e1.message);
  const { data: connectionId, error: e2 } = await supabase.rpc("begin_whatsapp_connection", {
    p_tenant: tenantId,
    p_state: state,
    p_business_id: ids.businessId,
    p_messaging_account_id: ids.accountId,
    p_phone_number_id: ids.phoneNumberId,
    p_is_mock: true,
  });
  if (e2) throw new Error(e2.message);
  await supabase.auth.signOut();

  // LOCAL fixture shortcuts (superuser): skip the mock finalize step and lift plan limits.
  await sql`
    update public.whatsapp_connections
       set status = 'connected', is_on_biz_app = true, connected_at = now(), subscribed_at = now()
     where id = ${connectionId as string}`;
  await sql`update public.subscriptions set plan_id = 'business' where tenant_id = ${tenantId}`;
  if (AI) {
    await sql`
      insert into public.assistant_configurations (tenant_id, enabled, monthly_reply_limit, monthly_token_limit)
      values (${tenantId}, true, 1000000, 1000000000)
      on conflict (tenant_id) do update
        set enabled = true, monthly_reply_limit = 1000000, monthly_token_limit = 1000000000`;
  }
  return { tenantId, ids };
}

async function cleanup(tenantId: string) {
  await sql.begin(async (tx) => {
    await tx`select set_config('app.purge', 'on', true)`;
    await tx`delete from public.tenants where id = ${tenantId}`;
  });
}

async function main() {
  const { tenantId, ids } = await setup();
  const total = RATE * SECONDS;
  console.log(
    `Load test: ${total} inbound messages at ${RATE}/s for ${SECONDS}s to ${TARGET} (AI ${AI ? "on, LOCAL MOCK" : "off"})`,
  );

  const sentAt = new Map<string, number>();
  const httpMs: number[] = [];
  const statuses = new Map<string, number>();
  const run = randomBytes(3).toString("hex");
  const inflight: Promise<void>[] = [];
  const started = performance.now();

  for (let i = 0; i < total; i++) {
    // Pace: message i leaves at i / RATE seconds after the start.
    const due = started + (i * 1000) / RATE;
    const wait = due - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));

    const phone = `9477${String(1_000_000 + i).slice(-7)}`;
    const waMessageId = `wamid.LOAD${run}${String(i).padStart(6, "0")}`;
    const body = JSON.stringify(
      mockInboundWebhook({
        accountId: ids.accountId,
        phoneNumberId: ids.phoneNumberId,
        from: { waId: phone, bsuid: `LK.load.${run}.${i}`, name: `Load ${i}` },
        text: "What are your opening hours?",
        waMessageId,
      }),
    );
    const t0 = performance.now();
    sentAt.set(waMessageId, Date.now());
    inflight.push(
      fetch(`${TARGET}/api/webhooks/meta`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": signBody(body, APP_SECRET!),
        },
        body,
      })
        .then(async (res) => {
          await res.arrayBuffer();
          statuses.set(String(res.status), (statuses.get(String(res.status)) ?? 0) + 1);
        })
        .catch(() => {
          statuses.set("network_error", (statuses.get("network_error") ?? 0) + 1);
        })
        .finally(() => httpMs.push(Math.round(performance.now() - t0))),
    );
  }
  await Promise.all(inflight);
  const sendSeconds = (performance.now() - started) / 1000;
  console.log(
    `Sent in ${sendSeconds.toFixed(1)}s (achieved ${(total / sendSeconds).toFixed(1)}/s)`,
  );
  console.log(`HTTP status: ${JSON.stringify(Object.fromEntries(statuses))}`);
  console.log(`HTTP latency: ${summary(httpMs)}`);

  // Wait for processing (and AI decisions) to finish.
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  let stored = 0;
  let decided = 0;
  while (Date.now() < deadline) {
    const [m] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.messages where tenant_id = ${tenantId} and direction = 'inbound'`;
    const [a] = await sql<{ n: number }[]>`
      select count(*)::int as n from public.ai_usage_records where tenant_id = ${tenantId} and kind = 'reply'`;
    stored = m!.n;
    decided = a!.n;
    if (stored >= total && (!AI || decided >= total)) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  const rows = await sql<
    { wa_message_id: string; stored_at: Date; decided_at: Date | null; outcome: string | null }[]
  >`
    select m.wa_message_id, m.created_at as stored_at, u.created_at as decided_at, u.outcome
      from public.messages m
      left join public.ai_usage_records u
        on u.tenant_id = m.tenant_id and u.trigger_message_id = m.id and u.kind = 'reply'
     where m.tenant_id = ${tenantId} and m.direction = 'inbound'`;
  const storeLag: number[] = [];
  const aiLag: number[] = [];
  const outcomes = new Map<string, number>();
  for (const r of rows) {
    const s = sentAt.get(r.wa_message_id);
    if (s === undefined) continue;
    storeLag.push(Math.max(0, r.stored_at.getTime() - s));
    if (r.decided_at) aiLag.push(Math.max(0, r.decided_at.getTime() - s));
    if (r.outcome) outcomes.set(r.outcome, (outcomes.get(r.outcome) ?? 0) + 1);
  }
  const [dups] = await sql<{ n: number }[]>`
    select count(*)::int as n from (
      select wa_message_id from public.messages where tenant_id = ${tenantId} and wa_message_id is not null
       group by wa_message_id having count(*) > 1) d`;

  console.log(`Stored: ${stored}/${total}; duplicates: ${dups!.n}`);
  console.log(`Send → stored: ${summary(storeLag)}`);
  if (AI) {
    console.log(
      `AI decisions: ${decided}/${total}; outcomes ${JSON.stringify(Object.fromEntries(outcomes))}`,
    );
    console.log(`Send → AI decision: ${summary(aiLag)}`);
  }

  if (KEEP) console.log(`Kept workspace ${tenantId} (KEEP=1).`);
  else await cleanup(tenantId);
  await sql.end({ timeout: 5 });
  const ok = (statuses.get("200") ?? 0) === total && stored === total && (!AI || decided === total);
  console.log(ok ? "RESULT: PASS" : "RESULT: INCOMPLETE (see above)");
  process.exit(ok ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await sql.end({ timeout: 5 }).catch(() => {});
  process.exit(1);
});
