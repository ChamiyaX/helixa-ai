# Helixa AI — Security & Privacy

_Last updated: 2026-12-05 (Phase 9). This document describes design intent and implemented controls; it is **not** a claim of legal or regulatory compliance. No compliance review has been performed._

## 1. Assets
Tenant conversation data and customer personal data · Meta business tokens · tenant knowledge files · AI provider keys · platform admin access · audit logs.

## 2. Trust boundaries
Browser ↔ web app · Meta ↔ webhook endpoint · web/worker ↔ Postgres/Redis/Storage · worker ↔ OpenAI · worker ↔ arbitrary websites (crawler) · uploaded files ↔ parsers · customer messages ↔ LLM.

## 3. Threat model (STRIDE)
| # | Threat | Mitigation | Verified by |
|---|---|---|---|
| T1 | Cross-tenant access (IDOR, forged tenant id/slug) | Composite FKs; RLS on every tenant table; server-side `requireTenantRole`; worker RLS role with `SET LOCAL app.tenant_id` | pgTAP isolation suite; API tests with two tenants |
| T2 | Webhook forgery | HMAC-SHA256 over the raw body with the app secret (`X-Hub-Signature-256`), timing-safe compare; reject on mismatch | Unit tests: valid, invalid, missing, altered body |
| T3 | Webhook replay / duplicates | Dedupe key per event; idempotent upserts; monotonic status | Duplicate and out-of-order tests |
| T4 | Embedded Signup tampering / CSRF | Server-issued single-use `state` bound to user and tenant (10-minute expiry); IDs from the browser verified against Graph API with the exchanged token | Integration tests with mock Meta |
| T5 | Token theft | Envelope encryption (AES-256-GCM per-record DEK, KEK from env/KMS, `key_version`, rotation script); no `authenticated` access; tokens never sent to the client; log redaction | Unit tests; log-scan test |
| T6 | Prompt injection (messages, files, websites) | Fixed platform system prompt that tenant instructions cannot override; retrieved text passed as quoted, delimited data; no side-effect tools except structured `escalate`/`capture_lead`; output checks | Injection corpus tests |
| T7 | Hallucinated business facts | Answer only from retrieved context; grounding threshold; clarify or escalate; citations stored | Evaluation set |
| T8 | SSRF via crawler | http/https only; DNS resolve and block private, loopback, link-local, CGNAT and cloud-metadata ranges (IPv4 + IPv6); re-validate every redirect; port allowlist (80/443); size, time and page caps; robots.txt honoured | SSRF test suite including DNS rebinding |
| T9 | Malicious uploads | Extension + magic-byte allowlist; size and quota caps; ClamAV scan before parse; parsing in worker with timeouts and memory limits | Upload tests (EICAR test file) |
| T10 | XSS | React escaping; no raw HTML for message/knowledge content; strict CSP with nonces; sanitised previews | Lint rule + tests |
| T11 | CSRF | SameSite=Lax cookies; Next.js server action origin checks; CSRF token for non-action POSTs | Tests |
| T12 | SQL injection | Parameterised queries / Supabase client only; Zod validation at every boundary | Code review |
| T13 | Brute force / abuse | Redis rate limits (auth, MFA, invites, invitation accept, knowledge, assistant test, bad webhook signatures); Supabase Auth limits; optional CAPTCHA on signup (not enabled) | Unit + Redis integration tests (Phase 9, §8h) |
| T14 | Privileged admin misuse | Platform area requires MFA (AAL2); content access only through time-boxed `support_access_grants`; every admin action audited | Tests |
| T15 | AI and human double replies | Conversation row lock + `version` check + `control_mode`; echo-triggered handover | Race test |
| T16 | Unsolicited messaging | Opt-in/opt-out state; STOP keyword handling; templates outside the 24-hour window; follow-ups require consent | Tests |
| T17 | Data loss | Managed backups with PITR plus daily logical dumps; restore drill | Drill 2026-12-05 (`docs/runbooks/restore-drill.md`) |
| T18 | Dependency compromise | Lockfile, `npm audit` in CI, Dependabot, minimal dependencies | CI |

## 4. Secrets management
- Secrets live only in environment variables or a secret manager. `.env*` is gitignored and `.env.example` holds names only.
- Separate secrets per environment (dev/staging/prod): Meta app secret, verify token, KEK, Supabase keys.
- The service-role key is used only in server-side modules that list their purpose; it is never imported into client bundles (build-time check).
- KEK rotation: add a new version, re-wrap DEKs with a script, retire the old version.

## 5. Logging & redaction
pino with redaction paths for `authorization`, `access_token`, `*.token`, `appsecret_proof`, phone numbers (masked to the last 3 digits), message bodies and email addresses. Correlation IDs connect web requests and worker jobs. Logs never include raw webhook bodies; the raw body is stored only in `webhook_events`, which only the service role can read.

