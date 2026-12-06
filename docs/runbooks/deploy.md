# Deploy runbook (VPS, Docker Compose)

Files: `apps/web/Dockerfile`, `apps/worker/Dockerfile`, `deploy/docker-compose.prod.yml`, `deploy/Caddyfile` and `deploy/*.env.example`.

Topology: Caddy (TLS) → web; worker; Redis (AOF, password); ClamAV. Postgres, Auth and Storage are the managed Supabase project. Only ports 80 and 443 are public.

## A. One-time server setup
1. VPS: Ubuntu LTS, at least 2 vCPU and 4 GB RAM (ClamAV uses about 1.5 GB), in or near the Supabase region.
   - Install Docker Engine and the Compose plugin.
   - Create a non-root deploy user in the `docker` group.
   - SSH keys only; password login off.
2. Firewall: allow 22 (from your IPs), 80 and 443. Docker publishes only Caddy's ports.
3. DNS: point an A/AAAA record for `APP_DOMAIN` at the VPS before the first start, so Caddy can obtain the Let's Encrypt certificate.
4. `sudo mkdir -p /opt/helixa && sudo chown deploy: /opt/helixa`. Copy `deploy/docker-compose.prod.yml`, `deploy/Caddyfile` and the three `*.env.example` files there.
5. Create `stack.env`, `web.env` and `worker.env` from the examples, then `chmod 600 *.env`.
   - Values come from the secret manager. Each environment has its own KEK, Meta verify token and Redis password.
   - Generate the Redis password with `openssl rand -hex 32`. Hex keeps it URL-safe.
6. Hosted Supabase: complete the checklist in `docs/deployment.md` (migrations, Auth URLs, email templates, SMTP, MFA, Data API, worker login role).
7. Meta App Dashboard: set the webhook URL to `https://APP_DOMAIN/api/webhooks/meta` (`docs/deployment.md` §2b).
8. Alerts: optionally set `ALERT_WEBHOOK_URL` in `worker.env` to a Slack-compatible incoming webhook. Alerts also appear on `/admin`.
9. External uptime check on `https://APP_DOMAIN/api/health` (200 = Supabase Auth and Redis reachable). Alert when it fails for 2 minutes or more.

## B. Build images (per environment)
The web image compiles `NEXT_PUBLIC_*` values into the browser bundle, so staging and production each get their own web image. The worker image has no configuration, so one image serves both.
```
SHA=$(git rev-parse --short HEAD)
docker build -f apps/web/Dockerfile \
  --build-arg NEXT_PUBLIC_APP_URL=https://APP_DOMAIN \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co \
  --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key> \
  -t helixa-web:prod-$SHA .
docker build -f apps/worker/Dockerfile -t helixa-worker:$SHA .
```
Move the images to the VPS through a private registry (`docker push`), or with `docker save | ssh … docker load`. CI builds both images on every push but doesn't push them yet. Choosing a registry is an open item. Never deploy `latest`.

## C. Release (every deploy)
1. **Check CI is green** for the commit, including the image job.
2. **Migrations first**, and only backward-compatible ones (expand → migrate → contract), so the running version keeps working: `npx supabase link --project-ref <ref> && npx supabase db push --remote` (without `--remote` the CLI targets the local stack). Staging first, then production.
3. Record the current tags for rollback: `grep IMAGE /opt/helixa/stack.env >> /opt/helixa/releases.log`.
4. Set the new `WEB_IMAGE` and `WORKER_IMAGE` in `stack.env`.
5. `cd /opt/helixa && docker compose -f docker-compose.prod.yml --env-file stack.env up -d`.
   - Compose replaces web and worker.
   - The worker gets 60 s to finish running jobs (SIGTERM → graceful close). Queued jobs wait in Redis.
   - Expect a few seconds of web downtime with one replica. Meta retries webhooks, so none are lost.
6. Verify:
   - `docker compose ps`: all services are `healthy`.
   - `curl -fsS https://APP_DOMAIN/api/health` returns `"status":"ok"`.
   - `/admin` shows Worker ok, Redis ok and no new alerts.
   - Sign in, and open one workspace's inbox.
   - `docker compose logs --since 10m worker | grep -i error` shows nothing new.
7. If anything fails, follow `rollback.md`.

## D. Scaling
- More AI or webhook throughput: `docker compose … up -d --scale worker=3`. Jobs are idempotent, so this is safe. Also raise `AI_CONCURRENCY` within the OpenAI rate limits (`load-test.md`).
- The web app can be scaled the same way. Caddy balances across `web` replicas through Docker DNS.

## E. Behind a CDN or another proxy
Caddy sets `X-Forwarded-For` from the connecting peer and ignores client-sent values. The app rate-limits by the right-most entry. If Cloudflare or another proxy sits in front, add its IP ranges to Caddy with `trusted_proxies`. Otherwise every request appears to come from the CDN, and the per-IP limits apply to all users together.
