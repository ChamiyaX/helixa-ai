# Helixa AI — Implementation Roadmap

_Last updated: 2026-12-05 (Phase 9)_

## Status
| Phase | Name | Status |
|---|---|---|
| 0 | Discovery & architecture | ✅ Done |
| 1 | Project foundation (milestone 1) | ✅ Done (2026-12-04). CI passed on GitHub |
| 2 | Tenant dashboard | ✅ Done (2026-12-04) |
| 3 | WhatsApp Coexistence | 🟡 **Complete except live verification** (2026-12-04). Works only against the labelled local mock until B3–B5 and B7 are done |
| 4 | Conversation inbox | ✅ Done locally (2026-12-04), against the local WhatsApp mock. CI runs on next push |
| 5 | Knowledge base | ✅ Done locally (2026-12-05) with **labelled MOCK embeddings** until B8 (OpenAI key). CI runs on next push |
| 6 | AI engine | ✅ Done locally (2026-12-05) with the **labelled MOCK assistant and embeddings**. Real-model evaluation waits for B8. CI runs on next push |
| 7 | Automation | ✅ Done locally (2026-12-05), against the local WhatsApp mock. Templates and marketing opt-out webhooks need live verification (B12). CI runs on next push |
| 8 | SaaS plans & admin | ✅ Done locally (2026-12-05). Manual payments only until B9; placeholder prices (B13). CI runs on next push |
| 9 | Production hardening | ✅ Done locally (2026-12-05): drill, load test and runbooks recorded. Hosted drill, real-model load test and first VPS deploy wait for B7/B8/B15 |

## Blockers & open items (visible list — keep current)
| # | Item | Owner | Blocks |
|---|---|---|---|
| ~~B1~~ | ~~Install Docker Desktop~~ (done) | — | — |
| ~~B2~~ | ~~Create a GitHub repository and push~~ (done: private repo, CI green) | — | — |
| B3 | Meta Business portfolio + **Business Verification** | You | Phase 3 live |
| B4 | Meta developer app, **Tech Provider** enrolment, Login for Business config | You | Phase 3 live |
| B5 | **App Review** (Advanced Access) + Access Verification | You | Real customer onboarding |
| B6 | Confirm **Sri Lanka (+94)** coexistence eligibility (research Q1) | You + Meta support | Go-to-market |
| B7 | Public domain + VPS for the HTTPS webhook URL | You | Phase 3 live |
| B11 | Live Phase 3 verification with a real number (checklist under Phase 3) | You + us | Marking Phase 3 done |
| B8 | OpenAI API account (then set `OPENAI_API_KEY`, `AI_USE_MOCK=false` on the worker, re-index, and run `npm run eval -w @helixa/ai`) | You | Real embeddings (Phase 5); real AI replies and the real-model evaluation (Phase 6) |
| B12 | Live check of Phase 7 Meta features with a real number: template sync and template sends, `message_template_status_update` and `user_preferences` webhooks (subscribe both fields; `user_preferences` is being rolled out gradually) | You + us | Relying on templates and marketing opt-outs in production |
| B9 | Payment gateway choice | You | Phase 8 real payments (the manual provider works until then) |
| B13 | Set real plan prices and limits (seeded LKR prices are placeholders), write the billing terms (trial, cancellation, refunds), set `BILLING_MANUAL_INSTRUCTIONS` | You | Invoicing real customers |
| B14 | Production: add the first platform admin by SQL, and check that TOTP MFA is enabled in the hosted Supabase project (Auth → MFA) | You + us | Using /admin in production |
| B10 | Legal/privacy review (Sri Lanka PDPA, terms, privacy policy); includes the data request wording and breach notification duties (`docs/runbooks/data-requests.md`, `incident-response.md`) | You | Launch |
| B15 | Production infrastructure: VPS, domain/DNS, Supabase Pro project (PITR), off-platform backup storage, container registry, uptime monitor, alert channel (`ALERT_WEBHOOK_URL`) | You | First production deploy (`docs/runbooks/deploy.md`) |
| B16 | Before launch: external penetration test; hosted restore drill on staging; re-run the load test with the real model (`AI_CONCURRENCY` sizing) and on the production VPS size | You + us | Launch with real customers |

## Definition of Done (every feature)
- DB migrations implemented
- Server-side authorization and tenant isolation tested
- Validation and error states exist
- Automated tests pass
- Logs and audit events appropriate
- Docs updated
- No secrets exposed
- Works in a reproducible local environment

## Per-phase gate
Format → lint → typecheck → tests → review the diff → fix failures → update docs and this roadmap.

---

## Phase 1 — Foundation (milestone 1)
**Scope**
- Monorepo (npm workspaces + Turborepo), TypeScript strict, ESLint, Prettier.
- `packages/config`: Zod env validation and central brand config.
- `packages/core`: RBAC matrix and error types.
- Supabase local stack. Migrations for `profiles`, `tenants`, `tenant_memberships`, `tenant_invitations`, `tenant_settings`, `onboarding_progress`, `platform_admins`, `support_access_grants` and `audit_logs`, plus `app.*` helper functions, RLS policies and the `helixa_worker` role.
- Seed data: 2 demo tenants with users in each role.
- Next.js app: landing page (placeholder copy), sign-up/in/out, email verification, password reset, workspace creation (owner membership created atomically), invitations (hashed tokens, expiry), member role management.
- Dashboard shell at `/t/[slug]`: navigation, onboarding checklist, empty/loading/error states, audit log list.
- GitHub Actions CI: lint, typecheck, Vitest, pgTAP, Playwright smoke.

