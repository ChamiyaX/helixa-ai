# Helixa AI — Deployment

_Last updated: 2026-12-04 (Phase 0 design; scripts and Dockerfiles are created in Phases 1 and 9)_

## 1. Environments
| Env | Database | Meta | Redis | Notes |
|---|---|---|---|---|
| development | Supabase local stack (Docker, `npx supabase start`) | Mock allowed (`META_USE_MOCK=true`), or a dev Meta app with a tunnel | Local Docker Redis | Emails captured by the local Supabase mail catcher |
| staging | Supabase cloud project (staging) | Staging Meta app/config | Managed or VPS Redis | Mirrors production; test numbers only |
| production | Supabase cloud project (Pro, PITR) | Production Meta app (Live, App Review approved) | Managed Redis with AOF persistence | |

Each environment has its own secrets, Meta webhook verify token and encryption KEK.

## 2. Local setup (Windows)
1. Install **Docker Desktop** (WSL2 backend) and start it.
2. Install Node 24+ and npm 11+, then `npm install`.
3. `npm run setup`: starts the Supabase stack and Redis (`docker-compose.yml`), and writes `apps/web/.env.local` and `apps/worker/.env.local` with **local-only** values: random mock app secret, verify token and KEK, the local worker login, and `META_USE_MOCK=true`. Re-running keeps existing secrets.
4. `npm run dev`: starts the web app (port 3000) and the worker (health on 127.0.0.1:8081).
5. Tests: `npm test`, `npm run db:test`, `npm run test:integration` (web + worker), `npm run test:e2e` (starts web + worker itself).
6. Optional malware scanner: `npm run setup -- --with-clamav` starts ClamAV (compose profile `clamav`, about 1.5 GB RAM, a few minutes to load signatures on first start) and sets `CLAMAV_HOST` for the worker. Without it, uploads are indexed and labelled "Not scanned (development)".

Embeddings in development use the labelled **local mock** (`AI_USE_MOCK=true`). With an OpenAI key, set `OPENAI_API_KEY` and `AI_USE_MOCK=false` in `apps/worker/.env.local`, restart the worker and re-index sources.

WhatsApp in development uses the labelled **local mock**: connect a mock number and simulate messages on the WhatsApp page. To test against Meta, use a dev Meta app, set `META_USE_MOCK=false` and the real `META_*` values, and point an HTTPS tunnel (for example Cloudflare Tunnel) at `/api/webhooks/meta`.

## 2b. WhatsApp production configuration (Phase 3)
- **Web env:** `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `META_EMBEDDED_SIGNUP_CONFIG_ID`, `META_GRAPH_API_VERSION`, `META_EMBEDDED_SIGNUP_VERSION=v5`, `REDIS_URL`, `META_USE_MOCK=false`.
- **Worker env:** `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_VERSION`, `REDIS_URL`, `WORKER_DATABASE_URL` (the worker login role below), `ENCRYPTION_KEK_BASE64`, `ENCRYPTION_KEK_VERSION`, `APP_URL`. The web app must **not** get the KEK.
- **Meta App Dashboard → WhatsApp → Configuration:** callback URL `https://<app-domain>/api/webhooks/meta`, the same verify token, and subscribe `messages`, `account_update`, `history`, `smb_app_state_sync`, `smb_message_echoes`, and (Phase 7) `message_template_status_update` and `user_preferences`.
- **Facebook Login for Business:** add the app domain to Allowed domains and Valid OAuth redirect URIs; create the Embedded Signup configuration and put its ID in `META_EMBEDDED_SIGNUP_CONFIG_ID`.
- **KEK:** generate with `openssl rand -base64 32`, one per environment, stored only in the worker's secret store. **Rotation:** set the new key as `ENCRYPTION_KEK_BASE64` with `ENCRYPTION_KEK_VERSION` + 1, move the old one to `ENCRYPTION_KEK_PREVIOUS="<old version>:<old key>"`, deploy, re-encrypt stored credentials with `reencrypt()` (a CLI for this is still TODO), then remove the old key.
- **Redis:** persistence (AOF) on, password/TLS (`rediss://`), not exposed publicly.
- Health: worker `GET http://127.0.0.1:8081/` returns 200 while running and 503 while shutting down.

## 2c. Knowledge base configuration (Phase 5)
- **Worker env:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (worker only, used solely for the `knowledge` bucket), `OPENAI_API_KEY`, `AI_USE_MOCK=false` (mock is refused in staging/production), `AI_EMBEDDING_MODEL=text-embedding-3-small`, `CLAMAV_HOST` (required in staging/production), `CLAMAV_PORT=3310`.
- **OpenAI:** set a monthly spend limit on the project; indexing cost is shown per source (tokens) and roughly $0.02 per million tokens for `text-embedding-3-small` (check current pricing).
- **ClamAV:** run `clamav/clamav:stable` next to the worker on a private network only (never expose 3310), with a persistent signature volume; freshclam updates signatures. Give it ~1.5–2 GB RAM. Watch for "SCANNER_UNAVAILABLE" failures.
- **Storage:** the migration creates the private `knowledge` bucket and its policy. Keep the project's global upload limit ≥ 20 MB.
- **Web:** server actions accept bodies up to 21 MB (`next.config.ts`); a reverse proxy in front must allow the same (Caddy: `request_body { max_size 21MB }`).

