# Helixa AI — Architecture

_Last updated: 2026-12-04 (Phase 0)_

## 1. Goals and constraints
- Strict multi-tenant isolation at every layer: database, API, worker, cache, storage and search.
- Reliable, idempotent message processing for Meta webhooks, which may be duplicated or arrive out of order.
- **Coexistence-only** WhatsApp onboarding of an existing WhatsApp Business App number.
- AI answers grounded in tenant knowledge only, in Sinhala, English or Singlish.
- Operationally simple: one web app plus one worker, no premature microservices.

## 2. System shape
A **modular monolith** in an npm-workspaces monorepo (Turborepo for task orchestration).

```
apps/
  web/        Next.js App Router — UI, route handlers, server actions, webhook ingress
  worker/     Node process running BullMQ workers
packages/
  config/     brand config + Zod-validated environment
  db/         migration helpers, generated DB types, tenant-scoped data access (withTenant)
  core/       domain types, Zod schemas, RBAC matrix, audit helpers, error types
  crypto/     envelope encryption (AES-256-GCM), key versioning, log redaction
  meta/       WhatsApp Cloud API + Embedded Signup client, webhook verify/parse, error mapping
  ai/         LLM/embedding provider interfaces, OpenAI adapter, RAG, language detection, guards
  ingest/     PDF/DOCX/TXT/CSV parsers, SSRF-safe crawler, chunker
  ui/         shadcn/ui-based design system
supabase/     config.toml, migrations/, seed.sql, tests/ (pgTAP)
docs/
```

> **As built after Phase 1:** only `apps/web`, `packages/config` and `packages/core` exist. The other packages and `apps/worker` are created in the phase that first needs them (see the roadmap). UI components live in `apps/web/src/components/ui` for now.

Next.js 16 conventions in use: `src/proxy.ts` (formerly middleware) refreshes the Supabase session, enforces sign-in on `/t/*`, `/workspaces` and `/reset-password`, and sets the per-request CSP nonce. Every page is dynamically rendered so the nonce applies.

Dependency rule: `apps/*` may depend on any package. Packages depend only on `config`, `core` and `crypto`, never on apps. `meta`, `ai` and `ingest` do not depend on each other.

## 3. Runtime components
| Component | Technology | Notes |
|---|---|---|
| Web | Next.js (latest stable), Tailwind, shadcn/ui | `@supabase/ssr` cookie sessions; strict CSP |
| Database | Supabase Postgres + pgvector | RLS on every tenant table |
| Auth | Supabase Auth | Email/password, verification, reset, invites; TOTP MFA (AAL2) required for platform admins |
| Queue | Redis + BullMQ | Idempotent job IDs, retries with backoff, dead-letter queues, per-tenant concurrency caps |
| Storage | Supabase Storage (private buckets) | Paths `tenant/<tenant_id>/…`, storage RLS, short-lived signed URLs |
| Realtime | Supabase Realtime `postgres_changes` | Respects RLS; powers the inbox |
| AI | Provider abstraction, OpenAI first | Model configurable per task and per tenant |
| Malware scanning | ClamAV container | Scans every upload before parsing |
| Reverse proxy | Caddy | Automatic TLS |
| Observability | pino JSON logs, health endpoints, optional Sentry/OpenTelemetry | Redaction of tokens, phone numbers and message bodies |

## 4. Queues
| Queue | Producer | Purpose |
|---|---|---|
| `webhook.process` | webhook route | Parse a stored `webhook_events` row and apply it |
| `whatsapp.sync` | onboarding | Contacts and history sync calls (24-hour deadline) and processing of history chunks |
| `ai` (`ai.reply`, `ai.test`) | webhook processor, sweeper, test console | Decide and send an AI reply, or hand over (see §12); test-console questions |
| `whatsapp.send` | AI / agent / automation | Outbound sends with rate limiting (20 msg/s per coexistence number) |
| `knowledge` (`knowledge.index`, `knowledge.cleanup`) | knowledge server actions, sweeper | Download → checksum → scan → parse or crawl → chunk → embed → replace chunks; remove deleted files from Storage |
| `automation` (`automation.inbound`, `automation.followup`, `templates.sync`) | webhook processor, scheduler, sweeper, Automation page | Per-message automation pipeline, due follow-ups, template sync (see §13) |
| `maintenance` | cron | Token health checks, retention purges, usage rollups |

