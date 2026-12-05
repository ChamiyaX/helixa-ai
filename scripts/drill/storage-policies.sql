-- Policies on Supabase-managed storage tables are not part of `supabase db dump`
-- (the storage schema is excluded). This prints them as CREATE POLICY statements
-- so a backup can carry them; the restore replays the output after the data.
select format(
  'drop policy if exists %I on %I.%I; create policy %I on %I.%I as %s for %s to %s%s%s;',
  policyname, schemaname, tablename,
  policyname, schemaname, tablename, permissive, cmd,
  (select string_agg(case when r = 'public' then 'public' else quote_ident(r) end, ', ')
     from unnest(roles) r),
  coalesce(' using (' || qual || ')', ''),
  coalesce(' with check (' || with_check || ')', ''))
from pg_policies
where schemaname = 'storage'
order by tablename, policyname;
