-- Structural security guarantees that must hold for every migration.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

select is(
  (select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity),
  0,
  'RLS is enabled on every table in the public schema'
);

select is(
  (select count(*)::int from information_schema.role_table_grants
    where grantee = 'anon' and table_schema = 'public'),
  0,
  'anon has no table privileges in public'
);

select is(
  (select count(*)::int from information_schema.role_table_grants
    where grantee = 'authenticated' and table_schema = 'public'
      and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')),
  0,
  'authenticated has no table-level write privileges (writes go through RPCs)'
);

select is(
  (select count(*)::int
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'app') and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c where c like 'search_path=%')),
  0,
  'every SECURITY DEFINER function pins its search_path'
);

select ok(not has_function_privilege('anon', 'public.create_tenant(text,text)', 'execute'), 'anon cannot call create_tenant');
select ok(not has_function_privilege('anon', 'public.accept_invitation(text)', 'execute'), 'anon cannot call accept_invitation');
select ok(not has_function_privilege('anon', 'public.get_invitation(text)', 'execute'), 'anon cannot call get_invitation');
select ok(not has_function_privilege('anon', 'public.create_invitation(uuid,text,public.tenant_role)', 'execute'), 'anon cannot call create_invitation');
select ok(not has_function_privilege('authenticated', 'app.audit(uuid,text,text,text,jsonb)', 'execute'), 'clients cannot write audit entries directly');
select ok(has_function_privilege('authenticated', 'public.create_tenant(text,text)', 'execute'), 'authenticated can call create_tenant');

select ok(
  not has_column_privilege('authenticated', 'public.tenant_invitations', 'token_hash', 'select'),
  'invitation token hashes are not readable by clients'
);

select * from finish();
rollback;