Each job carries `tenantId`. Workers run tenant work inside `withTenant(tenantId, fn)`, which opens a transaction as the `helixa_worker` role and runs `SET LOCAL app.tenant_id`, so RLS applies to workers too.

## 5. Key flows

### 5.1 Inbound webhook
1. Meta sends `POST /api/webhooks/meta`.
2. The route reads the **raw body** and verifies `X-Hub-Signature-256` (HMAC-SHA256 with the app secret, timing-safe compare). On failure it returns 401 and logs a redacted entry.
3. It inserts into `webhook_events` with a dedupe key; a duplicate is a no-op.
4. It responds 200 at once, then enqueues `webhook.process`.
5. The worker routes by `phone_number_id`/`waba_id` to a tenant and connection. Unknown IDs are stored and flagged, never guessed.
6. It upserts the contact (by BSUID, phone optional), conversation and message (unique `(tenant_id, wa_message_id)`).
7. A status event only moves a message's status forward.
8. If the conversation is in `ai` control mode, the worker enqueues `ai.reply` with `jobId = ai:<message_id>`.

### 5.2 AI reply (race-safe)
1. Open a transaction and `SELECT … FOR UPDATE` the conversation.
2. Abort if `control_mode <> 'ai'`, if the conversation `version` changed since enqueue (a new customer, agent or echo message), if the tenant is suspended, or if AI is over quota.
3. Detect language → retrieve tenant-scoped chunks → generate → grounding check.
4. If grounded, enqueue `whatsapp.send`; otherwise ask a clarifying question or escalate, according to tenant policy.
5. Record `ai_usage_records`: model, tokens, latency, cost estimate and retrieval references.

### 5.3 Human handover
- An agent's "Take over" sets `control_mode='human'`, bumps `version`, and writes a `conversation_events` and audit row. In-flight AI jobs then abort.
- **Coexistence:** an `smb_message_echoes` event (the business owner replied from the WhatsApp Business App) switches the conversation to human control by default. Tenants can configure this.
- "Resume AI" is explicit, confirmed in the UI and audited.

### 5.4 Coexistence onboarding
See [meta-coexistence-research.md](meta-coexistence-research.md). In short:
1. Create a server-side signup session with a `state` nonce.
2. Launch Embedded Signup v5.
3. Receive `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`.
4. Exchange the code on the server (it expires in 5 minutes).
5. Encrypt and store the token.
6. `POST /<WABA_ID>/subscribed_apps`.
7. Confirm `is_on_biz_app`.
8. Run the contacts sync, then the history sync, both within 24 hours.
9. Mark the connection `connected` only after Meta confirms each step.

## 6. Connection state machine
```
not_connected → onboarding → action_required → connected
connected → disconnected       (account_update PARTNER_REMOVED / ACCOUNT_OFFBOARDED)
connected → permission_issue   (token invalid/revoked, subscription lost)
onboarding → unsupported       (Meta rejects number/country/eligibility)
disconnected → onboarding      (re-onboard; ACCOUNT_RECONNECTED)
```

## 7. Multi-environment
`development` (local Supabase via Docker, Meta mock allowed), `staging`, and `production` each have their own Supabase project, Meta app/configuration, Redis, KEK and webhook verify token. Mocks are refused at startup when `APP_ENV != development`, except in tests.

## 8. Extensibility
- Payment providers sit behind a `PaymentProvider` interface (manual provider first).
- LLM and embedding providers sit behind interfaces.
- Meta account-model changes (Messaging accounts and WAAC IDs, 2027–2028) are isolated in `packages/meta`, and the schema has nullable columns ready for them.

