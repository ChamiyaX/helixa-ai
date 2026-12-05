#!/usr/bin/env bash
# Backup/restore drill (LOCAL). Follows Supabase's "Backup and restore using the
# CLI" method: dump roles, schema and data separately, restore them with psql in
# one transaction into a FRESH Supabase stack, then compare.
#
#   bash scripts/drill/restore-drill.sh
#
# Source: the local dev stack (npm run setup). Target: a throwaway second local
# stack (project "helixa-drill", ports 544xx) that is stopped and removed at the
# end. Nothing leaves this machine. Results go to stdout; record them in
# docs/runbooks/restore-drill.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
DRILL="$WORK/drill"
SRC_DB="postgresql://postgres:postgres@127.0.0.1:54322/postgres"
DST_PORT=54422
DST_CONTAINER="supabase_db_helixa-drill"
sb() { "$ROOT/node_modules/.bin/supabase" "$@"; }

cleanup() {
  (cd "$DRILL" 2>/dev/null && sb stop --no-backup >/dev/null 2>&1) || true
  rm -rf "$WORK"
}
trap cleanup EXIT

t0=$(date +%s)
echo "== 1. Backup (source: local stack)"
cd "$ROOT"
sb db dump -f "$WORK/roles.sql" --role-only
sb db dump -f "$WORK/schema.sql"
sb db dump -f "$WORK/data.sql" --data-only --use-copy \
  -x storage.buckets_vectors -x storage.vector_indexes
docker exec -i supabase_db_helixa-ai psql -At -U postgres -d postgres --file -   < "$ROOT/scripts/drill/storage-policies.sql" > "$WORK/storage_policies.sql"
t1=$(date +%s)
ls -l "$WORK"/*.sql | awk '{print "   " $5 " bytes  " $9}'
echo "   backup took $((t1 - t0)) s"

echo "== 2. Fresh target stack (helixa-drill)"
mkdir -p "$DRILL/supabase"
sed -e 's/"project_id": "helixa-ai"/"project_id": "helixa-drill"/' \
    -e 's/5432\([0-9]\)/5442\1/g' \
    "$ROOT/supabase/config.jsonc" > "$DRILL/supabase/config.jsonc"
cp -r "$ROOT/supabase/templates" "$DRILL/supabase/templates"
# Only what a restore needs: Postgres plus the Auth and Storage services, whose
# own migrations create the auth and storage schemas as in a new project.
(cd "$DRILL" && sb start -x studio,realtime,imgproxy,edge-runtime,logflare,vector,supavisor,mailpit,postgres-meta >/dev/null)
t2=$(date +%s)
echo "   target ready in $((t2 - t1)) s"

echo "== 3. Restore (roles, schema, data; one transaction)"
# Same order and settings as Supabase's guide (psql --single-transaction with
# ON_ERROR_STOP; data loaded with session_replication_role = replica), streamed
# over stdin so no file paths cross into the container.
{
  cat "$WORK/roles.sql" "$WORK/schema.sql"
  echo "SET session_replication_role = replica;"
  cat "$WORK/data.sql"
  echo "SET session_replication_role = origin;"
  cat "$WORK/storage_policies.sql"
} | docker exec -i "$DST_CONTAINER" psql -q -U postgres -d postgres   --single-transaction --variable ON_ERROR_STOP=1 --file - > "$WORK/restore.log" 2>&1   || { tail -20 "$WORK/restore.log"; exit 1; }
t3=$(date +%s)
echo "   restore took $((t3 - t2)) s"

echo "== 4. Verify"
COUNTS="select string_agg(t || '=' || n, ' ' order by t) from (
  select 'tenants' t, count(*) n from public.tenants union all
  select 'memberships', count(*) from public.tenant_memberships union all
  select 'contacts', count(*) from public.contacts union all
  select 'conversations', count(*) from public.conversations union all
  select 'messages', count(*) from public.messages union all
  select 'knowledge_chunks', count(*) from public.knowledge_chunks union all
  select 'audit_logs', count(*) from public.audit_logs union all
  select 'invoices', count(*) from public.billing_invoices union all
  select 'credentials', count(*) from public.encrypted_credentials union all
  select 'auth_users', count(*) from auth.users union all
  select 'storage_buckets', count(*) from storage.buckets union all
  select 'storage_objects', count(*) from storage.objects) x"
CHECKS="select string_agg(k || '=' || v, ' ' order by k) from (
  select 'public_policies' k, count(*)::text v from pg_policies where schemaname = 'public' union all
  select 'storage_policies', count(*)::text from pg_policies where schemaname = 'storage' union all
  select 'rls_off_tables', count(*)::text from pg_tables where schemaname = 'public' and not rowsecurity union all
  select 'app_functions', count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' union all
  select 'worker_role', (exists (select 1 from pg_roles where rolname = 'helixa_worker'))::text) x"
q() { docker exec "$1" psql -At -U postgres -d postgres -c "$2"; }
src_counts=$(q supabase_db_helixa-ai "$COUNTS"); dst_counts=$(q "$DST_CONTAINER" "$COUNTS")
src_checks=$(q supabase_db_helixa-ai "$CHECKS"); dst_checks=$(q "$DST_CONTAINER" "$CHECKS")
echo "   source rows : $src_counts"
echo "   restored    : $dst_counts"
echo "   source      : $src_checks"
echo "   restored    : $dst_checks"
# RLS still isolates tenants after restore: an Acme member sees no Beta rows.
iso=$(q "$DST_CONTAINER" "begin; set local role authenticated;
  select set_config('request.jwt.claims', '{\"sub\":\"00000000-0000-4000-a000-00000000a001\",\"role\":\"authenticated\"}', true);
  select count(*) from public.tenants where slug = 'beta-stores'; rollback;" | grep -E '^[0-9]+$' | tail -1)
echo "   isolation   : Acme owner sees $iso Beta Stores rows (expect 0)"
total=$((t3 - t0))
if [[ "$src_counts" == "$dst_counts" && "$src_checks" == "$dst_checks" && "$iso" == "0" ]]; then
  echo "RESULT: PASS (backup + fresh stack + restore = ${total} s)"
else
  echo "RESULT: MISMATCH (see above)"; exit 1
fi