**Result (2026-12-04, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (all workspaces) | ✅ clean |
| Unit tests (Vitest: core 34, config 5, web 18) | ✅ 57 passed |
| pgTAP (`npm run db:test`) | ✅ 67 assertions passed |
| API isolation tests (`npm run test:integration`) | ✅ 7 passed |
| Playwright e2e (`npm run test:e2e`) | ✅ 4 passed (sign-up → email confirm → workspace → invite → accept; cross-tenant 404; agent restrictions) |
| Production build (`next build`) | ✅ |
| GitHub Actions CI | ✅ passed (run 47361154562) |

**Deliberate Phase 1 scope decisions (visible, not hidden TODOs)**
- **Invitation emails are not sent yet.** The inviter gets a single-use link to share. Transactional email arrives with the production email provider (B-list, staging).
- **Rate limiting** relies on Supabase Auth's built-in limits for now; Redis-based limits for app endpoints arrive with Redis in Phase 3.
- `apps/worker` and the `db/crypto/meta/ai/ingest/ui` packages are **not created yet**. Each is created in the phase that first needs it. UI components live in `apps/web/src/components/ui` until a second app needs them.
- Settings were read-only in Phase 1; editing shipped in Phase 2.
- ESLint stays on v9 because Next.js's lint plugins do not support ESLint 10 yet.

**Acceptance criteria**
1. From a clean clone with Docker running, `npm install && npm run setup && npm run dev` works.
2. A new user can sign up, verify email (local mail catcher), create a workspace, and invite a second user who accepts and sees the workspace.
3. pgTAP: for every Phase 1 table, a member of tenant A cannot select, insert, update or delete tenant B rows. An `agent` cannot change memberships. `audit_logs` cannot be updated or deleted.
4. API tests: a forged slug, foreign tenant ID or non-member request returns 403/404 with no data leak.
5. Lint, typecheck and all tests pass locally and in CI. No secrets in the repo.

## Phase 2 — Tenant dashboard
Settings, team management UI, audit log filters, full navigation with clearly labelled "coming soon" areas, responsive layout.
**AC:** role-gated pages and actions are tested; every settings or team change writes an audit event.

**Delivered**
- Migration `20261204200000_phase2_settings_ownership.sql`: `update_tenant_settings` (owner/admin; validates the name, the IANA time zone against `pg_timezone_names`, and the language; audits a per-field `{from,to}` diff; a no-op save writes nothing) and `transfer_ownership` (owner only; target must be a member; the previous owner becomes admin; audited). Both refuse changes in a non-active workspace (`HX011`). New index for category-filtered audit queries.
- **Settings page**: editable name, time zone, default customer language (English / Sinhala / Singlish) and "pause AI when we reply from the WhatsApp Business App" for owners and admins; read-only for other roles. Meta billing mode stays read-only with a plain explanation. Owners get a **Transfer ownership** section that requires typing the workspace address.
- **Account page** (`/account`): display name and interface language. Personal, so not tenant-audited; RLS and column grants restrict edits to your own name and locale.
- **Audit log**: filters for event type, person and date range (Sri Lanka time), keyset pagination (50 per page, `created_at` + `id` cursor), readable descriptions of settings diffs and ownership transfers.
- **Responsive navigation**: on small screens a top bar with a menu that closes on navigation or Escape; the sidebar shows from `md` up. Account link in the sidebar and the workspaces header.
- CI actions bumped to `checkout@v7`, `setup-node@v7`, `upload-artifact@v7` (Node 20 deprecation).

**Result (2026-12-04, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (all workspaces) | ✅ clean |
| Unit tests (Vitest: core 38, config 5, web 25) | ✅ 68 passed |
| pgTAP (`npm run db:test`) | ✅ 86 assertions passed |
| API tests (`npm run test:integration`) | ✅ 13 passed (incl. cross-tenant and role denials for the new RPCs, profile edit limits, audit cursor paging) |
| Playwright e2e (`npm run test:e2e`) | ✅ 7 passed (settings edit → audit filter, account update, ownership transfer, agent read-only, admin cannot transfer, mobile menu) |
| Production build (`next build`) | ✅ |
| GitHub Actions CI | ⏳ runs on next push |

**Deliberate Phase 2 scope decisions**
- Audit dates and timestamps are shown in Sri Lanka time (Asia/Colombo); per-workspace display time zones come later.
- The Sinhala interface (`locale = si`) is stored now; translated UI strings arrive incrementally.
- Password change uses the existing email reset flow instead of an in-app form.
- The integration test for audit paging creates a throwaway workspace (`itest-audit-*`) in the local database; `npm run db:reset` clears it.

## Phase 3 — WhatsApp Coexistence
`packages/meta`; signup sessions + `state`; Embedded Signup v5 launcher; server code exchange; envelope-encrypted token storage; `subscribed_apps`; `is_on_biz_app` check; contacts and history sync jobs with 24-hour deadline monitoring; webhook GET verify and POST ingest (signature, dedupe, queue); inbound/outbound text; status sync; echoes; `account_update` handling; connection state machine; redacted operator diagnostics; a clearly labelled mock Meta server for dev/tests.
**AC:** signature tests (valid, invalid, missing, altered); duplicate and out-of-order tests; a test for each state transition; a test proving no token in logs. A live end-to-end test with a real number once B3–B5 are done; until then the phase is marked **"complete except live verification"**.

**Status: complete except live verification (2026-12-04).** Nothing has been tested against Meta. Every flow below runs against the **LOCAL MOCK** (`META_USE_MOCK=true`), which the UI labels "MOCK — not connected to Meta" and which is refused in staging/production.

**Delivered**
- `packages/crypto`: envelope encryption (AES-256-GCM, a per-value DEK wrapped by a versioned KEK, AAD bound to tenant + connection), key rotation (`reencrypt`, `ENCRYPTION_KEK_PREVIOUS`), and a `redact()` helper used by all worker logs.
- `packages/meta`: webhook signature and subscription verification; a webhook splitter/normaliser for `messages`, statuses, `smb_message_echoes`, `history` (including the declined-sharing error 2593109), `smb_app_state_sync` and `account_update`; a Graph client with `appsecret_proof`, timeouts and error classification (auth / permission / rate limit / transient / ambiguous / permanent); the connection state machine; and the labelled mock (Graph API + webhook builders).
- `packages/jobs`: typed BullMQ queues (`webhooks`, `outbound`, `connections`, `maintenance`) with deterministic job IDs.
- Migration `20261204300000_phase3_whatsapp.sql`: connections, encrypted credentials, signup sessions, webhook events, contacts (BSUID-first), conversations, messages and status events; RLS for users and for the `helixa_worker` role; audited RPCs `start_whatsapp_signup`, `begin_whatsapp_connection`, `disconnect_whatsapp` and `send_text_message` (24-hour window, opt-out and connection checks in SQL).
- `apps/worker`: ingest → route → apply (idempotent), finalize (code exchange → cross-check the IDs the browser reported → `is_on_biz_app` → encrypt → `subscribed_apps` → contacts/history sync requests), sends with retry and ambiguous-failure handling, status sync (forward-only), echo handover, `PARTNER_REMOVED` / `ACCOUNT_OFFBOARDED` / `ACCOUNT_RECONNECTED`, and a sweeper (stale signups, sync retries, missed 24-hour deadline, credential purge, 30-day webhook retention).
- Web: `/api/webhooks/meta` (GET handshake; POST: 4 MB cap → signature check → enqueue; no KEK or tokens in the web app); the WhatsApp page (Embedded Signup v5 launcher, status, guidance, redacted diagnostics, disconnect, mock connect and webhook simulator); a **basic** inbox (conversation list, thread, reply), labelled as such; Inbox and WhatsApp enabled in the navigation. The Facebook SDK CSP and `same-origin-allow-popups` COOP apply only on the signup page.
- `npm run setup` now also starts Redis (`docker-compose.yml`) and writes `apps/web/.env.local` and `apps/worker/.env.local` with random local-only secrets and the mock on. CI runs the worker's tests and builds it, and Playwright starts the worker.

**Result (2026-12-04, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (all workspaces) | ✅ clean |
| Unit tests (core 38, config 9, crypto 8, meta 38, web 26, worker 4) | ✅ 123 passed |
| pgTAP (`npm run db:test`) | ✅ 128 assertions passed |
| API tests, web (`npm run test:integration`) | ✅ 19 passed (credentials and signup sessions unreadable, raw payloads unreadable, no cross-tenant reads, cross-tenant and wrong-role RPC denials) |
| Worker pipeline tests (real DB, mock Graph) | ✅ 16 passed (finalize, dedupe, out-of-order and early statuses, echo handover, history/contacts, errors, sweeper, mock refused, partner removed, no secrets in logs) |
| Playwright e2e | ✅ 9 passed (mock connect → simulated inbound → inbox → reply → Read; agent read-only) |
| Builds (`next build`, worker bundle) | ✅ |
| **Live Meta verification** | ⛔ **blocked on B3–B5, B7** |

**Deliberate Phase 3 scope decisions**
- The inbox is a basic view (no assignment, search, notes or realtime); the full inbox is Phase 4. It refreshes by polling every few seconds.
- Text messages only for sending; inbound media is stored as a typed placeholder.
- Template messages (outside the 24-hour window) are not implemented; the UI explains why a reply is blocked.
- Sending to a contact that only has a BSUID (no phone) is not attempted until Meta documents it (research Q8).
- No KEK rotation CLI yet: `reencrypt` exists in `@helixa/crypto`; the runbook is in deployment.md §2b.

**Live verification checklist (when B3–B5 and B7 are done)**
1. Set the real `META_*` values, `META_USE_MOCK=false`, and subscribe the five webhook fields to `https://<domain>/api/webhooks/meta`.
2. Connect a real WhatsApp Business App number (≥ 2.24.17), ideally Sri Lankan (B6).
3. Confirm the v5 session message shape (`messaging_account_ids`, Q4), `is_on_biz_app: true`, the `subscribed_apps` call, and both sync requests.
4. Exchange messages both ways; reply from the phone app (echo → handover); check sent/delivered/read.
5. Unlink from the phone or remove the partner and confirm the `account_update` handling.

## Phase 4 — Conversation inbox
List, filter and search; thread with history and echoes; assignment; agent replies with 24-hour window enforcement; internal notes; take over and resume AI with confirmation; realtime.
**AC:** race test (AI job vs takeover never both send); handover audit trail.

**Status: done locally (2026-12-04).** Like Phase 3, it runs against the labelled local WhatsApp mock until live Meta access exists.

**Delivered**
- Migration `20261205100000_phase4_inbox.sql`: `conversation_events` (handover, assignment and status trail), `internal_notes`, `unread_count` and `resolved_at` on conversations, trigram indexes for search, and Realtime publication for the inbox tables.
- Audited RPCs: `assign_conversation` (supervisors and up assign anyone who can reply; agents may only claim an unassigned conversation or release their own), `set_conversation_status`, `take_over_conversation`, `resume_ai` (supervisors and up, confirmed in the UI), `add_internal_note` (the note text is not copied into the audit log) and `mark_conversation_read`. `send_text_message` now also records the handover, claims unassigned conversations and clears unread. `search_conversations` is `SECURITY INVOKER`, so RLS limits it to the caller's workspaces.
- **AI vs human race safety:** `app.ai_begin_reply()` (for the Phase 6 AI engine) creates an AI message only if the conversation is still under AI control at the version the reply was generated for, inside the 24-hour window, under the same row lock that every human control change takes. The send worker re-checks under a share lock and marks a superseded AI reply `SUPERSEDED` instead of sending it.
- Worker: inbound messages raise `unread_count` and reopen resolved conversations; Business App echoes record a `handover_business_app` event.
- **Inbox list:** Open / Mine / Unassigned / Human handling / Resolved / All views, search over names, numbers and message text, unread badges, assignee, keyset paging.
- **Conversation page:** one timeline of messages, internal notes and handover events; "show earlier" paging; customer panel (number or "privacy ID only", opt-out); assignment, status, take over, resume AI (with a confirmation tick-box) and notes. The page says plainly that the AI assistant itself is not switched on yet.
- **Realtime:** Supabase Realtime `postgres_changes` (RLS-filtered) triggers a server re-render; a "Live" indicator shows the socket state, with 15-second polling only while disconnected.
- Audit log: a "Conversations" category with readable descriptions (assignee names instead of ids).

**Result (2026-12-04, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (all workspaces) | ✅ clean |
| Unit tests (core 38, config 9, crypto 8, meta 38, web 30, worker 4) | ✅ 127 passed |
| pgTAP (`npm run db:test`) | ✅ 179 assertions passed (51 new: roles, cross-tenant denials, search isolation, version guard, audit trail) |
| Integration (`npm run test:integration`: web 22 + worker 22) | ✅ 44 passed, including the **race tests**: a take-over before the send, a stale reply, and a take-over holding the lock while the AI reply or the send waits on it; plus a concurrent loop that never sends a superseded reply |
| Playwright e2e | ✅ 12 passed (owner workflow, live update over Realtime, agent and viewer limits) |
| Builds (`next build`, worker bundle) | ✅ |

**Deliberate Phase 4 scope decisions**
- Unread is per conversation, not per team member.
- Search uses `ILIKE` with trigram indexes (good for names, numbers and Sinhala/Singlish text fragments); ranking and full-text search can come later.
- Notes cannot be edited or deleted (they are part of the trail).
- An AI reply that was already being sent when a take-over happens can still arrive; anything not yet claimed by the sender is stopped.
- Media messages still show as a typed placeholder; templates for the closed 24-hour window remain out of scope.

## Phase 5 — Knowledge base
Uploads to private storage; ClamAV; PDF/DOCX/TXT/CSV parsers; SSRF-safe crawler; FAQ editor; chunking; embeddings; HNSW; re-index and delete cascade; status UI.
**AC:** SSRF suite (private ranges, redirects, DNS rebinding); EICAR upload rejected; tenant-filtered retrieval tests; deleting a source removes its chunks and objects.

**Status: done locally (2026-12-05).** Embeddings use the clearly labelled **LOCAL MOCK** (keyword hashing, not an AI model) until an OpenAI key exists (B8). The OpenAI adapter is written and unit-tested against a fake server, but has **not** been called against the real API.

**Delivered**
- `packages/ai`: `EmbeddingProvider` with an OpenAI adapter (`text-embedding-3-small`, 1536 dimensions, batching within the documented limits, safe error mapping, quota errors not retried) and `MockEmbeddings` (refused in staging/production; shown with a MOCK badge). Sinhala-aware text normalisation and token estimates.
- `packages/ingest`: file type detection (extension **and** magic bytes / UTF-8), parsers for PDF (`unpdf`), DOCX (`mammoth`), CSV and text with page/row/character/time caps; paragraph-aware chunking with overlap; a clamd INSTREAM client; an SSRF-safe fetcher and same-site crawler (robots.txt, noindex, page/size/time caps).
- Migration `20261206100000_phase5_knowledge.sql`: `knowledge_sources`, `knowledge_documents`, `knowledge_chunks` (`vector(1536)`, HNSW cosine index, `simple` tsvector), `knowledge_storage_cleanup`; private Storage bucket `knowledge` with an upload-only policy for this workspace's folder; audited RPCs (create file / website / FAQ, edit FAQ, re-index, delete, discard upload); worker functions `app.match_knowledge_chunks` (tenant-bound, iterative HNSW scan) and `app.knowledge_due_work`.
- Worker: `knowledge.index` (download → checksum → re-detect type → malware scan → parse or crawl → chunk → embed → replace chunks only if the claimed revision is still current) and `knowledge.cleanup` (removes deleted files from Storage); the sweeper re-queues lost or stuck work.
- Knowledge page: upload, website, FAQ add/edit, status with auto-refresh, re-index, delete with confirmation, skipped-page details, MOCK and "Not scanned (development)" badges. Agents and viewers can read only. Audit category "Knowledge".
- Setup: the worker gets the local service role key and `AI_USE_MOCK=true`; ClamAV is an opt-in compose profile (`npm run setup -- --with-clamav`).

**Result (2026-12-05, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (9 workspaces) | ✅ clean |
| Unit tests (incl. ai 10, ingest 72: SSRF tables, redirects, DNS rebinding, parsers, chunking, fake clamd with EICAR; config 11) | ✅ all passed |
| pgTAP (`npm run db:test`) | ✅ 233 assertions passed (54 new: permissions, upload policy, bucket privacy, tenant-filtered retrieval, re-index, delete cascade, audit) |
| Integration (`npm run test:integration`: web 22 + worker 35, +1 with ClamAV) | ✅ 57 passed — 13 new: FAQ/file/website indexing, scan outcomes, SSRF refusal, provider errors, superseded revisions, **retrieval isolation**, **delete removes chunks and the stored file** |
| Playwright e2e | ✅ 15 passed (3 new: add FAQ and file and see them indexed, delete; private-address refusal; agent is read-only) |
| Builds (`next build`, worker bundle incl. PDF parsing) | ✅ |
| Real ClamAV + EICAR (`npm run setup -- --with-clamav`, then the worker integration suite) | ✅ EICAR upload flagged `INFECTED` and never indexed; a clean file passes. This test skips automatically when clamd is not running (it does not run in CI) |

**Deliberate Phase 5 scope decisions**
- Retrieval testing UI ("ask a question, see the passages") is part of Phase 6, where the web app gets the AI engine.
- One FAQ entry per source; no bulk FAQ import yet (CSV upload covers lists).
- Scanned PDFs (images of text) are rejected with a clear message; OCR is out of scope.
- A failed re-index keeps the previous chunks answering; editing an FAQ removes its old answer at once.
- Websites: public pages on the same site only, at most 50 pages; no scheduled re-crawl yet.

## Phase 6 — AI engine
Provider abstraction; language detection (Sinhala script range U+0D80–U+0DFF; Singlish heuristics + LLM fallback); same-language replies; RAG with citations; grounding check; escalation; injection defences; usage metering and quotas.
**AC:** Sinhala, English and Singlish evaluation set meets thresholds; injection corpus passes; no reply sent when grounding fails; usage recorded per response.

**Status: done locally (2026-12-05).** Replies run on the clearly labelled **LOCAL MOCK assistant** (quotes the best-matching sentence; does not translate; not an AI model) until an OpenAI key exists (B8). The OpenAI chat adapter (Responses API, strict JSON-schema output) is unit-tested against a fake server but has **not** been called against the real API. The real-model evaluation (thresholds below) is therefore **not yet run**.

**Delivered**
- `packages/ai`:
  - `ChatProvider` with `OpenAIChat` (`POST /v1/responses`, `text.format` strict JSON schema, `store: false`, `max_output_tokens`, refusal/incomplete handling, quota vs rate-limit errors without provider text) and `MockChat`.
  - Language detection (Sinhala script share; Singlish lexicon and suffixes) and reply-language choice (match the customer, or a fixed language).
  - Layered prompt: fixed platform rules first; tenant text (name, description, instructions) in a lower section that cannot override them; retrieved passages wrapped as quoted data with IDs; history capped at 12 turns.
  - **Grounding guard** run on every model output before anything is sent: valid structured output; a knowledge answer must cite passages it was given; every number, price, link and email in the reply must appear in a cited passage (clarifying questions may also echo the customer's own words); small talk may contain no facts; no prompt markers; length cap. Any failure hands over.
  - Injection heuristics: suspicious customer messages are flagged; knowledge passages that address the AI (poisoned pages) are dropped before the prompt.
  - Price table (checked 2026-12-05) and per-response cost estimate; mock usage costs 0.
- Migration `20261207100000_phase6_ai.sql`: `assistant_configurations` (off by default), `ai_usage_records` (unique per triggering message), `ai_handover` conversation event, `app.ai_handover` (same version guard as `app.ai_begin_reply`), `app.ai_month_usage`, `app.ai_due_work` (sweeper), `update_assistant_configuration` (owner/admin, audited by field name only), `ai_usage_summary`.
- Worker: `ai.reply` (debounce, 2.5 s at the time and 1 s since 2026-12-06, answers a burst once; checks assistant on, AI control, 24 h window, opt-out, connection, monthly limits; retrieve → decide → commit **only if the conversation is still AI-controlled at the version read**, else `superseded`); handover with an optional notice on guard failure, no knowledge, media, limit reached, or a final provider error; `ai.test` for the test console; the sweeper re-queues lost replies.
- Assistant page: settings (enabling needs an explicit confirmation), this month's usage against limits with an outcome breakdown, the test console (answer, reply language, cited passages, checks), recent decisions, MOCK badges. Supervisors can test; agents and viewers read only. Inbox shows "The AI handed this to your team" with the reason. Audit category "Assistant".

**Evaluation (`packages/ai/eval`)**
- Language detection: 60 samples (20 each). Unit test threshold ≥ 95 % per language.
- Injection corpus: 9 attacks (instruction override in English/Singlish/Sinhala, prompt extraction, role-play, a fake passage in the message, phishing, two poisoned knowledge passages) run against an adversarial "obedient" model. **Every one must end in a handover** — the guard, not the model, is what stops them.
- Q&A set: 16 questions (7 English, 5 Singlish, 4 Sinhala) over a fictional shop's knowledge, each expected to be answered (with required facts) or handed over.
  - CI (mock): English and Singlish ≥ 80 % each (currently 7/7 and 4/5), handover questions never answered, **zero unsupported facts sent**. The mock cannot read Sinhala, so Sinhala is measured only with a real model.
  - **Real model** (`npm run eval -w @helixa/ai` with `OPENAI_API_KEY`): overall ≥ 85 %, each language ≥ 80 %, reply language matches ≥ 90 %, zero unsupported facts. **Pending B8.**

**Result (2026-12-05, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (9 workspaces) | ✅ clean |
| Unit tests (incl. ai 51: language, prompt, guard, injection corpus, mock eval, OpenAI adapter against a fake server, pricing; config 12) | ✅ all passed |
| pgTAP | ✅ 271 assertions passed (38 new: config RPC permissions and validation, audit without instruction text, usage idempotency and isolation, monthly usage, handover version guard, sweeper) |
| Integration (web 22 + worker 47, +1 with ClamAV) | ✅ 69 passed — 12 new: off by default, grounded answer sent and metered, idempotent jobs, burst, handover without knowledge, **grounding failure sends nothing**, **take-over during generation wins**, outage retry then handover, limit, tenant isolation, sweeper, test console |
| Playwright e2e (from a freshly reset database) | ✅ 17 passed (2 new: test console, confirmed enable, AI answer in the inbox, handover in the inbox, audit; role limits) |
| Builds | ✅ |

**Deliberate Phase 6 scope decisions**
- Business hours and out-of-hours behaviour are Phase 7.
- Limits are soft under concurrency (a few in-flight replies may pass the limit) and are platform-managed defaults (1000 replies, 5 M tokens per month; since `20270101100000` a high safety cap, the plan decides) until plans arrive in Phase 8.
- Media messages from customers (images, voice) are handed to the team; the AI reads text only. It can send a product's own picture with its details (see `docs/order-management.md`, part 12).
- No LLM fallback for language detection yet: the heuristic is good enough on the evaluation set; revisit with real-model data.
- A clarifying question is only used when the workspace chooses it; the default is to hand over.

## Phase 7 — Automation
Business hours; out-of-hours replies; welcome messages; keyword triggers; lead capture; consented follow-ups; opt-out (STOP); templates; retries and dedupe.
**AC:** never messages an opted-out contact; scheduling is idempotent.

**Status: done locally (2026-12-05)**, against the labelled local WhatsApp mock. Template sync and template sends, and the `user_preferences` / `message_template_status_update` webhooks, are built from Meta's reference pages (checked 2026-12-05) but have **not** been exercised against the real API (B12). Helixa does not claim legal compliance: it records consent and opt-outs and enforces them; the business remains responsible for obtaining permission (B10).

**Delivered**
- `packages/core`: business hours (`hours.ts`: weekly ranges per day, closed dates, IANA time zones, `isOpen` / `nextOpening` / `closedSince`, DST-safe `zonedInstant`) and automation rules (`automation.ts`: STOP/START phrases incl. Sinhala, whole-message only; keyword matching; rule and lead-field schemas; answer validation; `{{placeholder}}` rendering).
- Migration `20261208100000_phase7_automation.sql`: `automation_settings` (everything off by default), `keyword_rules`, `leads`, `contact_consents` (append-only ledger), `whatsapp_templates`, `scheduled_messages`, `automation_runs` (unique dedupe key), contact consent columns, message `purpose` / `template`; worker functions that re-check opt-out and the 24-hour window under row locks; audited user RPCs.
- Worker: the webhook now enqueues `automation.inbound` (one job per message), which runs, under a per-conversation lock: **STOP/START (always on, even with automation off)** → nothing more for an opted-out customer → an active lead question → welcome (first message ever) → keyword rule (AI control only) → out-of-hours reply (once per closed period) → `ai_active_when` gate → records the decision and only then enqueues `ai.reply`. `automation.followup` (send-time re-check in `app.claim_follow_up`), `templates.sync`, Meta `marketing_preference` and `template_status` webhook events, sweeper for lost jobs.
- Send worker: an opted-out contact can only receive the single opt-out confirmation; templates go through `sendTemplate`.
- Web: **Automation** page (settings and hours editor, keyword rules, lead questions, templates with sync, recent activity; supervisors+ edit, others read), **Leads** page (status changes), inbox: consent badge, record opt-out, record/withdraw follow-up consent, schedule and cancel follow-ups, purpose labels on automated messages, new thread events. Audit categories Automation, Follow-ups, Contacts, Leads.

**Safeguards (what "no unsolicited messages" means here)**
- Opt-out is checked in the database function that creates each automated message, in `app.claim_follow_up` at send time, and again in the send worker — three independent checks. Opting out cancels scheduled follow-ups and abandons lead questions.
- Free text only inside the 24-hour customer service window; outside it only an **approved** template, and only with **recorded follow-up consent**; MARKETING templates are blocked for customers who stopped marketing messages (Meta `user_preferences`). Status, consent and window are re-checked when the follow-up is due.
- At most 5 scheduled follow-ups per conversation; a customer reply cancels follow-ups marked "cancel if they reply".
- Idempotency: one `automation.inbound` decision per message (`automation_runs` unique key), one welcome per contact, one out-of-hours reply per closed period, follow-ups keyed by a client request key (double clicks and retries schedule once), one send per follow-up.

**Result (2026-12-05, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (9 workspaces) | ✅ clean |
| Unit tests (core 53 incl. hours and automation; meta 41 incl. templates and new webhook fields) | ✅ all passed |
| pgTAP | ✅ 350 assertions passed (79 new: RLS and isolation for every new table, RPC permissions and validation, opt-out blocks every automated path, follow-up idempotency and limits, consent ledger append-only, template checks, send-time re-checks, sweeper) |
| Integration | ✅ 81 passed (web 22 + worker 59; 1 skipped without ClamAV) — 12 new: opt-out blocks every path, welcome once, keyword rule, out-of-hours once per closed period, AI gate, idempotent jobs, lead questions, template sync, idempotent follow-ups sent once, template + consent + marketing stop by webhook, send-time re-checks, sweeper |
| Playwright e2e (from a freshly reset database) | ✅ 19 passed (2 new: owner sets up automation, welcome and keyword replies, schedule and cancel a follow-up, STOP honoured in the inbox, audit; agents read only) |
| Builds | ✅ |

**Deliberate Phase 7 scope decisions**
- One opening range per day in the editor (the data model allows up to 4).
- Templates: body parameters by position only; templates with NAMED parameters, media headers or button variables are listed as "not supported here".
- No bulk campaigns or broadcasts: follow-ups are per conversation, scheduled by a person.
- Lead questions start from a keyword rule ("Start lead questions"); the AI does not start them.
- Meta's Marketing Messages API changes (announced for 2027-10-13) are not handled yet; re-check before then.

## Phase 8 — Plans & admin
Plans and limits enforced server-side; subscription lifecycle; `PaymentProvider` + manual provider; usage reports (AI, WhatsApp and storage separate); Meta billing explanation per tenant; platform admin area (MFA, tenants, suspend/reactivate, health, queues, webhook inspector, support grants).
**AC:** limit enforcement tests; no payment marked paid without a verified provider event; all admin actions audited.

**Status: done locally (2026-12-05).** Payments are **manual only** (bank transfer recorded by staff) until a gateway is chosen (B9). The seeded prices are placeholders (B13).

**Delivered**
- Migration `20261209100000_phase8_plans_admin.sql`:
  - `plans` with limits (seats, AI replies and tokens per month, knowledge sources, storage), one default plan;
  - `subscriptions` (one per workspace; new workspaces start the default 14-day trial);
  - `billing_invoices` (`HX-YYYY-NNNNNN`);
  - `payment_events` (append-only; unique per provider event);
  - `app.subscription_state` / `app.service_state`, `app.tenant_limits`, `app.tenant_usage`;
  - limit triggers (seats on invitations and memberships, knowledge sources, storage);
  - owner/admin billing RPCs;
  - platform admin RPCs (all audited, mutations need `platform_admin` and a two-step verified session).
- `packages/billing`: `PaymentProvider` interface (with an optional webhook verifier for a future gateway), `ManualProvider`, money formatting and parsing in minor units, state labels.
- Worker: AI replies use the lower of plan and assistant limits. A **paused** service (trial ended, overdue, canceled, expired) stops AI, automation and follow-ups; agents can still reply and STOP is still confirmed. A **suspended** workspace sends nothing.
- Web:
  - Two-step verification (TOTP) at `/account/security` and the `/mfa` challenge. Anyone with an authenticator must pass it at each sign-in.
  - Workspace **Usage & billing** page (owner and admin; invoices and receipts owner only; cancel / undo cancel), with service and trial banners.
  - Platform area `/admin`: overview and system health with queue counts; workspaces; workspace detail with subscription, invoices, payments, support grants, webhook metadata and suspension; plans; usage and cost; webhook inspector (payload only with a support grant, secret-like keys redacted); admin audit log.

**Safeguards**
- An invoice becomes paid only through `app.apply_payment_event`. It accepts only `gateway_signature` (a future verified gateway webhook) or `staff_attestation` (staff ticked "I have checked that this money has arrived" and gave a reference). Staff payments are labelled as such on the receipt, never as a gateway confirmation. Duplicate events apply once; wrong amounts or currencies are recorded but not applied.
- The platform area returns 404 to non-staff and requires two-step verification (aal2), also in every RPC. Support staff are read-only.
- Customer content (webhook payloads) needs a time-boxed support grant (1–72 h, reason required). Grants and every payload view are audited.

**Result (2026-12-05, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (10 workspaces) | ✅ clean |
| Unit tests | ✅ 284 passed (billing 7 new; web route cases) |
| pgTAP | ✅ 445 assertions passed (95 new: trial start, seat/source/storage limits, subscription and service states, RLS on every new table, billing RPC roles, admin RPCs refused without MFA or to support staff, suspension audit, plans, invoices and payment verification, duplicates and mismatches, support grants and payload access, usage report, worker access) |
| Integration | ✅ 86 passed (web 22 + worker 64; 1 skipped without ClamAV). 5 new: trial in service; lapsed subscription pauses AI and automation while agent replies and STOP still work; follow-ups skipped; suspended sends nothing; plan reply limit |
| Playwright e2e (from a freshly reset database) | ✅ 22 passed. 3 new: platform area is 404 for workspace users; turn on two-step verification and pass it at the next sign-in; admin passes the challenge, issues an invoice, records a confirmed payment, the owner sees the staff-recorded receipt, suspend (owner sees the banner) and reactivate, audit log |
| Builds | ✅ |

**Deliberate Phase 8 scope decisions**
- No online payments and no payment webhook route until a gateway is chosen (B9). Customers change plans by asking Helixa; staff move them.
- WhatsApp usage is reported, not limited: Meta bills each business directly (`tenant_direct`), as explained on the billing page.
- Platform admins are added with SQL (`insert into public.platform_admins …`), not from the UI, so the first admin cannot be created by a web request.
- Usage months follow each workspace's time zone. The admin workspace list uses the calendar month in UTC.

## Phase 9 — Production hardening
Security review; load tests (webhook burst, 20 msg/s per number, AI queue); backup/restore drill; dashboards and alerts; VPS deployment; rollback runbook; tenant data export and deletion.
**AC:** drill documented; runbooks complete; load test results recorded.

**Status: done locally (2026-12-05).** All acceptance criteria are met on the local stack: the drill is documented, the runbooks are complete, and the load test results are recorded. The hosted versions wait for infrastructure (B15) and an OpenAI key (B8); see B16.

**Delivered**
- **Security review** (`docs/security.md` §8i). Fixed:
  - raw webhook payloads kept forever (now 30 days, and removed by purge and erasure);
  - storage policies missing from backups;
  - no way to retire an old KEK (`reencrypt` command);
  - a misleading error code.
  `npm audit`: 0 vulnerabilities.
- **Rate limits** on sign-in, sign-up, password reset, two-step codes, invitations, knowledge changes, the assistant test console and bad webhook signatures (Redis, fails open).
- **Data lifecycle:**
  - workspace export (gzip JSON, owner only, 7 days, 3 per day);
  - workspace deletion (typed confirmation, immediate suspension, 14-day grace, cancel by owner or platform admin, purge that keeps invoices);
  - customer erasure (owner/admin);
  - per-workspace message retention;
  - fixed retention for logs and other data.
- **Observability:** `system_alerts` evaluated every 5 minutes (11 alert types), shown on `/admin`, with optional Slack-compatible notifications. `/api/health` checks Supabase Auth and Redis.
- **Deployment:** web and worker Dockerfiles (non-root, health checks); `deploy/docker-compose.prod.yml` (Caddy TLS, Redis with AOF and password, ClamAV); CI job that builds both images and starts the web container. `AI_CONCURRENCY` and `WORKER_HEALTH_HOST` settings.
- **Runbooks** (`docs/runbooks/`): deploy, rollback, incident response, secret rotation, backup/restore with drill record, load test results, data requests.

**Load test (production images, one worker, local)** — `docs/runbooks/load-test.md`
| Run | Result |
|---|---|
| 20 msg/s × 60 s (1200 messages) | all HTTP 200 (p99 28 ms); stored p95 239 ms; AI decision p95 4.7 s (including the deliberate 2.5 s wait); 0 lost, 0 duplicated |
| 50 msg/s × 30 s (1500 messages) | all HTTP 200 (p99 28 ms); backlog up to 26 s; 0 lost, 0 duplicated → scale workers above about 20 msg/s |
| Real model (estimate, not measured) | about `AI_CONCURRENCY` ÷ model latency replies/s per worker (4 ÷ 3 s ≈ 1.3/s), hence the new setting (B16) |

**Backup/restore drill (local, 2026-12-05)** — `docs/runbooks/restore-drill.md`. Backup 13 s, fresh stack 21 s, restore 2 s. Row counts, 66 RLS policies, 68 `app` functions, the worker role and tenant isolation were identical after restore. The storage policies were missing on the first run; this is fixed and verified.

**Result (2026-12-05, local Windows + Docker Desktop)**
| Check | Result |
|---|---|
| Prettier, ESLint, TypeScript (10 workspaces) | ✅ clean |
| Unit tests | ✅ 290 passed (6 new: rate limiter, including fail-open and loopback handling; RBAC assertions for export and erasure added to the existing matrix test) |
| pgTAP | ✅ 525 assertions passed (80 new: purge bypass, retention including webhook payloads, exports (roles, worker functions, pagination, storage RLS), erasure, deletion and purge, staff visibility, alerts, worker-only grants) |
| Integration | ✅ 99 passed (web 22 + worker 77; 1 skipped without ClamAV). New: Redis rate limiter (4), lifecycle (9: export without secrets, expiry, erasure, retention, deletion and cancel, purge keeping invoices, alerts, key rotation) |
| Playwright e2e (from a freshly reset database) | ✅ 24 passed. 2 new: the owner exports (worker builds it, gzip JSON downloaded, no secrets), deletes with the typed address, sees the banner, and a platform admin sees and cancels it; an admin erases a customer from the inbox |
| Builds (turbo) and production images | ✅ (web 394 MB, worker 395 MB); both containers healthy against the local stack |

**Bugs found and fixed by the Phase 9 end-to-end tests**
- After an export download, the page's other actions stayed stuck ("Preparing…", "Scheduling…"). The action redirected to a file download, so it never finished, and Next runs a page's actions one at a time. The action now returns the signed link and the browser starts the download.
- A Phase 8 bug: two-step verification sent staff to `/admin` instead of the admin page they opened, because the layout's check won the race. The proxy now passes the requested path.
- In local development every client counted as the loopback address for per-IP limits. Loopback now counts as "unknown", as with no proxy.

**Deliberate Phase 9 scope decisions**
- Rate limits fail open when Redis is down, skip per-IP checks without a proxy, and count failures only for sign-in and two-step codes. The lockout is covered by tests against Redis, not in the browser: Supabase's local sign-in limit of 30 per 5 minutes would make an e2e test flaky.
- No user account deletion yet. Workspaces and customers can be deleted, but a person's own login cannot be deleted by them (follow-up).
- Images are built in CI but not pushed until a registry is chosen (B15).
- Dashboards are the `/admin` pages; there is no external metrics stack. Logs are JSON on stdout, and log shipping is open.
- The export is one JSON file, not CSV. It holds no knowledge files (the source list only) and no tokens.

## Risks
1. Meta verification and review lead time (weeks): start B3–B5 now.
2. Sri Lanka coexistence eligibility unconfirmed (B6).
3. Meta account-model changes in 2027–2028 (mitigated by isolating `packages/meta`).
4. Sinhala/Singlish answer quality depends on the model (evaluation set and per-tenant model choice).
5. Onboarding cap of 10 per week until verification.