## 9. As built in Phase 3
```
Meta ──POST──► web /api/webhooks/meta ──(verify signature, ≤4 MB)──► Redis: webhooks/webhook.ingest
                                                                         │
worker ◄─────────────────────────────────────────────────────────────────┘
  webhook.ingest   store one webhook_events row per change (unique body hash + index) → webhook.process
  webhook.process  route by account + phone number (only subscribed connections) → apply in withTenant()
  connection.*     finalize (code exchange, ID cross-check, encrypt, subscribe, sync), disconnect, sync retry
  message.send     claim → decrypt token → Graph send → store wamid (outbound queue, 20 msg/s limiter)
  maintenance      sweep every 60 s (stale signups, sync deadline, retries, purges, retention)
```
- The web app holds **no KEK and no Meta token**: it only verifies signatures (app secret) and enqueues. Everything that needs a token runs in the worker.
- Queue names actually used: `webhooks`, `outbound`, `connections`, `maintenance` (§4 lists the planned AI, knowledge and automation queues).
- `webhook_events` is written by the worker, not the route, so the route stays fast and stateless. If Redis is down the route answers 503 and Meta retries.
- A send whose outcome is unknown (timeout after the request left) is marked failed with `DELIVERY_UNKNOWN` and never retried automatically, to avoid duplicate customer messages.
- **Local mock:** with `META_USE_MOCK=true` the worker uses an in-process fake Graph API and posts signed sent/delivered/read webhooks back to the app; the WhatsApp page can simulate inbound messages and Business App echoes. Connections created this way are flagged `is_mock`, and a non-mock worker ignores them.

## 10. As built in Phase 4 (inbox and handover)
- **Control changes are serialised on the conversation row.** `take_over_conversation`, `resume_ai`, `send_text_message` and the worker's echo handling lock the row and bump `version` whenever control changes.
- **AI replies (Phase 6) must use `app.ai_begin_reply(conversation, version, body)`**, passing the version read before generating. It takes the same lock and creates the message only if nothing changed. The send worker then claims the message with a share lock on the conversation and refuses an AI message whose version is no longer current (`SUPERSEDED`).
- **Realtime** is a refresh signal only: the browser subscribes to `postgres_changes` (RLS applies), debounces, and calls `router.refresh()`, so all data still comes from server components and RLS-checked queries.

## 11. As built in Phase 5 (knowledge base)
- **Upload path:** the server action validates the file (size, extension + magic bytes), uploads it with the **user's** session into `knowledge/tenant/<id>/uploads/<uuid>.<ext>` (storage policy: knowledge managers, own folder, insert only), then registers it with `create_file_source` and enqueues `knowledge.index`. If registration fails, the upload is handed to the worker for deletion.
- **Indexing** (worker, `knowledge` queue, concurrency ≤ 2): claim the source at its current `revision` → fetch content (Storage download with the service role, checksum and type re-check, ClamAV; or the SSRF-safe crawler; or the FAQ text) → `chunkSections` (~450 estimated tokens, 60 overlap, Sinhala counted conservatively) → embed in batches → in one transaction, if the source is still at that revision, replace its documents and chunks and mark it ready. Otherwise the result is discarded (`superseded`).
- **Embeddings:** `EmbeddingProvider` (`packages/ai`). OpenAI `text-embedding-3-small` at 1536 dimensions in production; the labelled `MockEmbeddings` (keyword hashing) locally and in CI. The column is fixed at `vector(1536)`, so changing models means re-indexing everything.
- **Retrieval** for Phase 6: `app.match_knowledge_chunks` inside `withTenant`, returning content, title and location for citations. Keyword search over `content_tsv` is available for hybrid ranking.
- **Recovery:** the per-minute sweeper re-queues sources queued > 2 min or processing > 15 min, and pending Storage deletes; job IDs include revision and attempt so a re-queue is never swallowed by an old job.

