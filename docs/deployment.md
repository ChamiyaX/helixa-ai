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
2. Install Node 24+ and npm 11+ (already present).
3. In the repo: `git init` (if not done), then `npm install`.
4. `npx supabase start`: this prints the local API URL and anon/service keys. Copy them into `.env.local`.
5. `npm run setup`: applies migrations and seeds demo tenants (Phase 1).
6. `npm run dev`: starts web and worker. Redis runs via `docker compose -f docker-compose.dev.yml up -d redis clamav`.
7. Tests: `npm test`, `npx supabase test db`, `npx playwright test`.

Public webhook testing in development needs an HTTPS tunnel (for example Cloudflare Tunnel) pointed at `/api/webhooks/meta`. Use a dev Meta app only.

### Hosted Supabase project checklist (staging/production)
- Apply migrations: `npx supabase link --project-ref <ref>` then `npx supabase db push`.
- **Auth → URL configuration:** Site URL = the app URL; Redirect URLs = `https://<app-domain>/**`.
- **Auth → Email templates:** copy `supabase/templates/confirmation.html`, `recovery.html` and `email_change.html` into the project. The app relies on their `/auth/confirm?token_hash=…` links.
- **Auth settings:** confirm email = on; minimum password length 10 with lower/upper/digits; secure password change = on; TOTP MFA enabled; custom SMTP configured.
- **Data API:** expose only the `public` schema; keep "auto-expose new tables" off.
- **Worker login** (Phase 3+): `create role helixa_worker_login login password '<secret>' in role helixa_worker;`. Workers connect with this role and must `SET LOCAL app.tenant_id` per job.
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