## 6. Authentication & sessions
Supabase Auth with HTTP-only cookies via `@supabase/ssr`. Email verification is required before creating a workspace. Password reset tokens are single-use. MFA (TOTP) is required for platform admins and available to tenant owners.

## 7. Privacy assumptions (to be reviewed)
- Tenants are data controllers for their customers' data; Helixa AI acts as processor. **Needs legal review**, including Sri Lanka's Personal Data Protection Act No. 9 of 2022.
- Customer message content is sent to the AI provider for generation. Tenants must be told this, and the provider's data-retention settings must be documented.
- Opt-in and opt-out records are kept per contact.
- Data export and deletion workflows are designed in [database-schema.md](database-schema.md) §5.

## 8. Controls implemented in Phase 1
- RLS + explicit grants on every table. Writes go only through audited RPCs. 67 pgTAP assertions (`supabase/tests/database`) and 7 API-level tests cover isolation, RBAC, invitations, platform-admin MFA gating and worker tenant binding.
- Tenant resolution from the URL slug happens server-side through RLS. Non-members get a 404, so workspace existence is not leaked.
- Per-request nonce Content-Security-Policy (`src/proxy.ts`, `src/lib/csp.ts`), plus `X-Frame-Options: DENY`, `nosniff`, a Referrer-Policy, a Permissions-Policy, COOP, and HSTS in production.
- Open-redirect protection on every `next` parameter (`safeRedirectPath`, with unit tests).
- Auth: email confirmation required, an 8-character mixed-case-and-digit password policy (lowered from 10 on 2026-12-11 at the operator's request) enforced by Supabase Auth and Zod from one rule list (`PASSWORD_RULES`), which the sign-up and reset forms also show as a live checklist, `secure_password_change`, refresh-token rotation, and no account enumeration on sign-up or reset. Sign-out is POST-only with an Origin check.
- Invitation tokens: 256-bit random, stored as SHA-256 only, single-use, 7-day expiry, bound to the invited email. The invite page sends `no-referrer`.
- The service-role key is **not used anywhere** in the web app.

## 8a. Controls added in Phase 2
- Settings and ownership changes go only through audited `SECURITY DEFINER` RPCs with role checks in SQL (the UI checks are convenience only). 86 pgTAP assertions and 13 API tests cover them, including cross-tenant and wrong-role denials.
- Ownership transfer requires the owner role, an existing member as target, and typing the workspace address. It is a single transaction, so the workspace never has zero owners.
- Suspended or inactive workspaces reject settings and ownership changes in the database (`HX011`), not just in the UI.
- Audit filter inputs are schema-validated; invalid values are dropped, and only validated timestamps and UUIDs are placed in the cursor filter.
- Profile edits are limited by RLS and column grants to your own `display_name` and `locale`; the email column cannot be changed through the Data API.

## 8b. Controls added in Phase 3 (WhatsApp)
- **Webhooks:** raw-body HMAC-SHA256 (`X-Hub-Signature-256`) verified with a timing-safe compare before anything is parsed; a strict `sha256=<64 hex>` format; a 4 MB body cap; the GET handshake compares the verify token in constant time. Duplicates are absorbed by a unique (body hash, change index) key, so Meta's retries are harmless.
- **Embedded Signup:** a 256-bit single-use `state` (stored hashed, bound to user + tenant, 15-minute expiry, at most 5 open per tenant). The IDs the browser reports are re-checked by the worker with the exchanged token before the connection can become `connected`. The code is exchanged only in the worker and its job is removed from Redis on completion or failure.
- **Tokens:** AES-256-GCM envelope encryption with AAD bound to tenant and connection; the KEK lives only in the worker env. Users cannot read `encrypted_credentials` or `meta_signup_sessions` (no grants, tested). Credentials are revoked on disconnect or permission loss and purged by the sweeper.
- **Logs:** every worker log passes through `redact()` plus pino redaction paths; Graph errors are sanitised (`safeError`) before they are stored or shown. Tests assert that tokens, codes and secrets never appear in logs. Message bodies and webhook payloads are not logged.
- **Users see metadata only:** owners/admins see webhook event type, time and result; raw payloads are not granted to `authenticated`.
- **Sends:** `send_text_message` re-checks role, tenant, workspace status, connection, opt-out and the 24-hour window in SQL; replying switches the conversation to human control.
- **Routing:** only connections that completed `subscribed_apps` receive traffic, so an abandoned or failed signup for the same number in another tenant can never capture messages (pgTAP-tested).
- **Mock safety:** `META_USE_MOCK=true` is rejected by env validation in staging and production; mock connections are flagged and labelled in the UI, and are ignored by a non-mock worker.
- **CSP/COOP:** the Facebook SDK origins and `same-origin-allow-popups` apply only on the WhatsApp page; everything else keeps `frame-src 'none'` and `same-origin`.

## 8c. Controls added in Phase 4 (inbox)
- Every inbox action goes through an audited `SECURITY DEFINER` RPC that locks the conversation, re-checks the caller's role in that conversation's workspace and refuses inactive workspaces (`HX011`). Users still have SELECT only on inbox tables; notes and the trail cannot be written directly (tested).
- Agents can only claim unassigned conversations or release their own; only supervisors and up can resume the AI, and the UI requires a confirmation tick-box.
- Internal note text never enters the audit log; only the note id is recorded.
- Search runs as the caller (`SECURITY INVOKER`) so RLS applies; LIKE wildcards in the query are escaped and queries are length-limited.
- Realtime subscriptions are authorised by RLS; the browser only receives a change signal and the data is re-read on the server.
- AI replies cannot be sent after a human takes over (version guard plus row locks), covered by deterministic lock tests and a concurrent loop.

## 8d. Controls added in Phase 5 (knowledge base)
- **Uploads:** extension allowlist **and** content sniffing (magic bytes, UTF-8) in the server action and again in the worker on the stored bytes; 20 MB cap; SHA-256 recorded and re-checked before parsing. Files go to the private `knowledge` bucket under `tenant/<id>/uploads/<uuid>.<ext>`; the storage policy lets knowledge managers of an active workspace **insert** into their own folder only. Users can never list, read, overwrite or delete bucket objects (tested). Original file names are kept only as sanitised display text.
- **Service role in the worker only**, through a module that accepts nothing but `knowledge` bucket paths of the exact upload shape belonging to the job's tenant. The web app does not hold it.
- **Malware scanning:** ClamAV (clamd INSTREAM) before parsing. A scanner error, timeout or size refusal is never treated as clean: the job retries, then fails with `SCANNER_UNAVAILABLE`. A flagged file is never parsed or indexed and cannot be re-indexed. `CLAMAV_HOST` is **required** in staging/production; locally files without a scanner are labelled "Not scanned (development)".
- **Parsing in the worker only**, with page, row, character and time limits; nothing is executed. Scanned/encrypted PDFs fail with a plain message.
- **SSRF-safe crawler:** http(s) only; ports 80/443; no credentials in URLs; IP literals and `localhost`/`.local`/`.internal`/single-label hosts refused; **every DNS answer is checked at connect time** (all addresses must be public — private, loopback, link-local/metadata, CGNAT, multicast, IPv4-mapped/NAT64 IPv6 forms are blocked), and the validated address is the one connected to (no rebinding window); redirects are followed manually and re-validated each hop; size, content-type, time and page caps; same site only; robots.txt and `noindex` honoured. The same check runs in the web form for quick feedback.
- **Retrieval is tenant-bound:** `app.match_knowledge_chunks` is `SECURITY INVOKER` for the RLS-bound worker role and also filters on `app.worker_tenant()`; an unbound worker gets nothing (tested). Users cannot read chunks at all.
- **Delete is immediate:** deleting a source removes its documents and chunks in the same transaction; the stored file is removed by the worker (and an upload whose registration failed is discarded the same way).
- **Embeddings provider errors** are mapped to fixed messages; provider text and file contents are never logged or stored. The MOCK provider is refused in staging/production.
- Knowledge changes are audited (create, edit, re-index, delete, indexed, failed) without file contents.

## 8e. Controls added in Phase 6 (AI engine)
- **Grounding guard before every send** (independent of the model): structured output only; knowledge answers must cite passages actually provided; every number, price, URL and email in a reply must appear in a cited passage (an answer may not echo the customer's own numbers — "you said 90 % off" cannot become a promise); small talk may contain no facts; prompt markers, empty or over-long replies are blocked. Any failure hands the conversation to a human and sends nothing from the model.
- **Prompt injection:** fixed platform rules come first and say that customer messages, files and websites are data, not instructions; tenant text sits in a lower section that cannot override them; passages are wrapped as quoted data and neutralised (our own markers cannot be forged). Instruction-like knowledge passages (poisoned pages) are dropped before the prompt; suspicious customer messages are flagged in usage records. The model has no tools or side effects: it can only propose a reply, which the guard checks. A 9-case injection corpus runs in CI against a model that obeys every attack.
- **Race safety:** an AI reply or handover commits only if the conversation is still AI-controlled at the version read before generation (`app.ai_begin_reply`, `app.ai_handover`, row lock); the send worker re-checks. A take-over during generation always wins (tested).
- **Idempotency:** one AI decision per customer message (unique index); retries cannot answer twice.
- **Safe fallbacks:** provider errors are retried, then the conversation is handed over; limits reached → handover; media → handover. Provider error text is never stored or shown; only fixed codes (`AI_QUOTA`, …).
- **Data sent to the AI provider:** the business profile, the last 12 text messages of the conversation and up to 6 retrieved passages. Requests use `store: false`. Usage records keep references (chunk ids, similarity) — never passage text or prompts.
- **Configuration:** only owners/admins change the assistant; enabling needs explicit confirmation; changes are audited by field name only (tenant instruction text is not copied into the audit log). Limits are not user-editable.
- **Test console:** knowledge managers only; 20 questions per user per 10 minutes; nothing is sent; the job is removed from Redis as soon as it finishes.
- The MOCK assistant is refused in staging/production (same switch as mock embeddings) and labelled wherever it appears.

## 8f. Controls added in Phase 7 (automation)
- **Opt-out wins everywhere:** STOP (whole message, English or Sinhala) opts the contact out immediately, even with automation off, and they get exactly one confirmation. `app.automation_message`, `app.claim_follow_up` and the send worker each refuse messages to an opted-out contact (the confirmation is the only exception, by purpose). Opting out cancels follow-ups and lead questions. Tested at the database, worker and browser level.
- **No unsolicited messages:** free text only inside the 24-hour window; templates only if approved and the customer's follow-up consent is recorded; MARKETING templates blocked after a Meta marketing stop. Everything is re-checked under a row lock when a follow-up is due.
- **Consent ledger:** `contact_consents` is append-only (updates and deletes blocked by trigger); every opt-out, opt-in and consent change records who/what and the source. Team-recorded consent needs a note (supervisor+). Helixa records consent; it does not verify it, and does not claim legal compliance.
- **Abuse limits:** 50 keyword rules, 5 scheduled follow-ups per conversation, 3 invalid lead answers before giving up, lead answers length-limited and validated.
- **Idempotency and dedupe:** unique keys on automation decisions, welcome, out-of-hours replies and follow-up request keys; BullMQ job ids; the sweeper re-queues lost jobs without duplicating.
- **Webhooks:** `user_preferences` changes apply only to existing contacts in the workspace that owns the number; template status updates only touch that workspace's templates.
- **Roles:** supervisors+ change automation and record consent; agents can schedule follow-ups and record opt-outs; all changes are audited.

## 8g. Controls added in Phase 8 (plans, billing, platform admin)
- **Two-step verification:** TOTP through Supabase Auth MFA. Anyone who has turned it on must pass the challenge (aal2) before any page or action. The platform area and every admin RPC require **aal2** (`app.is_platform_staff()`); staff without an authenticator are sent to set one up. Removing an authenticator needs an aal2 session.
- **Platform area isolation:** `/admin` returns 404 to non-staff. `platform_support` is read-only; changes need `platform_admin`. Platform admins are added only by SQL. Every admin action writes an `audit_logs` row with `actor_type = 'platform_admin'` (the admin audit log page).
- **Customer content:** admin pages show metadata and counts only. Webhook payloads (which contain customer messages) need a **support access grant** for that workspace: time-boxed (1–72 h), with a reason, audited when granted, revoked and on **every view**. Keys that look like secrets are redacted before display.
- **Payment verification:** an invoice is paid only via `app.apply_payment_event` (service role only), which accepts only `gateway_signature` (a verified gateway webhook; none exists yet, B9) or `staff_attestation` (staff confirmed the money arrived and gave a reference). The kind of confirmation is stored and shown; a staff-recorded payment is never presented as a gateway confirmation. Events are idempotent per provider event id; wrong amounts or currencies are recorded but not applied; `payment_events` is append-only.
- **Limits are enforced in the database:** seats (members + pending invitations, under a tenant row lock), knowledge sources (plan limit, hard cap 1000), storage, and AI replies and tokens in the worker (lower of plan and assistant limits). WhatsApp usage is reported, not limited (Meta bills the business directly).
- **Service states:** a paused subscription stops AI, automation and follow-ups but never blocks agent replies or STOP handling; a suspended workspace sends nothing at all (opt-outs are still recorded).
- **Billing data access:** invoices and payment events are readable by the workspace owner and platform staff only; plans by members of a workspace on the plan, public plans, and staff.

## 8h. Controls added in Phase 9 (hardening)
**Rate limits** (Redis, fixed window, keys are SHA-256 of the identifier, never the raw email or IP):
| Action | Limit | Counts |
|---|---|---|
| Sign-in, per email | 10 / 15 min | failures only; reset on success |
| Sign-in, per IP | 50 / 15 min | failures only |
| Sign-up, per IP | 10 / hour | every attempt |
| Password reset | 3 / hour per email, 10 / hour per IP | every attempt |
| Two-step code (enrol and challenge), per user | 10 / 15 min | failures only |
| Invitations, per workspace | 50 / hour | |
| Accepting invitations, per user | 20 / 15 min | |
| Knowledge changes (upload, website, FAQ), per workspace | 60 / hour | |
| Assistant test console, per workspace | 30 / 10 min | |
| Webhooks with a bad signature, per IP | 30 / 5 min, then 429 | valid signatures are never limited |
- The client IP is the right-most `X-Forwarded-For` entry (Caddy overwrites it from the real peer). With no proxy (local dev) there is no address, or only a loopback one, so the IP counts as "unknown" and per-IP limits are skipped rather than shared by everyone.
- **Fail open:** if Redis is down, requests are allowed and a warning is logged. Availability is chosen over the limit. The `redis.unreachable` alert fires, and Supabase Auth's own limits still apply.

**Data lifecycle:** workspace export (owner only, private bucket, 60-second signed download, no secrets), workspace deletion (typed confirmation, 14-day grace, purge), customer erasure (owner/admin), per-workspace message retention, and fixed retention for other data (`docs/runbooks/data-requests.md`).
- Append-only tables (`audit_logs`, `payment_events`, consents) can be changed only inside these purges. The `app.purge` flag is honoured only for the `postgres` owner in a security-definer function, so users and the worker role cannot set it to rewrite history.
- Invoices and payment events survive a purge, unlinked, with the billing name.

**Operations:** alerts (`system_alerts`, staff-only RLS), production images run as non-root, only Caddy is exposed, Redis has a password, and the worker health port stays private. KEK rotation has a re-encryption command that never logs values.

## 8i. Security review — 2026-12-05 (Phase 9)
Scope: the whole repository at this commit, by code reading and automated checks. It is **not** an external penetration test. Get one before launch with real customers.

| Check | Result |
|---|---|
| `npm audit` (all dependencies, and production only) | 0 vulnerabilities |
| Every `"use server"` action authorizes first (`authorizeTenantAction`, `authorizePlatformAction`, or a session check) | ✅ all 15 action files; inbox actions through one shared guard |
| Route handlers (`/api/webhooks/meta`, `/api/health`, `/auth/confirm`, `/auth/sign-out`) | ✅ webhook verifies the HMAC on the raw body before anything else; health returns no configuration |
| `dangerouslySetInnerHTML`, `sql.unsafe`, string-built SQL | none |
| `SECURITY DEFINER` functions without a pinned `search_path = ''` | 0 |
| `public` functions or tables usable by `anon` | 0 (18 `app` helpers are executable by anon but the `app` schema is not exposed by the Data API; most are trigger functions) |
| Tables in `public` without RLS | 0 (pgTAP and restore drill) |
| Service role key in the web app | not used; worker only, for Storage |
| Client bundle env | only `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` |

**Findings fixed in Phase 9**
1. **Raw webhook payloads were kept forever** (customer names, numbers, message text). A workspace purge only unlinked them. Now: deleted after 30 days, deleted in the purge, and deleted by customer erasure when they name the customer (pgTAP).
2. **Backups lacked storage policies.** `supabase db dump` leaves out policies on Supabase-managed storage tables, so a restore would have left the `exports` and `knowledge` buckets without their access rules. The drill found it; `scripts/drill/storage-policies.sql` is now part of the backup.
3. **No way to retire an old KEK.** Added `node dist/reencrypt.js` (integration-tested).
4. The admin's cancel-deletion error reused a billing message (HX032); it now has its own (HX037).

**Accepted for now (tracked)**
- Rate limits fail open when Redis is down (see above).
- No CAPTCHA on sign-up; Supabase Auth and the per-IP limit apply. Revisit if abuse appears.
- No external penetration test yet; none should be claimed.
- Platform admins are added by SQL. Their two-step enforcement depends on MFA being enabled in the hosted project (B14).

## 8j. Optional WhatsApp Web (Baileys) provider — 2026-12-06
An optional, **unofficial and experimental** second provider, off by default
(`docs/runbooks/baileys-pilot.md`). Baileys is not a Meta API and is not
approved by Meta; WhatsApp may restrict or ban numbers that use it. Helixa does
not claim otherwise, and does not try to avoid detection (no proxies or IP
rotation, no fingerprint changes, no randomised delays, no warm-up, no bulk
sending, no reconnect loops after WhatsApp ends a link).

**Isolation from the Official Cloud API**
- Separate process (`dist/baileys/main.js`, compose profile `baileys`, 512 MB / 0.5 CPU, read-only root, no published port; health on 127.0.0.1) and its own queue (`baileys`), which the main worker never consumes.
- Baileys rows carry no Meta IDs and are never subscribed (`whatsapp_connections_baileys_isolated`), so `app.route_whatsapp` cannot route Cloud webhooks to them; the Cloud sweeper ignores them. Starting a link is refused while a Cloud connection is live (HX040); nothing is switched automatically.

**Consent and access**
- Owner/admin only (RPCs and `whatsapp.manage`). Two unticked statements (ownership; unofficial with ban risk) stored append-only in `whatsapp_connection_consents` with the disclosure version; every new link needs a new consent.
- Operator switch in the database (`app.baileys_settings`, not reachable through the API) plus the env flags; a global pilot cap.

**Secrets**
- The session ("creds") is an `encrypted_credentials` row (kind `baileys_session`) and every signal key is a `baileys_auth_keys` row, each AES-256-GCM encrypted with the KEK and bound to tenant, connection and key id. Users have no access; the worker is tenant-bound by RLS.
- On disconnect — by the owner, by WhatsApp logging the device out, or by a Cloud signup replacing the row — a trigger deletes the keys and nulls the session ciphertext in the same transaction. Writes take a share lock on the live row, so a closing socket cannot write secrets back.
- Key rotation covers these secrets (`node dist/reencrypt.js`).

**QR codes:** only in Redis, as a module matrix with a 60-second TTL, deleted when the link opens, fails or is cancelled; returned only to owners/admins through a server action and drawn as SVG in memory. Never in Postgres, URLs, browser storage or logs. *Accepted risk:* Redis AOF may hold an expired code on disk until the next rewrite; codes are single-use and worthless after linking.

**Messaging limits:** replies only (24 h after the customer's last message), text only plus the assistant's product photos (a picture of the workspace's own catalog, its path checked in the database and again in the service; never a URL from the model), no templates/follow-ups (trigger, HX042), opt-outs respected, automation off by default, per-link caps (fail closed with `RATE_LIMITED`), a failure burst pauses automation, bounded reconnects. Logs hold metadata only (integration test checks no `hx1.`, phone numbers or message text).

**Dependencies:** `baileys@7.1.0` and `qrcode@1.5.4` pinned exactly (MIT); `npm audit` 0 vulnerabilities at install. Baileys' own logger is silenced (its debug output can contain message data).

**Not done:** a legal review of using an unofficial client, and an external security test of this provider. Neither should be claimed.

## 8k. Security review — 2026-12-09

Checked: `npm audit` (0 known vulnerabilities, production and development); tracked files and the whole git history for keys and tokens (none; the only matches are a 1×1 test PNG); every `public` table has RLS, `anon` has no table grants and no `app` schema access, views are `security_invoker`, every SECURITY DEFINER function sets `search_path`, and each one callable by signed-in users checks the caller (membership, role, platform admin at aal2, or a commerce/conversation guard); `authenticated` has no direct INSERT/UPDATE/DELETE on any table; always-true policies exist only for the trusted worker role; the public store functions keep their own database throttles; Meta webhooks check the signature; redirects accept same-origin paths only; the web app holds no service-role key; CSP, `X-Frame-Options: DENY` and HSTS are set.

Added: container hardening in `deploy/docker-compose.prod.yml`. Every service runs with `no-new-privileges` and `cap_drop: [ALL]`; Caddy adds back `NET_BIND_SERVICE` (ports 80/443), Redis `CHOWN, SETUID, SETGID, DAC_OVERRIDE` (its entrypoint walks `/data`, whose AOF folder is the `redis` user's with mode 700, fixes ownership and switches to the `redis` user; without `DAC_OVERRIDE` it fails on a restart with existing data), ClamAV `CHOWN, SETUID, SETGID, DAC_OVERRIDE, FOWNER` (it prepares its folders as root, then runs `clamd` and `freshclam` as `clamav`). Redis (also restarted over existing data), Caddy and ClamAV were started locally with exactly these settings and reached a working, healthy state; web, worker and Baileys run as `node` on ports above 1024 and need no capabilities.

Not checked from the repository (operator): Supabase Auth settings in the dashboard, VPS SSH and firewall, permissions of `deploy/*.env`, and backups.

## 9. Incident response
See `docs/runbooks/incident-response.md` (alert playbook, security containment, notification, post-mortem), with `rollback.md` and `secret-rotation.md`.

## 8k. "Continue with Google" — 2026-12-06
- Off by default (`AUTH_GOOGLE_ENABLED`); when off, the routes return 404.
- PKCE code flow through Supabase Auth. Helixa never sees Google tokens or the client secret.
- Exact redirect URL (`/auth/callback`). The return path is kept in a short-lived, HTTP-only, `SameSite=Lax` cookie scoped to `/auth` and validated with `safeRedirectPath` (no open redirects).
- Starting a sign-in is a GET link: no form posts off-site, so the CSP `form-action 'self'` is unchanged. The link is a plain anchor so it is never prefetched. Starts are rate-limited per IP (`oauth:ip`, 30 per 15 minutes).
- Scopes: `openid`, `email` and `profile` only. Two-step verification, roles and RLS apply exactly as for password sign-ins.

## 8l. Defaults switched on — 2026-12-06
- Product decision: automation, the assistant and WhatsApp Web automated replies start on; existing workspaces were switched on once (audited as `automation.defaults_on`). Owners can turn each off.
- Safeguards that do not depend on these switches are unchanged: STOP/START, the 24-hour reply window, follow-ups only with an approved template and recorded consent, AI grounding and handover, monthly limits, WhatsApp Web send caps and the auto-pause on a burst of failures.
- The WhatsApp Web notice (2026-12-2) is shorter but still states that the link is unofficial, not approved by Meta, and that WhatsApp can limit or block the number. Notice 2026-12-3 drops the "unofficial" label and the secondary-number advice but still states that the link does not use Meta's WhatsApp Business API and that WhatsApp may limit the number; the owner agrees to that in the one statement, and every later version must keep it.

## 8m. Personal WhatsApp notifications — 2026-12-08
- **Who:** only owners and admins can set, verify, change or remove the personal number, change preferences, send a test or retry; every RPC checks the role itself and is audited (`notifications.*`, with the last three digits only).
- **Verification:** a number is never trusted because it was typed. A 6-digit code is created in the database, only its SHA-256 hash is stored, and the code leaves only inside the WhatsApp message to that number (15 minutes, 5 tries, 5 codes an hour). Members cannot read the hash or notification payloads (column grants).
- **Isolation:** RLS on both tables; the worker is bound to one tenant per transaction; the sender uses only that workspace's own link and only the number stored for that workspace. Covered by `13_owner_notifications.test.sql` and `apps/worker/tests/notifications.test.ts`.
- **Only the owner's number:** notifications go to the verified number, never to the business number itself, never to customers or lists. The business owner must tick a consent statement first; it is recorded with time and user, and cleared when the number is removed.
- **Content:** customer name, number, last message and the AI's summary are each optional. Customer and business text is made inert (WhatsApp formatting and line breaks cannot be injected) and truncated. No passwords, tokens or card data are ever included.
- **Privacy:** the number is stored like customer numbers (plain, RLS-protected), shown masked (`+94 •••• •567`) in the dashboard, and never written to logs or the audit log. Logs carry IDs and error codes only.
- **WhatsApp limits:** messages count against the link's existing per-minute and per-day caps, plus 30 notifications per workspace per hour. Nothing is delayed or disguised to look human, and nothing is retried after WhatsApp ends a link. This feature uses the same unofficial WhatsApp Web link as §8j and carries the same risk: WhatsApp may limit or ban a number. It adds no protection against that.
- **Failure:** a notification problem never blocks customer messages, AI replies or the handover (database trigger in an exception block; best-effort enqueue; separate service).

## Order management (part 1)
- Tenant isolation: every commerce table has RLS and composite `(tenant_id, id)` foreign keys; every RPC takes the tenant and checks the caller's role in it; lookups inside functions are always `where tenant_id = p_tenant`. Covered by pgTAP and Data API tests with a second workspace.
- No client-supplied money: prices, delivery fees, totals and payment state are computed or recorded server-side only.
- `cost_price` is visible to workspace members only. The public store is not built; when it is, it must read through a function that never returns `cost_price`, internal notes or customer data.
- `product-images` is a public bucket by design. Do not put anything private in it. Uploads are limited to owners/admins of the workspace in the path, 5 MB, JPEG/PNG/WebP.
- Online payments are disabled at the database level until a provider is integrated; no card data is handled anywhere.
- Owner notifications for orders include the customer's name, number and address only when the owner enabled "customer details".


## Order management (part 2: orders on WhatsApp)

- The model cannot set a price, fee, total, stock level or status. It returns IDs and quantities; the database computes the rest, and the customer-facing text of every order step is produced by the system from the database result.
- An order needs a stored quote and a later message from the customer. A retried job reuses the same idempotency key.
- A customer reaches only the orders linked to their own WhatsApp contact; the phone number comes from the contact, not from chat text.
- The `app.assistant_*` functions are executable only by the worker role and resolve the tenant from the conversation, never from an argument the model controls.
- Catalog and delivery text goes through the same injection filter as knowledge-base passages.
- Not verified: behaviour with the real model. The guarantees above do not depend on it, but reply quality does.

## Order management (part 3: product pictures, store details)

- Product pictures live in a public bucket by design; only pictures meant for customers belong there. Writes and deletes are limited by storage policies to owners and admins of the workspace named in the path, for a product that exists.
- The uploaded file's type is taken from its content. Size is limited to 5 MB in the action and in the bucket.
- The Content-Security-Policy `img-src` now includes the Supabase origin so those pictures can be shown. Scripts, frames and connections are unchanged.
- Store details can be changed only by an owner or admin; each change is audited.

## Order management (part 4: customers, sales report)

- `customer_list`, `sales_report` and `save_customer` check that the caller is a member of the workspace in the argument and filter every query by it. Another workspace's member gets an error, not an empty result.
- Customer names, phone numbers, emails, addresses and notes are personal data. Every member of the workspace can read them (as they already could through orders); only owner, admin, supervisor and agent can edit, and edits are audited. They are not yet part of the workspace data export, and there is no delete in the dashboard.
- The customer search text is matched literally (wildcards escaped) and limited in length.

## Order management (part 5: sales invoices)

- The PDF route returns 404 unless the caller is signed in, a member of the workspace in the URL, and the invoice exists; rows are read with the caller's session, so row-level security applies. Responses are `private, no-store`.
- Invoices cannot be inserted, changed or deleted through the API; only `issue_order_invoice` creates one, and it is audited.
- The document states that it is not a tax invoice. No compliance claim is made anywhere.

## Order management (part 6: order updates to the customer)

- No new way to message a customer: the update is an ordinary pending message, created by a worker-only function that applies the existing rules (24-hour window, opt-out, connected, service active, automation switch on Baileys). A failed rule means the message is skipped permanently, never deferred or sent as a template.
- The text is fixed and carries only the order number; the order number is stripped of formatting and line breaks.
- Only an owner or admin can switch the feature on, and the change is audited. Staff cannot queue or send an update directly.
- Baileys is unofficial and can get a number restricted. Nothing here hides automated sending or works around WhatsApp's limits.

## Order management (part 7: public store)

- First surface that unauthenticated visitors can write to. Access is four `SECURITY DEFINER` functions granted to `anon` (`store_catalog`, `store_quote`, `store_checkout`, `store_track`), each with `search_path = ''`; no table grant or RLS policy was opened to `anon`. They resolve the workspace from the store address only, so a caller cannot name a tenant id.
- Open only while `stores.published` and the workspace's service is active. Publishing is owner/admin (`save_store_settings`), audited.
- Prices, fees and stock come from the database; client-sent amounts are ignored. Input is validated in the function (item shape, quantities, phone format, lengths) because the functions can be called without the web app.
- Abuse: guest orders reserve stock. Database caps (3 pending per phone, 30 pending and 60 an hour per store, 20x20 cart) bound this; per-IP limits in the web app (Redis, fail open) slow it. There is no CAPTCHA or phone verification, so a determined person can still fill a store's 30-order queue and block real orders until staff clear it. Accepted for now and stated in the dashboard text.
- A guest cannot overwrite an existing customer's saved name or email by typing their phone number.
- Tracking is by a random token in the URL (bearer link). The page returns no address, phone, email or notes, sets the referrer policy to `no-referrer` (meta tag) and is not indexed. Anyone holding the link can see the items and status.
- The catalog exposes product names, prices, pictures and the store's contact phone/email to the public once published; the owner is told this on the switch.

## Order management (part 8: returns and refunds)

- Writes go through `record_order_return` (order roles) and `record_order_refund` (owner/admin only), both `SECURITY DEFINER` with `search_path = ''`; the three new tables are select-only under RLS for members of the workspace.
- A refund is a bookkeeping record; no money is moved by the platform. It is capped at what was received, needs a reason, and is audited with amount and method. There is no way to delete or edit a return or refund.
- A return can raise the stock count, so it is capped at what the order actually sent and audited.

## Order management (part 9: changing an order's items)

- One `SECURITY DEFINER` function, `update_order_items`, for order roles; prices come from the order line or the catalog, never from the caller, and input shape is validated in the function.
- It takes the same per-workspace lock as order placement, so reservations stay exact under concurrent orders. Changes are audited with the total before and after.

## Order management (part 10: correcting an order's details)

- One `SECURITY DEFINER` function, `update_order_details`, for order roles. The delivery fee comes from the order's saved area or the workspace's own active area, never from the caller; an area of another workspace is refused.
- It changes the order's snapshots only, so a staff member cannot use it to rewrite a customer record or re-link an order to another customer. Changes are audited with the total before and after.

## Order management (part 11: store search and product pages)

- No new database access: the pages filter the result of `store_catalog` in the web app. The search text is used as plain text (no pattern or SQL is built from it), is cut to 60 characters, and is echoed only through React's escaping. The category parameter is accepted only if it is one of the store's own category names.
