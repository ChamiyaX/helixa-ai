# Load test — webhook burst and AI queue

_Run: 2026-12-05. Re-run before launch on the production VPS size, and after changes to the webhook route, the worker pipeline or queue settings._

## How to run
1. `npm run setup` (local Supabase, Redis, LOCAL MOCK WhatsApp and AI).
2. Start the web app and the worker. Use the production images, as below, or `npm run build` then `npm start`. Do not use the dev servers, because they are slower and not representative. Stop any other worker on the same Redis, because it would share the jobs.
3. `TARGET=http://localhost:3100 npx tsx scripts/load/webhook-burst.ts`
   Options: `RATE` (msg/s, default 20), `SECONDS` (default 30), `AI=0` (skip the assistant), `KEEP=1` (keep the test workspace).

The script refuses any non-local host. It creates a workspace owned by the seeded Acme owner and a LOCAL MOCK connection, switches the assistant on and uses the "business" plan, so limits don't cut the run short. It sends signed inbound webhooks, each from a different customer, at a fixed pace. Then it measures:
- HTTP status and latency of `POST /api/webhooks/meta`;
- send → message stored (webhook queue + processing);
- send → AI decision recorded (AI queue).

At the end it deletes the workspace.

> The AI is the labelled **LOCAL MOCK**, which answers instantly. "Send → AI decision" therefore measures queueing and pipeline overhead plus the deliberate wait for follow-up messages (`AI_REPLY_DELAY_MS`; 2.5 s when this was measured, 1 s now, see [reply-latency.md](reply-latency.md)). It does **not** include a real model's latency. Every mock decision was a handover, because the workspace has no knowledge.

## Setup measured
- Windows 11, Docker Desktop (WSL2), on one developer laptop.
- **Production images** (`helixa-web`, `helixa-worker`) built from this commit.
- One web container and **one worker** container (`WORKER_CONCURRENCY=8`; AI queue 4).
- Local Supabase stack and Redis 7.
- Nothing else consuming the queues.

## Results
| Run | Sent | HTTP 200 | HTTP latency p50 / p95 / p99 / max | Send → stored p50 / p95 / max | Send → AI decision p50 / p95 / max | Lost / duplicated |
|---|---|---|---|---|---|---|
| 20 msg/s × 60 s | 1200 | 1200 | 8 / 15 / 28 / 126 ms | 31 / 239 / 458 ms | 2.73 / 4.74 / 5.18 s | 0 / 0 |
| 20 msg/s × 30 s | 600 | 600 | 7 / 16 / 28 / 60 ms | 17 / 39 / 123 ms | 2.60 / 2.69 / 2.85 s | 0 / 0 |
| 50 msg/s × 30 s (stress) | 1500 | 1500 | 8 / 16 / 28 / 58 ms | 16.0 / 25.1 / 25.9 s | 21.3 / 29.8 / 30.0 s | 0 / 0 |

The 20 msg/s × 30 s run was taken with the dev worker also consuming. The other two used only the container worker.

## Findings
1. **Webhook ingress is not the bottleneck.** At 20 and 50 msg/s the route answers in ≤ 28 ms at p99. Meta needs a fast 200, and it gets one, because events are stored and then queued.
2. **One worker keeps up with 20 msg/s.** That is a coexistence number's own limit. Messages are stored within 0.5 s, and AI decisions are made within about 2.2 s after the 2.5 s wait, at p95. The AI p95 rising from 2.7 s to 4.7 s over 60 s shows the worker is close to its limit there.
3. **At 50 msg/s one worker falls behind but loses nothing.** The backlog reached about 26 s, and every message was stored and decided exactly once. Scale with more worker containers (`docker compose up -d --scale worker=N`). The jobs are idempotent and safe to run in parallel.
4. **Real AI throughput is bounded by `AI_CONCURRENCY`, not CPU.** Each reply waits on the model. With a model latency of L seconds, one worker makes about `AI_CONCURRENCY / L` replies per second. For example, with 4 in flight and L ≈ 3 s, that is about 1.3 replies/s. A burst from many different customers then queues: 20 new customers in one second take about 15 s to all get answers. Phase 9 made this configurable (`AI_CONCURRENCY`, default 4, max 64). Raise it within the OpenAI project's rate limits, or add workers. **Re-measure with the real model once B8 is done**, because this estimate is not measured.
5. Alerts cover the failure modes seen here: `queue.<name>.backlog` at ≥ 1000 waiting jobs, and `webhooks.backlog` for events waiting more than 10 minutes.

## Not covered (yet)
- Real Meta delivery (B3–B7) and a real model (B8).
- Outbound sending at Meta's 20 msg/s per-number limit. The worker caps sends globally; the mock doesn't throttle.
- Hosted Supabase latency and connection limits. Re-run on staging with the staging project.
