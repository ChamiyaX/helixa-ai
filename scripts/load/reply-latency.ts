/**
 * Reply latency benchmark against the LOCAL stack: where does the time of one
 * WhatsApp reply go?
 *
 *   npx tsx scripts/load/reply-latency.ts                  # 1, 5 and 10 at once
 *   CONCURRENCY=1,5 TURNS=3 npx tsx scripts/load/reply-latency.ts
 *
 * Needs `npm run setup`, then the web app (production build) and the worker
 * running with META_USE_MOCK=true. It refuses any non-local target.
 *
 * With AI_USE_MOCK=true (the default local setup) the assistant is the labelled
 * LOCAL MOCK, which answers instantly: the figures are then the platform's own
 * overhead, NOT a real model's latency. Start the worker with a real
 * OPENAI_API_KEY and AI_USE_MOCK=false to measure the model too (the content
 * below is synthetic; that run costs a few cents).
 *
 * What it does: N customers each send a message at the same moment, wait for
 * the reply, then send the next. Every stage is read from
 * ai_usage_records.timings, which the worker writes for every reply.
 *
 * Setup (local fixture only): a fresh workspace owned by the seeded Acme owner,
 * a LOCAL MOCK WhatsApp connection, a few FAQ entries, optionally a catalog
 * (ORDERS=1, the default) and the "business" plan. Deleted at the end unless
 * KEEP=1.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { createClient } from "@supabase/supabase-js";
import { createEnqueuer } from "@helixa/jobs";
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
const REDIS_URL = get("REDIS_URL", "redis://127.0.0.1:6379")!;
const LEVELS = get("CONCURRENCY", "1,5,10")!
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n >= 1 && n <= 50);
const TURNS = Math.min(Math.max(Number(get("TURNS", "4")), 1), 6);
const ROUNDS = Math.min(Math.max(Number(get("ROUNDS", "3")), 1), 20);
const ORDERS = get("ORDERS", "1") !== "0";
const KEEP = get("KEEP", "0") === "1";
const REPLY_TIMEOUT_MS = Number(get("REPLY_TIMEOUT_MS", "90000"));
const SEED_PASSWORD = "HelixaDev2026!"; // local seed only

for (const u of [TARGET, DB_URL, REDIS_URL, get("NEXT_PUBLIC_SUPABASE_URL")!]) {
  const host = new URL(u.replace(/^(postgres(ql)?|rediss?):/, "http:")).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`Refusing to run against a non-local host (${host}).`);
  }
}
const APP_SECRET = get("META_APP_SECRET");
if (!APP_SECRET || get("META_USE_MOCK") !== "true") {
  throw new Error("Run `npm run setup` first: this needs the LOCAL MOCK app secret.");
}

const sql = postgres(DB_URL, { max: 4, onnotice: () => {} });
const jobs = createEnqueuer(REDIS_URL);

// Synthetic knowledge and questions (no real customer content).
const FAQS: [string, string][] = [
  [
    "What are your opening hours?",
    "We are open Monday to Saturday from 9 am to 6 pm. We are closed on Sundays and Poya days.",
  ],
  [
    "Do you deliver to Kandy?",
    "Yes. We deliver island-wide. Delivery to Kandy takes 2 to 3 working days and costs Rs. 450.",
  ],
  [
    "What is your return policy?",
    "Unused items can be returned within 7 days with the receipt. Refunds are made to the original payment method.",
  ],
  ["Where is your shop?", "Our shop is at 12 Lake Road, Colombo 03, next to the post office."],
  ["Do you accept cash on delivery?", "Yes, cash on delivery is available for all orders."],
  [
    "How long is the warranty?",
    "Rice cookers and kettles carry a one year warranty against manufacturing defects.",
  ],
];
// Per turn: a simple FAQ, a knowledge answer, a longer question, then a mixed-language one.
const QUESTIONS: string[][] = [
  ["What are your opening hours?", "Where is your shop?", "Do you accept cash on delivery?"],
  ["Do you deliver to Kandy, and how much is delivery?", "What is your return policy?"],
  [
    "I bought a kettle from you last month and I would like to know how long the warranty is and what it covers, please.",
    "Can I return an unused item, and how many days do I have to do that with the receipt?",
  ],
  [
    "Kandy walata delivery karanawada? gana kiyada?",
    "ඔබගේ සාප්පුව විවෘත වේලාවන් මොනවාද?",
    "shop eka open hours kiyada?",
  ],
  ["Is cash on delivery available for all orders?", "Are you open on Sundays?"],
  ["What is the warranty on rice cookers?", "Where exactly is the shop located?"],
];

function pct(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup() {
  const supabase = createClient(
    get("NEXT_PUBLIC_SUPABASE_URL")!,
    get("NEXT_PUBLIC_SUPABASE_ANON_KEY")!,
    { auth: { persistSession: false } },
  );
  const { error: signInError } = await supabase.auth.signInWithPassword({
    email: "owner@acme.test",
    password: SEED_PASSWORD,
  });
  if (signInError) throw new Error(`Sign-in failed: ${signInError.message}`);
  const rpc = async <T>(fn: string, args: Record<string, unknown>) => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as T;
  };
  const stamp = Date.now();
  const tenantId = (
    await rpc<{ id: string }>("create_tenant", {
      p_name: `Latency test ${stamp}`,
      p_slug: `latency-${stamp}`,
    })
  ).id;
  const ids = mockSignupIds();
  const state = await rpc<string>("start_whatsapp_signup", { p_tenant: tenantId });
  const connectionId = await rpc<string>("begin_whatsapp_connection", {
    p_tenant: tenantId,
    p_state: state,
    p_business_id: ids.businessId,
    p_messaging_account_id: ids.accountId,
    p_phone_number_id: ids.phoneNumberId,
    p_is_mock: true,
  });

  // The worker finishes the LOCAL MOCK connection (it stores the mock access token).
  await jobs.add("connection.finalize", { tenantId, connectionId, code: "mock-code-ok" });
  for (const until = Date.now() + 60_000; ; await sleep(250)) {
    const [c] = await sql<{ status: string }[]>`
      select status from public.whatsapp_connections where id = ${connectionId}`;
    if (c?.status === "connected") break;
    if (Date.now() > until) throw new Error("WhatsApp was not connected. Is the worker running?");
  }
  // LOCAL fixture shortcuts (superuser): lift plan limits.
  await sql`update public.subscriptions set plan_id = 'business' where tenant_id = ${tenantId}`;
  await sql`
    insert into public.assistant_configurations
      (tenant_id, enabled, monthly_reply_limit, monthly_token_limit, business_description)
    values (${tenantId}, true, 1000000, 1000000000, 'We sell rice cookers and kettles.')
    on conflict (tenant_id) do update
      set enabled = true, monthly_reply_limit = 1000000, monthly_token_limit = 1000000000,
          business_description = excluded.business_description`;
  // Welcome and out-of-hours messages would add sends that are not replies.
  await sql`update public.automation_settings set enabled = false where tenant_id = ${tenantId}`;

  if (ORDERS) {
    await sql`
      insert into public.stores (tenant_id, slug, name, assistant_orders_enabled)
      values (${tenantId}, ${`latency-${stamp}`}, 'Latency test', true)
      on conflict (tenant_id) do update set assistant_orders_enabled = true`;
    for (let i = 1; i <= 40; i++) {
      await sql`
        insert into public.products (tenant_id, name, description, price, status, track_inventory)
        values (${tenantId}, ${`Sample item ${i}`}, ${`Synthetic catalog entry number ${i}.`},
                ${1000 + i * 50}, 'active', false)`;
    }
  }

  for (const [q, a] of FAQS) {
    const sourceId = await rpc<string>("create_faq_source", {
      p_tenant: tenantId,
      p_question: q,
      p_answer: a,
    });
    const [s] = await sql<{ revision: number }[]>`
      select revision from public.knowledge_sources where id = ${sourceId}`;
    await jobs.add("knowledge.index", { tenantId, sourceId, revision: s!.revision });
  }
  await supabase.auth.signOut();
  const deadline = Date.now() + 120_000;
  for (;;) {
    const [k] = await sql<{ ready: number; total: number }[]>`
      select count(*) filter (where status = 'ready')::int as ready, count(*)::int as total
        from public.knowledge_sources where tenant_id = ${tenantId}`;
    if (k!.ready === k!.total) break;
    if (Date.now() > deadline) throw new Error("Knowledge was not indexed. Is the worker running?");
    await sleep(500);
  }
  return { tenantId, ids };
}

async function cleanup(tenantId: string) {
  await sql.begin(async (tx) => {
    await tx`select set_config('app.purge', 'on', true)`;
    await tx`delete from public.tenants where id = ${tenantId}`;
  });
}

type Sample = { outcome: string; client_ms: number; stored_ms: number } & Record<
  string,
  number | string
>;

async function main() {
  const { tenantId, ids } = await setup();
  const run = randomBytes(3).toString("hex");
  let seq = 0;
  const all: { level: number; samples: Sample[]; lost: number }[] = [];
  let mock: boolean | null = null;
  let model = "";

  const post = async (phone: string, text: string) => {
    const waMessageId = `wamid.LAT${run}${String(++seq).padStart(6, "0")}`;
    const body = JSON.stringify(
      mockInboundWebhook({
        accountId: ids.accountId,
        phoneNumberId: ids.phoneNumberId,
        from: { waId: phone, bsuid: `LK.lat.${run}.${phone}`, name: "Synthetic Customer" },
        text,
        waMessageId,
      }),
    );
    const sentAt = Date.now();
    const res = await fetch(`${TARGET}/api/webhooks/meta`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": signBody(body, APP_SECRET!),
      },
      body,
    });
    await res.arrayBuffer();
    if (res.status !== 200) throw new Error(`Webhook answered ${res.status}`);
    return { waMessageId, sentAt };
  };

  /** Wait until the reply to one message was decided and (when there is one) sent. */
  const settle = async (waMessageId: string, sentAt: number): Promise<Sample | null> => {
    const deadline = Date.now() + REPLY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const [r] = await sql<
        {
          stored_at: Date;
          outcome: string | null;
          timings: Record<string, number> | null;
          reply_status: string | null;
          reply_id: string | null;
          mock: boolean | null;
          model: string | null;
        }[]
      >`
        select m.created_at as stored_at, u.outcome, u.timings, u.mock, u.model,
               u.reply_message_id as reply_id, r.status as reply_status
          from public.messages m
          left join public.ai_usage_records u
            on u.tenant_id = m.tenant_id and u.trigger_message_id = m.id and u.kind = 'reply'
          left join public.messages r on r.id = u.reply_message_id
         where m.tenant_id = ${tenantId} and m.wa_message_id = ${waMessageId}`;
      const done =
        r?.outcome &&
        (!r.reply_id || r.reply_status === "failed" || (r.timings && "end_to_end_ms" in r.timings));
      if (r && done) {
        mock = r.mock;
        model = r.model ?? "";
        return {
          ...(r.timings ?? {}),
          outcome: r.outcome!,
          client_ms: Date.now() - sentAt,
          stored_ms: Math.max(0, r.stored_at.getTime() - sentAt),
        };
      }
      await sleep(50);
    }
    return null;
  };

  for (const level of LEVELS) {
    const samples: Sample[] = [];
    let lost = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const phones = Array.from(
        { length: level },
        (_, i) =>
          `9476${String(level).padStart(2, "0")}${String(round).padStart(2, "0")}${String(i).padStart(3, "0")}`,
      );
      for (let turn = 0; turn < TURNS; turn++) {
        const options = QUESTIONS[turn]!;
        const results = await Promise.all(
          phones.map(async (phone, i) => {
            const { waMessageId, sentAt } = await post(
              phone,
              options[(i + round) % options.length]!,
            );
            return settle(waMessageId, sentAt);
          }),
        );
        for (const s of results) {
          if (s) samples.push(s);
          else lost++;
        }
      }
    }
    all.push({ level, samples, lost });
  }

  console.log(
    `\nReply latency: ${TURNS} turns x ${ROUNDS} rounds per level; orders ${ORDERS ? "on" : "off"}; ` +
      `model ${model || "?"}${mock ? " (LOCAL MOCK: no real model latency)" : ""}`,
  );
  const STAGES = [
    "stored_ms",
    "queue_ms",
    "conversation_load_ms",
    "limits_ms",
    "embedding_ms",
    "vector_search_ms",
    "retrieval_ms",
    "ordering_ms",
    "prompt_build_ms",
    "openai_total_ms",
    "postprocess_ms",
    "processing_ms",
    "whatsapp_send_ms",
    "end_to_end_ms",
    "client_ms",
  ];
  for (const { level, samples, lost } of all) {
    const outcomes = new Map<string, number>();
    for (const s of samples) outcomes.set(s.outcome, (outcomes.get(s.outcome) ?? 0) + 1);
    console.log(
      `\n== ${level} at once: ${samples.length} replies, ${lost} not answered in time; ` +
        `outcomes ${JSON.stringify(Object.fromEntries(outcomes))}`,
    );
    console.log("stage                    n    p50    p95    p99    max  (ms)");
    for (const stage of STAGES) {
      const v = samples.map((s) => s[stage]).filter((x): x is number => typeof x === "number");
      if (v.length === 0) continue;
      const cell = (n: number) => String(Math.round(n)).padStart(6);
      console.log(
        `${stage.padEnd(22)}${String(v.length).padStart(4)} ${cell(pct(v, 50))} ${cell(pct(v, 95))} ${cell(pct(v, 99))} ${cell(Math.max(...v))}`,
      );
    }
  }
  console.log(
    "\nstored_ms: webhook sent -> message stored. queue_ms: stored -> reply job started (includes the" +
      "\ndeliberate wait for follow-up messages). end_to_end_ms: stored -> reply handed to WhatsApp." +
      "\nclient_ms: webhook sent -> this script saw the reply as sent (polled every 50 ms).",
  );

  if (KEEP) console.log(`Kept workspace ${tenantId} (KEEP=1).`);
  else await cleanup(tenantId);
  await jobs.close();
  await sql.end({ timeout: 5 });
  process.exit(all.every((a) => a.lost === 0) ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await jobs.close().catch(() => {});
  await sql.end({ timeout: 5 }).catch(() => {});
  process.exit(1);
});
