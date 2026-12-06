# Rollback runbook

**Decide quickly.** Roll back when a release causes errors, failed health checks, new critical alerts or broken sign-in or inbox, and the fix is not obvious within 15 minutes. Rolling back the app is safe and takes under 2 minutes. Database changes are never rolled back by hand.

## 1. Application rollback (the usual case)
1. Find the previous tags: `tail -3 /opt/helixa/releases.log`.
2. Put them back in `/opt/helixa/stack.env` (`WEB_IMAGE=…`, `WORKER_IMAGE=…`).
3. `cd /opt/helixa && docker compose -f docker-compose.prod.yml --env-file stack.env up -d web worker`
4. Verify as in `deploy.md` step C6 (health, `/admin`, sign-in, inbox).
5. Note the time and the reason in the incident log, and open an issue for the fix.

This works because every migration is backward-compatible (expand → migrate → contract, `deploy.md` C2). The previous release runs fine on the newer schema.

## 2. When the migration itself is the problem
- **Do not** edit or revert applied migrations. Write a **forward-fix migration** (for example, re-create a dropped function, or relax a new constraint), test it locally with `npx supabase db reset && npm run db:test`, then `npx supabase db push --remote`.
- If the migration damaged data (wrong `update`/`delete`), stop the worker first so nothing builds on the bad data (`docker compose … stop worker`). Then decide:
  - **Small and known damage:** repair with a forward-fix migration or a reviewed SQL script.
  - **Wide damage:** restore with Supabase **PITR** to just before the release (Dashboard → Database → Backups). This rolls back *all* writes since then, including customer messages received meanwhile. Meta does not resend those. Last resort only; see `restore-drill.md`.

## 3. Queue side effects
- Jobs created by the bad release stay in Redis. After a rollback the old worker processes them. Job payloads are small and versioned by name, but if a release **added** a job name, the old worker fails those jobs ("Unknown job"). They stay in the failed list for 7 days. Re-enqueue them after the fix is deployed, or let the sweeper recreate them from database state, which it does for webhooks, outbound messages, exports and follow-ups.
- Webhooks are stored in Postgres before queueing, so none are lost during a rollback.

## 4. Configuration rollback
Env changes (`web.env`, `worker.env`) are rolled back by restoring the previous file from the secret manager and running `up -d`. Keep the previous version of each env file in the secret manager's history.

## 4a. Optional WhatsApp Web (Baileys) provider
Turning it off never affects the Official Cloud API. Follow `baileys-pilot.md` §5: database switch off, web flag off, stop the `baileys` service, and disconnect live links (secrets are destroyed by trigger). A release that added Baileys jobs leaves them only in the `baileys` queue, which the main worker does not read.

## 5. After a rollback
- Post-mortem within 2 working days: what broke, why tests did not catch it, and which test now does.
- Re-release with the fix through the normal process (`deploy.md` C).
