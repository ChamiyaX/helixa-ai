# Backup and restore — procedure and drill record

Method: Supabase's ["Backup and restore using the CLI"](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) and ["Restore a platform project to self-hosted"](https://supabase.com/docs/guides/self-hosting/restore-from-platform), both read on 2026-12-05.

The method has three steps:
1. Dump roles, schema and data separately (`supabase db dump --role-only`, the default schema dump, and `--data-only --use-copy`).
2. Load all three with `psql --single-transaction` and `ON_ERROR_STOP`, with `session_replication_role = replica` for the data.
3. Load into a **fresh** project, whose own Auth and Storage services create the managed schemas.

## Backups in production
| What | How | Where |
|---|---|---|
| Postgres (all tables, auth users) | Supabase **PITR** (Pro plan) for point-in-time recovery, plus a **daily logical dump** (below) kept off-platform for 30 days | Supabase; encrypted object storage outside Supabase |
| Storage files (`knowledge`, `exports` buckets) | **Not in database dumps.** Copy the `knowledge` bucket daily, for example with an S3-compatible sync of the project's storage. Exports are temporary (7 days) and need no backup | Off-platform object storage |
| Redis | Not backed up on purpose. It holds queues only; the sweeper re-queues anything still pending in Postgres | — |
| Secrets (KEK, Meta app secret, service keys) | Secret manager, outside the backups | Secret manager |

Daily logical dump, run on a trusted host with the project's database URL:
```
supabase db dump --db-url "$DB_URL" -f roles.sql --role-only
supabase db dump --db-url "$DB_URL" -f schema.sql
supabase db dump --db-url "$DB_URL" -f data.sql --data-only --use-copy -x storage.buckets_vectors -x storage.vector_indexes
psql "$DB_URL" -At -f scripts/drill/storage-policies.sql > storage_policies.sql
```
Encrypt the four files (for example `age` or `gpg`) before they leave the host.

## Restore procedure (into a new Supabase project)
1. Create a new project in the same region, then apply nothing to it.
2. Restore everything in one transaction, roles and schema first, then data, then storage policies:
   ```
   { cat roles.sql schema.sql; echo "SET session_replication_role = replica;"; cat data.sql;
     echo "SET session_replication_role = origin;"; cat storage_policies.sql; } |
     psql "$NEW_DB_URL" --single-transaction -v ON_ERROR_STOP=1 -f -
   ```
3. **Storage policies** live on Supabase-managed tables, so `db dump` leaves them out. The drill found this gap, and `storage_policies.sql` closes it. Check that `select count(*) from pg_policies where schemaname='storage'` matches the old project.
4. **Login role passwords are not dumped.** Reset the worker login: `alter role helixa_worker_login password '<new>'`. Update `WORKER_DATABASE_URL`.
5. Copy the storage files back into the `knowledge` bucket.
6. **Same KEK:** the worker must run with the KEK (and version) the credentials were encrypted with. Otherwise every WhatsApp connection must be reconnected.
7. Re-apply the hosted project checklist in `docs/deployment.md`: Auth URLs, email templates, SMTP, MFA, Data API exposure.
8. Point web and worker at the new project (`NEXT_PUBLIC_SUPABASE_*` means **rebuilding the web image**, then `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `WORKER_DATABASE_URL`), and deploy.
9. Verify:
   - the row counts below match;
   - `/api/health` is ok;
   - an owner signs in and sees their inbox;
   - a mock or test message flows end to end;
   - the admin overview shows no alerts.

## Drill record — 2026-12-05 (local)
`bash scripts/drill/restore-drill.sh`. Source: the local stack with seed data plus a kept load-test workspace. Target: a second, fresh local Supabase stack (`helixa-drill`; Postgres, Auth and Storage), removed afterwards.

| Step | Result |
|---|---|
| Backup (roles 627 B, schema 319 KB, data 3.9 MB, storage policies 568 B) | 13 s |
| Fresh target stack ready | 21 s |
| Restore (one transaction) | 2 s |
| Row counts (tenants 3, memberships 7, contacts 600, conversations 600, messages 1200, audit 14, auth users 7, buckets 2) | ✅ identical |
| RLS: 66 public policies, 0 tables without RLS, 68 `app` functions, `helixa_worker` role | ✅ identical |
| Storage policies | ❌ 0 of 2 in the first run, so `storage-policies.sql` was added. ✅ 2 of 2 after |
| Tenant isolation after restore (Acme owner reads Beta Stores) | ✅ 0 rows |
| **Total (backup → restored and verified)** | **≈ 36 s for this data size** |

**Recovery objectives (targets, not yet measured in production):**
- RPO: up to 2 minutes with PITR, and 24 h from the logical dumps alone.
- RTO: about 1 hour, mostly project creation, configuration and image rebuild.

Re-run the drill every quarter and after schema-heavy releases. The first hosted drill against the staging project should happen once B7 exists.

## Not covered by this drill
- PITR restore in the Supabase dashboard (needs the hosted Pro project).
- Storage file copy, and Vault/pgsodium secrets (not used by Helixa).
- Time to rebuild and deploy images against the new project.
