# Reply latency — where the time of one WhatsApp reply goes

_Measured: 2026-12-09, on one developer laptop (Windows 11, Docker Desktop), production builds of the web app and the worker, local Supabase and Redis, LOCAL MOCK WhatsApp and LOCAL MOCK assistant._

> **What these numbers are and are not.** The mock assistant answers instantly, so every figure below is the platform's own overhead. **No real model was measured** (there is no API key on the development machine) and **nothing was measured in production**. Targets such as "FAQ in 1–3 s" are therefore **not confirmed**. Section 5 says how to measure them on the VPS.

## 1. The path of one reply

| Step | Where | What happens |
|---|---|---|
| 1 | web `POST /api/webhooks/meta` | Signature check, event stored, `webhook.ingest` queued. (Baileys: the `baileys` service receives the message and queues `automation.inbound` directly.) |
| 2 | worker `webhook.ingest` → `webhook.process` | Contact, conversation and message stored under a per-workspace lock. |
| 3 | worker `automation.inbound` | Opt-out, keywords, business hours; decides whether the assistant may answer. |
| 4 | queue | `ai.reply` waits `AI_REPLY_DELAY_MS` (1000 ms) for follow-up messages. |
| 5 | worker `ai.reply` | Conversation, settings and usage read; **one embeddings call** (`POST /v1/embeddings`, `text-embedding-3-small`); vector search (top 6, per workspace); live catalog; **one Responses call** (`POST /v1/responses`, `AI_CHAT_MODEL`, default `gpt-5.4-mini`, structured output, not streamed); grounding check; decision stored. |
| 6 | worker `message.send` | Cloud API send. (Baileys: forwarded to `baileys.send` in the `baileys` service.) |

Two OpenAI calls per reply, no duplicate retrieval, no tool-call loop. Streaming would not help: the answer is one JSON object that must pass the grounding check before anything is sent, and WhatsApp delivers a whole message.

## 2. What is recorded now