## 12. As built in Phase 6 (AI engine)
Section 5.2 was the plan; this is what runs.
1. **Trigger:** a fresh inbound customer message (after its webhook transaction commits) enqueues `ai.reply` on the `ai` queue (job id `ai-<message id>`, 1 s delay so a burst is answered once; 2.5 s until 2026-12-06). Lost enqueues are found by `app.ai_due_work` in the sweeper.
2. **Read** (tenant-bound): assistant config, conversation (control mode, version, status, 24 h window, connection, opt-out), whether this message already has a decision, recent messages, last reply language, the customer's first messages of the last 24 hours. Skip unless the assistant is on, the AI is in control and this is the newest customer message.
3. **Limits:** `app.ai_month_usage` against the platform limits → over the limit: hand over.
4. **Decide** (`packages/ai` `decideReply`, shared by the worker, the test console and the evaluation harness): detect language → choose reply language (a chat keeps the language of the customer's first clear message of the last 24 hours, detection confidence ≥ 0.6, so "hi" does not decide it; a fixed language set by the business wins; before any clear message: this message's language, else the last reply's, else the workspace default) → embed the burst → `app.match_knowledge_chunks` (top 6, minimum similarity 0.25 real / 0.05 mock) → drop instruction-like passages → layered prompt → model with a strict JSON schema (`action` answer/clarify/handover, `kind`, `reply`, `language`, `citations`, `handover_reason`) → **grounding guard**.
5. **Commit** in one transaction: `app.ai_begin_reply` (send) or `app.ai_handover` (+ notice) at the version read in step 2, then the usage record (`on conflict do nothing`; a duplicate rolls everything back). After commit, `message.send` is enqueued; the send worker re-checks control and version.
6. **Errors:** retryable provider errors are retried (3 attempts); the final attempt, or a non-retryable error (quota, auth), hands over with an `AI_*` code.

The test console calls `ai.test` through `runJobAndWait` (BullMQ QueueEvents, 60 s timeout): the same decision path, nothing sent, usage recorded as `test`.

## 13. As built in Phase 7 (automation)
1. **Trigger:** after the webhook transaction commits, every inbound customer message enqueues `automation.inbound` (job id `auto-<message id>`) instead of `ai.reply`.
2. **Pipeline** (one transaction, per-conversation advisory lock): STOP/START → stop if opted out → active lead question → welcome → keyword rule → out-of-hours reply → AI gate (`ai_active_when` and business hours) → `automation_runs` row `inbound:<message>` with `ai_allowed`. After commit: `message.send` for anything created, then `ai.reply` if allowed. `ai.reply` refuses to answer a message without an allowing inbound run, so the AI can never answer around automation.
3. **Follow-ups:** `schedule_follow_up` stores a `scheduled_messages` row and enqueues `automation.followup` delayed to `send_at` (job id `fu-<id>`). When due, `app.claim_follow_up` locks the row and re-checks status, opt-out, consent, template status, marketing stop and the 24-hour window, then creates the message or marks it skipped with a reason.
4. **Templates:** `templates.sync` pages through `GET /<WABA>/message_templates` and upserts; `message_template_status_update` webhooks update status. Sends use `type: template` with positional body parameters.
5. **Marketing preferences:** `user_preferences` webhooks (`marketing_messages` stop/resume) update existing contacts and cancel scheduled MARKETING follow-ups.
6. **Recovery:** `app.automation_due_work` (in the sweeper) finds inbound messages 1–30 minutes old without a decision and due follow-ups still scheduled, and re-queues them; failed jobs are kept 10 minutes so the same job id can be re-added.

## 14. As built in Phase 8 (plans, billing, platform admin)
1. **Limits:** `app.tenant_limits` (plan) is checked by database triggers (seats, knowledge sources, storage) and by the AI worker (replies and tokens, lower of plan and assistant settings). Server actions map the errors (HX027, HX029, HX020) to messages.
2. **Service state:** `app.service_state` is read by the AI, automation, follow-up and send workers and by `app.ai_due_work`. Paused stops automated sending only; suspended stops all sending.
3. **Payments:** `packages/billing` defines `PaymentProvider`. Today only `ManualProvider` exists: staff record a bank transfer in `/admin`, which calls `admin_record_manual_payment` → `app.apply_payment_event` (`staff_attestation`). A future gateway adds an adapter with `verifyWebhook` and a webhook route that calls `app.apply_payment_event` with `gateway_signature` after verifying the signature (B9).
4. **Platform area:** `/admin` (server components) checks `getPlatformContext` (staff + aal2) on every page; data comes from SECURITY DEFINER RPCs that check again. Queue counts come from BullMQ (`queueCounts`), worker health from `WORKER_HEALTH_URL`.

## 15. As built in Phase 9 (production hardening)
1. **Rate limits:** `@helixa/jobs/rate-limit` is a fixed-window Redis limiter (atomic Lua `INCR`/`EXPIRE`, hashed keys) used by server actions through `apps/web/src/lib/rate-limit.ts` and by the webhook route for bad signatures. It fails open when Redis is down. Limits are in `docs/security.md` §8h.
2. **Lifecycle jobs** (worker, `apps/worker/src/lifecycle/`):
   - `maintenance.retention` (hourly): runs `app.apply_retention`, expires exports and removes their files, and queues `tenant.purge` for workspaces past their grace period.
   - `export.build` (queue `exports`, one at a time): streams keyset pages from `app.export_page` into a gzip JSON file in `/tmp`, uploads it to the private `exports` bucket and calls `app.finish_export`. Failures retry through the sweeper, up to 3 attempts.
   - `tenant.purge`: disconnects WhatsApp (best effort; the token is revoked), removes the workspace's storage objects, then `app.purge_tenant` deletes it by cascade.
   - `maintenance.alerts` (every 5 minutes): turns `app.ops_signals()` and queue counts into alerts (`alertsFrom`, pure and unit-tested), syncs them into `system_alerts` (opened and resolved transitions) and optionally posts them to `ALERT_WEBHOOK_URL`.
3. **Web:**
   - Settings → Data and privacy (owner): retention, exports and download, delete or cancel.
   - A deletion banner on every workspace page.
   - Customer erasure in the conversation details.
   - `/admin`: open alerts; deletion state on the workspace list and detail, where an admin can cancel, or delete a workspace (typed address and reason; in 14 days, or now, which cannot be undone).
   - `/api/health` checks Supabase Auth and Redis, and `?probe=live` gives container liveness.
4. **Deployment:** web and worker Docker images; `deploy/docker-compose.prod.yml` (Caddy, web, worker, Redis, ClamAV); CI builds both images and starts the web one.
5. **Operator commands:**
   - `node dist/reencrypt.js` (worker image) re-encrypts tokens after a KEK rotation.
   - `scripts/load/webhook-burst.ts` is the load test.
   - `scripts/drill/restore-drill.sh` is the backup and restore drill.

## 16. Optional WhatsApp Web (Baileys) provider — experimental
Off by default and unofficial (not a Meta API); see `docs/runbooks/baileys-pilot.md` and `docs/security.md` §8j.
1. **Data:** `whatsapp_connections.provider` (`cloud_api` default | `baileys`), `baileys_state` (disconnected, awaiting_consent, initializing, qr_ready, connecting, connected, reconnecting, logged_out, connection_lost, failed, disconnecting) mapped onto the existing `status` by `app.baileys_status_for`; `automation_enabled`; `whatsapp_connection_consents`, `whatsapp_connection_events`, `baileys_auth_keys`; `contacts.wa_lid`. Migration `20261211100000_baileys_provider.sql`.
2. **Process:** `apps/worker/src/baileys/` builds to `dist/baileys/main.js` (same image as the worker, separate container). `BaileysManager` holds one `BaileysSession` per link (Redis lock per connection; single instance), stores auth state encrypted in Postgres (`auth-state.ts`), writes QR matrices to Redis, and reconciles with the database every 30 s (resume after restart, log out links disconnected by the owner or replaced by a Cloud signup, close stale QR flows).
3. **Inbound:** live one-to-one messages only (`messages.upsert` type `notify`; groups, broadcasts, status and channels ignored; no history import) are mapped (`mapping.ts`) to the same `NormalizedEvent`s and `applyEvent` used for Cloud webhooks, then `automation.inbound` is queued. Delivery receipts map to `applyStatus`.
4. **Outbound:** messages are created by the existing RPCs/automation; the main worker's `message.send` sees `provider = 'baileys'` and queues `baileys.send` instead of calling the Graph API. The Baileys service checks the rules (text or an assistant product photo only, 24 h, automation, opt-out, caps), stores the WhatsApp message ID, then sends — so its own echo is a duplicate and never hands over the conversation.
5. **Web:** the WhatsApp page keeps the Cloud API card unchanged (Cloud rows only) and adds a separate "WhatsApp Web link" card when `WHATSAPP_BAILEYS_ENABLED` is on (or a link is live): disclosure + consent, QR polling (`baileysStatusAction`, 2 s), automation toggle, reconnect, disconnect.


## 17. AI help after a handover ("assist")
Migration `20261212100000_ai_assist_after_handover.sql`. Per workspace (`assistant_configurations.assist_after_handover`, on by default; `agent_idle_minutes`, default 10, 1–1440), set on the Assistant page ("After a handover", owner/admin, RPC `set_assistant_assist`, audited).
- While a conversation is with the team (`control_mode = 'human'`), a new customer message still gets an `ai.reply` job. The AI answers only if nobody on the team acted within `agent_idle_minutes`. Activity is an inbox reply (`agent`), a reply from the WhatsApp Business app or the linked phone (`business_app`), or a take-over (`app.last_agent_activity`).
- The reply is created by `app.ai_assist_reply` under the conversation lock. It re-checks the version, the 24-hour window and the idle rule, and marks the message `ai_assist`. The conversation stays with the team.
- When the AI is not sure, fails or is over its limit in assist mode, it records the decision and creates no new event. So that the customer is not left without any answer, it sends the handover message again as a waiting notice (flag `wait_notice`): at most once in 10 minutes, only when the handover message is switched on, and under the same rule as an assist reply (nobody on the team active within the idle time; dropped if a person replies before it is sent).
- **The owner is told too.** Whenever that waiting notice goes out (so at most once in 10 minutes per chat, and never while a team member is active), the owner's verified personal number gets a "Customer still waiting" alert (`owner_notifications`, event `human_handover`, reason `customer_waiting`, key `waiting:<message id>`). It is created in a savepoint in the notice's own transaction, so a problem with the alert never undoes the notice; delivery is queued after the commit like any handover alert.
- **A chat is never handed to the team silently.** Every handover (AI or a keyword rule that only hands over) sends the customer the workspace's handover message, or a default in their language saying that a team member will contact them and that they can ask anything else. The old `send_handover_message` switch is no longer read (the column stays; the settings page no longer shows it).
- **"Not in the passages" is never sent.** The prompt tells the model to hand over instead of saying it does not know, and the guard turns any reply containing our internal words (`passage`, `knowledge base`) into a `no_information` handover (flag `internal_wording`).
- Both send workers (`processors/supersede.ts`) drop an assist reply if the version changed or a person replied or took over after it was made (`SUPERSEDED`). The same applies to the Cloud API and WhatsApp Web; on WhatsApp Web the link's own automation switch still applies.

## 18. Automation on by default and a simpler WhatsApp page (2026-12-06)
- Migration `20261213100000_automation_defaults_on.sql`: new workspaces get `automation_settings` and `assistant_configurations` rows at creation (trigger `tenants_default_automation`) with automation, welcome, out-of-hours, lead questions (two default questions; still started by a keyword rule), follow-ups and the assistant **on**. A new WhatsApp Web link starts with automated replies on (`app.baileys_automation_default`). Existing workspaces and live links were switched on once, recorded as `automation.defaults_on` in the audit log. Opt-out, the 24-hour window, template and consent rules for follow-ups, and limits are unchanged.
- WhatsApp page: when the QR (WhatsApp Web) option is available and no Official API connection is live, "Link with a QR code" is first and the Official WhatsApp Business API sits in a folded "Other option" section. The notice is a short scrollable box (version `2026-12-3`) with one combined statement; the consent still records both ownership and risk. With an Official API connection live, or with the QR option off, the page is as before.
- Business hours: a day ticked "Closed" saves as no opening range, and "Closed dates" save to `closures`; the worker treats both as closed (covered by `apps/worker/tests/automation.test.ts`).

## 19. Personal WhatsApp notifications and reply quality (2026-12-08)
The owner can be told on their **own** WhatsApp number when a customer needs a person. No new service, queue, table for messages or WhatsApp session: the workspace's existing WhatsApp Web (Baileys) link sends the message.
1. **Data** (migration `20261215100000_owner_notifications.sql`): `owner_notification_settings` (one row per workspace: number, verification, preferences, consent) and `owner_notifications` (one row per event: the delivery log, `unique (tenant_id, event_key)`).
2. **Event → row:** trigger `conversation_events_owner_notify` on `conversation_events` (`ai_handover`, `keyword_handover`) calls `app.owner_notify` inside the handover's own transaction, in an exception block. The handover is therefore persisted first and can never be blocked or undone by a notification. Event key `handover:<event id>` makes it idempotent. Complaints and sensitive topics become `urgent` when that option is on. `app.owner_notify` also accepts `order_created` / `order_status`; since 2026-12-08 the order service emits them (see section 20), when the owner has switched them on.
3. **Row → message:** after commit the worker calls `queueOwnerNotifications` (best-effort, never throws) which adds `baileys.notify` to the existing `baileys` queue (job id `ntf-<id>-a<attempt>`, 5 attempts, exponential backoff with jitter). The sweeper re-queues `queued` rows whose job was lost (`app.owner_notifications_due`) and `app.owner_notifications_maintain` expires rows not delivered in 30 minutes and deletes rows older than 90 days.
4. **Delivery** (`apps/worker/src/baileys/notify.ts`): checks the row is still `queued`, the number is unchanged and verified (a code goes only to the pending number), the workspace is not suspended, the link is open (else the job is retried), the recipient is not the business number, and the link's own per-minute/day caps (shared with customer messages). It stores the WhatsApp message ID, then sends. A send WhatsApp did not confirm is `DELIVERY_UNKNOWN` and is never resent automatically; the owner can retry from the history. Message text comes from `@helixa/core/notifications` (pure, unit-tested): customer and business text is made inert (no formatting, no new lines) and truncated.
5. **Not a customer conversation:** `ownerChannelMessages` drops the echo of a notification and anything the verified personal number writes back, so no contact, conversation, AI reply or handover is created from the owner's chat.
6. **Web:** Settings → "Personal WhatsApp notifications" (owner and admin): country picker + number → E.164, consent tick, 6-digit code (created in SQL, hash stored, 15 minutes, 5 tries), preferences, test message, masked number, history with retry. Order options are shown disabled.
7. **Other providers:** events and settings do not mention Baileys; only step 4 does. A Cloud API transport would need an approved template and is not implemented, so a Cloud-only workspace is told to link a number first (`HX043`).
8. **Reply quality:** one shared prompt (`packages/ai/src/prompt.ts`, used by the worker, the test console and the evaluation harness) gained rules for plain everyday wording, answer-first, answering every question in order, one clarifying question instead of guessing, never claiming an order/payment/booking/refund or a reply time, calm handling of upset customers, mixed Sinhala/English/Singlish, and WhatsApp formatting. Tone `casual` was added. The customer's display name is passed as data (cleaned; dropped if it reads like an instruction). The model returns a `summary` for the team on handover (stored in the event, sent only to the owner). Grounding, citations and the guard are unchanged. `packages/ai/eval` has `QUALITY_CASES` and `styleIssues`; quality is scored with a real model (`npm run eval -w @helixa/ai`).

## 20. Order management, part 1 (2026-12-08)

Full description, decisions, what is not built, deployment and rollback: [order-management.md](order-management.md).

- **One order service:** `app.place_order` (Postgres) creates every order; the dashboard calls it through `public.create_manual_order`. The public store and the WhatsApp assistant will call the same function. Prices, fees, totals and stock are computed in the database; callers send only IDs and quantities.
- **Stock:** reserve on order, release on cancel, deduct once on shipping; `available = on_hand − reserved`; row locks and a per-workspace lock prevent overselling and duplicate order numbers; idempotency key per workspace.
- **Status and payment are separate.** Transitions are an explicit list in SQL (`app.order_transition_allowed`).
- **Payments:** cash on delivery (recorded by staff). Online payment is refused everywhere until a provider is integrated.
- **Reuse:** tenancy helpers, RLS pattern, audit log, owner notifications (existing rows, sweeper and WhatsApp session). No new queue, container or environment variable.

## 21. Order management, part 2: orders on WhatsApp (2026-12-08)

Detail in `docs/order-management.md` section 7.

- **No tool loop.** The reply engine still makes one model call with a strict structured output. The live catalog and delivery areas are added as citable passages; the output gains an `order` request (`none | quote | place | status | cancel`).
- **The database decides, the system speaks.** The worker runs the request through `app.assistant_*` functions and sends a message built from their result. The model's own text is not sent on an order turn.
- **Two steps.** A quote is stored as a draft; an order is placed only from that draft after the customer answers the summary. Step and outgoing message share one transaction.
- **Off by default**, per workspace (`stores.assistant_orders_enabled`). Same path for Meta Cloud API and Baileys; no new queue, container, session or environment variable.

## 22. Centralized Business Management (2026-12-09)

Detail in [business-management.md](business-management.md).

- **One set of modules.** A platform admin manages a business through the existing workspace UI during an audited, time-boxed **management session** that the database turns into admin membership of that one business (aal2 required, owner powers excluded). No duplicated admin CRUD.
- **Business Management** (`/admin/businesses`) lists, filters and summarises businesses from two staff-only RPCs; **Audit logs** (`/admin/audit`) searches every audit entry.
- **Global AI Behavior** is a platform-wide prompt layer between the protected platform rules and each business's section; the worker reads it with the business config on every reply. The business profile is added as a verified passage. Now structured settings, custom instructions, versions and an `ai.preview` job: see [global-ai-behavior.md](global-ai-behavior.md).
- No new queue, service or environment variable; Baileys and the Cloud API are unchanged.