## 2d. AI replies (Phase 6)
- **Worker env:** `AI_CHAT_MODEL` (default `gpt-5.4-mini`), optional `AI_REASONING_EFFORT` (only if the chosen model supports it), optional `AI_MIN_SIMILARITY` (default 0.25 with real embeddings). `OPENAI_API_KEY` and `AI_USE_MOCK=false` as in 2c.
- **Before turning the assistant on for a customer:** run `npm run eval -w @helixa/ai` with the production model and key; it must print "Thresholds met". Re-run after changing the model, prompts or guard.
- **Prices** in `packages/ai/src/pricing.ts` were checked on 2026-12-05 against OpenAI's model pages; re-check before relying on cost estimates and update the table (unknown models record a null cost).
- **OpenAI project:** set a monthly spend limit. A quota error makes every AI reply hand over to humans (no customer is left unanswered silently) — watch for `AI_QUOTA` in the assistant's recent decisions.
- The `ai` queue runs at most 4 jobs at once per worker; scale workers for more throughput.

## 2e. Automation (Phase 7)
- No new environment variables. The worker needs the `automation` queue (same Redis).
- Subscribe the two extra webhook fields above. `user_preferences` is being rolled out by Meta gradually; until it arrives, marketing stops are only what customers send as STOP.
- Templates are created and approved in WhatsApp Manager, then synced from the Automation page.
- Each workspace sets its time zone (Settings) before using business hours.

## 2f. Plans, billing and platform admin (Phase 8)
- Web environment: `BILLING_MANUAL_INSTRUCTIONS` (how to pay, shown on open invoices; `{{invoice_number}}` is replaced) and optionally `WORKER_HEALTH_URL` (e.g. the worker's `http://127.0.0.1:8081/health` when it runs on the same host). `PAYMENT_PROVIDER` stays `manual` until B9.
- Set real plan prices and limits in `/admin/plans` before invoicing (the seeded prices are placeholders, B13).
- **First platform admin:** the user signs up normally, then run in the SQL editor: `insert into public.platform_admins (user_id, role) select id, 'platform_admin' from auth.users where email = '<email>';` They must set up an authenticator app before `/admin` opens. Use `platform_support` for read-only staff.
- Locally, `platform@helixa.test` (password as the other seeded logins) has a seeded authenticator with the public test key `JBSWY3DPEHPK3PXPHELIXALOCALTEST2` (add it to an authenticator app, or compute the code as `apps/web/tests/e2e/totp.ts` does). Never in hosted projects.

### Hosted Supabase project checklist (staging/production)
- Apply migrations: `npx supabase link --project-ref <ref>` then `npx supabase db push`.
- **Auth → URL configuration:** Site URL = the app URL; Redirect URLs = `https://<app-domain>/**`.
- **Auth → Email templates:** copy `supabase/templates/confirmation.html`, `recovery.html` and `email_change.html` into the project. The app relies on their `/auth/confirm?token_hash=…` links.
- **Auth settings:** confirm email = on; minimum password length 10 with lower/upper/digits; secure password change = on; TOTP MFA enabled; custom SMTP configured.
- **Data API:** expose only the `public` schema; keep "auto-expose new tables" off.
- **Worker login** (Phase 3): `create role helixa_worker_login login password '<secret>' in role helixa_worker;` and use it in `WORKER_DATABASE_URL`. The worker sets `app.tenant_id` per transaction, so RLS still applies. (Locally, `seed.sql` creates `helixa_worker_local`; never in hosted projects.)
- Never run `supabase/seed.sql` against a hosted project.

## 3. Production topology (VPS)
```
Internet ──► Caddy (TLS, HTTP/2, rate limits)
               ├─► web  (Next.js standalone, N replicas)
               └─► /api/health
worker (BullMQ, M replicas) ──► Redis
web/worker ──► Supabase (managed Postgres, Auth, Storage, Realtime)
worker ──► ClamAV (internal network only)
worker ──► OpenAI / graph.facebook.com (egress)
```
- Docker Compose on a VPS (minimum 2 vCPU / 4 GB RAM to start; ClamAV needs about 1.5 GB).
- Images are built in CI, tagged with the git SHA and pushed to a registry. The VPS pulls by tag.
- Secrets come from server env files with `chmod 600` that are not in git, or a secret manager.
- Firewall: only 80/443 (and SSH from restricted IPs) are open. Redis and ClamAV are not exposed.

## 4. Release process
1. CI on every PR: lint, typecheck, unit, pgTAP, Playwright smoke, `npm audit`.
2. Merge to `main` → build images → deploy to **staging** → run smoke tests.
3. Migrations: `supabase db push` against staging, then production. Migrations must be backward-compatible (expand → migrate → contract) so the previous release keeps working.
4. Promote the same image tag to production. Health checks gate traffic.
5. **Rollback:** redeploy the previous image tag. Database rollbacks use forward-fix migrations; PITR is for disasters only.

## 5. Backups & recovery
- Supabase Pro PITR for Postgres. Storage objects use bucket versioning or a scheduled copy to separate object storage.
- Redis holds only queues and caches; jobs can be rebuilt from database state (webhook events are stored first).
- A restore drill happens every quarter (first drill in Phase 9) and is recorded in `docs/runbooks/`.

## 6. Monitoring
- `/api/health` (web) and the worker heartbeat check DB, Redis and queue lag.
- Alerts: webhook signature failures spike, queue depth or age, DLQ growth, AI error rate, Meta 4xx/5xx rate, connection disconnects, history-sync deadline at risk, certificate expiry.
- Structured logs are shipped to a log store (choice deferred: Grafana Loki, Better Stack or similar).