Every reply stores its stage timings in `ai_usage_records.timings` (milliseconds; durations and counts only, never text, phone numbers or prompts) and writes one `ai reply timing` log line with a correlation id (`cid`, the customer message's internal id), channel, model, outcome, error category and token counts.

| Key | Meaning |
|---|---|
| `queue_ms` | customer message stored → reply job started (includes the wait of step 4) |
| `conversation_load_ms` | conversation, settings and usage read |
| `embedding_ms`, `vector_search_ms`, `retrieval_ms` | embeddings call, vector search, and both as the reply waited for them |
| `ordering_ms` | live catalog read (runs alongside retrieval) |
| `prompt_build_ms`, `openai_total_ms`, `postprocess_ms` | prompt, model call, grounding check |
| `processing_ms` | reply job started → decision about to be stored |
| `whatsapp_send_ms` | the provider call that sent the reply |
| `end_to_end_ms` | customer message stored → reply handed to WhatsApp |
| `reasoning_tokens`, `passages`, `history_turns` | counters |

Time to first token is not recorded: the call is not streamed.

## 3. Results

`scripts/load/reply-latency.ts`: N customers write at the same moment, wait for the reply, then write again (4 turns: simple FAQ, knowledge answer, long question, Singlish/Sinhala). Synthetic content, 6 FAQ entries, 40 catalog items, orders on.

### Local database (round trip well under 1 ms)

`end_to_end_ms`, p50 / p95 / p99:

| At once | Before | After |
|---|---|---|
| 1 | 1175 / 1224 / 1224 | 1121 / 1232 / 1232 |
| 5 | 1246 / 1355 / 1428 | 1156 / 1226 / 1249 |
| 10 | 1313 / 1465 / 1636 | 1214 / 1275 / 1297 |

`processing_ms` (the reply job without the model), p50: 40 → 15, 47 → 21, 57 → 24. Of what is left, 1000 ms is the deliberate wait of step 4.

"Before" is the code of commit `91ae092` plus the timing fields; it excludes the replies that were then lost to the bug in section 4.5.

### Simulated slower database (about 31 ms per round trip)

The local database hides the cost of round trips; a hosted database does not. `scripts/load/tcp-delay.mjs` adds a fixed delay between the worker and the local database. The round trip it produced was measured at about 31 ms (Windows timers are coarse). **This is a simulation, not the production network**: the real round trip between the VPS and Supabase is not known here.

| At once | `end_to_end_ms` before, p50 / p95 / p99 | after |
|---|---|---|
| 1 | 4094 / 4216 / 4216 | 2266 / 3086 / 3086 |
| 5 | 5316 / 6794 / 7057 | 2764 / 3441 / 4080 |
| 10 | 6094 / 7342 / 7503 | 3299 / 3945 / 4593 |

Per job, p50 before → after: `webhook.process` 2187 → 1040 ms, `automation.inbound` 530 → 279 ms, `ai.reply` 1201 → 346 ms, `message.send` 821 → 341 ms. `processing_ms` p50 at one conversation: 935 → 223 ms.

## 4. What was slow, and what changed

1. **Every query with parameters cost two database round trips.** The worker's driver ran with `prepare: false`, which makes it ask the server to describe each statement before running it, and stops statements from travelling together. Measured at 31 ms per round trip: one query 62 → 31 ms; a 5-query transaction 438 → 125 ms. Prepared statements are now on, except on Supabase's transaction-mode pooler (port 6543), where they cannot work. `WORKER_DB_PREPARED_STATEMENTS=true|false` overrides the automatic choice.
2. **One extra round trip per transaction.** The workspace scope (`app.tenant_id`) is now sent together with the transaction's first statement instead of being waited for separately. Order on a connection is strict, so every statement still runs inside its workspace; `apps/worker/tests/db.test.ts` checks this with 300 concurrent transactions, with and without prepared statements.
3. **The reply job read one thing after another.** Its six reads and the usage check are sent together (one transaction instead of two), and the live catalog is read alongside the knowledge search instead of after it.
4. **The send job opened a transaction only to look up the provider.** That lookup is now part of the claim.
5. **A customer message could be silently skipped (bug).** WhatsApp times customer messages in whole seconds and our replies in milliseconds. A customer who wrote in the same second as, but after, the assistant's previous reply was sorted before that reply, looked already answered, and got no reply and no hand-over (`skipped:no_text`). The benchmark hit it on 14 of 224 messages. Messages are now ordered by when they really happened.

Not changed: the chat model, the embedding model, the prompt, the grounding check, retrieval (top 6, per-workspace filter), the queue, the vector store, both WhatsApp providers. OpenAI token usage and cost are therefore **unchanged** by this work; the real figures were not measured here (section 5 shows how to read them).

## 5. Measuring in production

Run in the Supabase SQL editor (a platform-only function; the web app cannot call it):

```sql
select * from app.ai_latency_report(now() - interval '24 hours');
```

It gives p50 / p95 / p99 / max per stage for real (non-mock) replies. Read it like this:

- `openai_total_ms` high → the model. Check `reasoning_tokens` in `timings`; if it is not 0, try `AI_REASONING_EFFORT=low` (or `minimal`) on the worker and compare answer quality with `npm run eval -w @helixa/ai` before keeping it.
- `embedding_ms` high → the embeddings call; a small cache of repeated questions would be the next step.
- `conversation_load_ms`, `vector_search_ms`, `ordering_ms` high while the model is fast → database round trips; check that the worker's `WORKER_DATABASE_URL` is a direct or session-mode connection in the same region as the VPS.
- `queue_ms` far above `AI_REPLY_DELAY_MS` → the worker is behind; see `docs/runbooks/load-test.md` (`AI_CONCURRENCY`, more workers).

Tokens and estimated cost per reply:

```sql
select model, count(*) as replies,
       round(avg(input_tokens)) as input, round(avg(cached_tokens)) as cached,
       round(avg(output_tokens)) as output, round(avg(cost_usd), 6) as usd_per_reply
  from public.ai_usage_records
 where kind = 'reply' and not mock and created_at > now() - interval '7 days'
 group by model;
```

To repeat the local benchmark: `npm run setup`, build and start the web app and the worker (`docs/runbooks/load-test.md`), then `TARGET=http://localhost:3100 npx tsx scripts/load/reply-latency.ts`. With a real `OPENAI_API_KEY` and `AI_USE_MOCK=false` on the worker it measures the model too.

## 6. Settings

| Setting (worker, and `baileys` service) | Default | Effect |
|---|---|---|
| `WORKER_DB_PREPARED_STATEMENTS` | automatic: on, off for port 6543 | `false` restores the old behaviour. |
| `AI_REPLY_DELAY_MS` | `1000` | The wait of step 4 (0–5000). Lower answers sooner, but a customer who types in several short messages gets more separate answers. Not changed by this work; changing it is a product decision. |

## 7. Deploying and rolling back

1. `npx supabase db push` applies `20261226100000_ai_reply_timings.sql` (one nullable column, one index, two functions; no data is rewritten).
2. Rebuild and restart the worker and, if used, the `baileys` service. The web app is unchanged apart from generated types.
3. Check the worker log for `ai reply timing` lines and that replies go out. If jobs fail with a prepared-statement error, the database address is a transaction-mode pooler on another port: set `WORKER_DB_PREPARED_STATEMENTS=false` and restart.

Rollback: set `WORKER_DB_PREPARED_STATEMENTS=false` (driver behaviour as before), or redeploy the previous worker image. The previous worker runs with the new column in place. To remove the migration: `drop function app.ai_reply_sent(uuid, integer); drop function app.ai_latency_report(timestamptz, uuid, boolean); drop index public.ai_usage_records_reply; alter table public.ai_usage_records drop column timings;`

A schema change while the worker is running can make a prepared statement fail once; the job is retried and the driver prepares it again. Restarting the worker after a migration, as the deploy runbook already does, avoids it.

## 8. Still slow, or not known

- **The model's latency** — expected to be the largest part of a real reply; not measured here.
- **The wait of step 4** (1000 ms) — by design; see section 6.
- **Database round trips that remain.** At 31 ms per round trip one reply still takes about 1.3 s besides the wait of step 4 (p50 per job in section 3: `webhook.process` 1040 ms including lock waits, `automation.inbound` 279 ms, `ai.reply` 346 ms, `message.send` 341 ms). These steps write in a fixed order under locks and were left as they are.
- **One workspace's webhooks are processed one at a time** (a lock keeps contacts and conversations consistent), including delivery and read receipts. With many simultaneous conversations in one workspace and a slow database this adds waiting (`webhook.process` p95 2.1 s in the simulated run at 10 at once).
- **Baileys** has one more queue hop (`message.send` → `baileys.send`) and was not benchmarked: the local stack has no WhatsApp Web session.
- **Meta's own delivery time** to the customer's phone is outside what the platform can see.
