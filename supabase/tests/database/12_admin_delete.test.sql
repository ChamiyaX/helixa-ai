-- Platform admin deletes a workspace: MFA admin only, typed address and reason,
-- 14-day grace or immediate, audited, purged by the normal deletion path.
-- Tenant A: owner …01. Platform: admin …a1, support …a2.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a2a2a2a2-1200-4000-8000-000000000001', 'a-owner@admindel.test', now(), 'authenticated', 'authenticated'),
  ('a2a2a2a2-1200-4000-8000-0000000000a1', 'staff-admin@admindel.test', now(), 'authenticated', 'authenticated'),
  ('a2a2a2a2-1200-4000-8000-0000000000a2', 'staff-support@admindel.test', now(), 'authenticated', 'authenticated');
insert into public.platform_admins (user_id, role) values
  ('a2a2a2a2-1200-4000-8000-0000000000a1', 'platform_admin'),
  ('a2a2a2a2-1200-4000-8000-0000000000a2', 'platform_support');
insert into public.tenants (id, slug, name) values
  ('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'Tenant A'),
  ('b2b2b2b2-1200-4000-8000-000000000002', 'admindel-b', 'Tenant B');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b2b2b2b2-1200-4000-8000-000000000001', 'a2a2a2a2-1200-4000-8000-000000000001', 'owner');

create function pg_temp.as_user(p_sub text, p_aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

set local role authenticated;

-- Who may delete.
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-000000000001');
select throws_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'Owner trying', false) $$,
  'HX031', null, 'a workspace owner cannot use the admin delete');
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-0000000000a2');
select throws_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'Support trying', false) $$,
  'HX031', null, 'support staff cannot delete');
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-0000000000a1', 'aal1');
select throws_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'No MFA here', false) $$,
  'HX031', null, 'a platform admin without MFA cannot delete');

-- Checks.
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-0000000000a1');
select throws_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'no', false) $$,
  '22023', null, 'a reason is required');
select throws_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-b', 'Spam account', false) $$,
  'HX036', null, 'the typed address must match this workspace');
select throws_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-0000000000ff', 'x', 'Spam account', false) $$,
  'HX007', null, 'an unknown workspace is not found');

-- With a grace period: suspended, scheduled in 14 days, cancellable.
select lives_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'Spam account', false) $$,
  'the platform admin schedules deletion');
reset role;
select results_eq($$ select status::text, status_before_deletion::text,
                            round(extract(epoch from deletion_scheduled_for - now()) / 86400)::int,
                            deletion_requested_by
                       from public.tenants where id = 'b2b2b2b2-1200-4000-8000-000000000001' $$,
  $$ values ('suspended', 'active', 14, 'a2a2a2a2-1200-4000-8000-0000000000a1'::uuid) $$,
  'suspended now, deleted in 14 days, requested by the admin');
select ok(exists (select 1 from public.audit_logs where tenant_id = 'b2b2b2b2-1200-4000-8000-000000000001'
                    and actor_type = 'platform_admin' and action = 'tenant.deletion_requested'
                    and metadata ->> 'reason' = 'Spam account'), 'audited with the reason');
set local role authenticated;
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-0000000000a1');
select throws_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'Spam account', false) $$,
  'HX034', null, 'a second grace-period request is refused');
select lives_ok($$ select public.cancel_workspace_deletion('b2b2b2b2-1200-4000-8000-000000000001') $$,
  'the admin can cancel it');
reset role;
select is((select status::text from public.tenants where id = 'b2b2b2b2-1200-4000-8000-000000000001'),
  'active', 'canceling restores the earlier status');

-- Immediate: due now, so the next deletion run purges it.
set local role authenticated;
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-0000000000a1');
select lives_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000001', 'admindel-a', 'Fraud confirmed', true) $$,
  'the admin deletes it now');
reset role;
select ok((select array_agg(tenant_id) from app.tenant_deletions_due())
            @> array['b2b2b2b2-1200-4000-8000-000000000001'::uuid], 'it is due for purging');
select ok(app.purge_tenant('b2b2b2b2-1200-4000-8000-000000000001'), 'the purge runs');
select ok(not exists (select 1 from public.tenants where id = 'b2b2b2b2-1200-4000-8000-000000000001'),
  'the workspace is gone');

-- An owner's scheduled deletion can be brought forward by the admin.
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b2b2b2b2-1200-4000-8000-000000000002', 'a2a2a2a2-1200-4000-8000-000000000001', 'owner');
set local role authenticated;
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-000000000001');
select lives_ok($$ select public.request_workspace_deletion('b2b2b2b2-1200-4000-8000-000000000002', 'admindel-b') $$,
  'the owner schedules deletion');
select pg_temp.as_user('a2a2a2a2-1200-4000-8000-0000000000a1');
select lives_ok($$ select public.admin_delete_workspace('b2b2b2b2-1200-4000-8000-000000000002', 'admindel-b', 'Owner asked by phone', true) $$,
  'the admin brings it forward');
reset role;
select ok((select deletion_scheduled_for <= now() from public.tenants where id = 'b2b2b2b2-1200-4000-8000-000000000002'),
  'it is due now');

select * from finish();
rollback;
