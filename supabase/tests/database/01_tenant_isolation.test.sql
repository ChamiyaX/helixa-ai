-- Cross-tenant isolation, RBAC and invitation lifecycle.
-- Users (fixtures created below, rolled back at the end):
--   AO 1111…1111 owner of A     AA 1111…1112 admin of A     AG 1111…1113 agent of A
--   BO 2222…2221 owner of B     UV 3333…3331 unverified     IV 4444…4441 invitee
--   PA 5555…5551 platform admin
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('11111111-1111-4111-8111-111111111111', 'a-owner@iso.test', now(), 'authenticated', 'authenticated'),
  ('11111111-1111-4111-8111-111111111112', 'a-admin@iso.test', now(), 'authenticated', 'authenticated'),
  ('11111111-1111-4111-8111-111111111113', 'a-agent@iso.test', now(), 'authenticated', 'authenticated'),
  ('22222222-2222-4222-8222-222222222221', 'b-owner@iso.test', now(), 'authenticated', 'authenticated'),
  ('33333333-3333-4333-8333-333333333331', 'unverified@iso.test', null, 'authenticated', 'authenticated'),
  ('44444444-4444-4444-8444-444444444441', 'invitee@iso.test', now(), 'authenticated', 'authenticated'),
  ('55555555-5555-4555-8555-555555555551', 'padmin@iso.test', now(), 'authenticated', 'authenticated');

select ok(exists (select 1 from public.profiles where id = '11111111-1111-4111-8111-111111111111'),
  'profile is created automatically for new auth users');

---------------------------------------------------------------------------
-- Workspace creation via RPC
---------------------------------------------------------------------------
set local role authenticated;

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
select lives_ok($$ select public.create_tenant('Tenant A', 'iso-tenant-a') $$, 'verified user can create a workspace');

select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222221","role":"authenticated","aal":"aal1"}', true);
select lives_ok($$ select public.create_tenant('Tenant B', 'iso-tenant-b') $$, 'second user creates another workspace');

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$ select public.create_tenant('Dup', 'iso-tenant-b') $$, 'HX002', null, 'duplicate slug is rejected');
select throws_ok($$ select public.create_tenant('Reserved', 'admin') $$, 'HX002', null, 'reserved slug is rejected');
select throws_ok($$ select public.create_tenant('Bad', 'Bad Slug') $$, 'HX002', null, 'invalid slug is rejected');

-- One workspace on the free plan: a second one needs the first to be paid for.
select is(public.workspace_allowance(), 'free_plan', 'the page is told why another workspace cannot be added');
select throws_ok($$ select public.create_tenant('Second', 'iso-tenant-a2') $$, 'HX070', null,
  'a second workspace is refused while the first is on the free plan');
reset role;
update public.subscriptions set plan_id = 'starter', status = 'active', trial_ends_at = null
 where tenant_id = (select id from public.tenants where slug = 'iso-tenant-a');
set local role authenticated;
select is(public.workspace_allowance(), 'ok', 'with the first workspace paid for, another may be added');
select lives_ok($$ select public.create_tenant('Second', 'iso-tenant-a2') $$, 'a paying owner can add a workspace');
select throws_ok($$ select public.create_tenant('Third', 'iso-tenant-a3') $$, 'HX070', null,
  'the new one is on the free plan, so a third waits until it is paid for too');
reset role;
update public.subscriptions set status = 'canceled'
 where tenant_id = (select id from public.tenants where slug = 'iso-tenant-a');
update public.subscriptions set plan_id = 'starter', status = 'active', trial_ends_at = null
 where tenant_id = (select id from public.tenants where slug = 'iso-tenant-a2');
set local role authenticated;
select is(public.workspace_allowance(), 'free_plan', 'a cancelled subscription no longer counts as paid');
-- Leave only the first workspace, back on its trial, for the rest of this file.
reset role;
delete from public.tenants where slug = 'iso-tenant-a2';
update public.subscriptions set plan_id = 'trial', status = 'trialing', trial_ends_at = now() + interval '14 days'
 where tenant_id = (select id from public.tenants where slug = 'iso-tenant-a');
set local role authenticated;
select ok(not has_function_privilege('anon', 'public.workspace_allowance()', 'execute'), 'visitors cannot ask');
select ok(not has_function_privilege('authenticated', 'app.workspace_block(uuid)', 'execute'),
          'members cannot ask about other people');

select set_config('request.jwt.claims', '{"sub":"33333333-3333-4333-8333-333333333331","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$ select public.create_tenant('Nope', 'iso-unverified') $$, 'HX001', null, 'unverified user cannot create a workspace');

reset role;
select set_config('test.a', (select id::text from public.tenants where slug = 'iso-tenant-a'), true);
select set_config('test.b', (select id::text from public.tenants where slug = 'iso-tenant-b'), true);

select is(
  (select role::text from public.tenant_memberships
    where tenant_id = current_setting('test.a')::uuid and user_id = '11111111-1111-4111-8111-111111111111'),
  'owner', 'creator becomes owner atomically');
select is((select count(*)::int from public.onboarding_progress where tenant_id = current_setting('test.a')::uuid),
  6, 'onboarding checklist is initialised');
select is((select count(*)::int from public.audit_logs
            where tenant_id = current_setting('test.a')::uuid and action = 'tenant.created'),
  1, 'workspace creation is audited');

insert into public.tenant_memberships (tenant_id, user_id, role) values
  (current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111112', 'admin'),
  (current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111113', 'agent');

---------------------------------------------------------------------------
-- Read isolation: owner of A sees nothing of B
---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);

select results_eq($$ select slug from public.tenants order by slug $$, $$ values ('iso-tenant-a'::text) $$,
  'A owner sees only tenant A');
select is((select count(*)::int from public.tenant_memberships where tenant_id = current_setting('test.b')::uuid), 0,
  'A owner cannot see B memberships');
select is((select count(*)::int from public.tenant_settings where tenant_id = current_setting('test.b')::uuid), 0,
  'A owner cannot see B settings');
select is((select count(*)::int from public.onboarding_progress where tenant_id = current_setting('test.b')::uuid), 0,
  'A owner cannot see B onboarding');
select is((select count(*)::int from public.audit_logs where tenant_id = current_setting('test.b')::uuid), 0,
  'A owner cannot see B audit log');
select is((select count(*)::int from public.tenant_invitations where tenant_id = current_setting('test.b')::uuid), 0,
  'A owner cannot see B invitations');
select is((select count(*)::int from public.profiles where id = '22222222-2222-4222-8222-222222222221'), 0,
  'A owner cannot see profile of a user in another tenant');
select is((select count(*)::int from public.profiles where id = '11111111-1111-4111-8111-111111111113'), 1,
  'A owner can see co-member profiles');

---------------------------------------------------------------------------
-- Write isolation: direct table writes and cross-tenant RPCs are denied
---------------------------------------------------------------------------
select throws_ok(
  $$ insert into public.tenant_memberships (tenant_id, user_id, role)
     values (current_setting('test.b')::uuid, '11111111-1111-4111-8111-111111111111', 'owner') $$,
  '42501', null, 'cannot insert yourself into another tenant');
select throws_ok($$ update public.tenants set name = 'hacked' $$, '42501', null, 'cannot update tenants directly');
select throws_ok($$ delete from public.tenants where slug = 'iso-tenant-b' $$, '42501', null, 'cannot delete tenants directly');
select throws_ok(
  $$ insert into public.audit_logs (tenant_id, actor_type, action)
     values (current_setting('test.b')::uuid, 'user', 'fake.event') $$,
  '42501', null, 'cannot forge audit entries');
select throws_ok($$ select token_hash from public.tenant_invitations $$, '42501', null, 'cannot read invitation token hashes');
select throws_ok(
  $$ select public.create_invitation(current_setting('test.b')::uuid, 'x@iso.test', 'agent') $$,
  'HX003', null, 'cannot invite into another tenant');
select throws_ok(
  $$ select public.update_member_role(current_setting('test.b')::uuid, '22222222-2222-4222-8222-222222222221', 'viewer') $$,
  'HX003', null, 'cannot change roles in another tenant');
select throws_ok(
  $$ select public.remove_member(current_setting('test.b')::uuid, '22222222-2222-4222-8222-222222222221') $$,
  'HX003', null, 'cannot remove members of another tenant');

---------------------------------------------------------------------------
-- RBAC inside a tenant
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111113","role":"authenticated","aal":"aal1"}', true);
select throws_ok(
  $$ select public.create_invitation(current_setting('test.a')::uuid, 'x@iso.test', 'agent') $$,
  'HX003', null, 'agent cannot invite');
select throws_ok(
  $$ select public.update_member_role(current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111112', 'viewer') $$,
  'HX003', null, 'agent cannot change roles');
select throws_ok(
  $$ select public.remove_member(current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111112') $$,
  'HX003', null, 'agent cannot remove members');
select is((select count(*)::int from public.audit_logs where tenant_id = current_setting('test.a')::uuid), 0,
  'agent cannot read the audit log');
select is((select count(*)::int from public.tenant_memberships where tenant_id = current_setting('test.a')::uuid), 3,
  'agent can see the member list of their own tenant');

select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111112","role":"authenticated","aal":"aal1"}', true);
select throws_ok(
  $$ select public.create_invitation(current_setting('test.a')::uuid, 'x@iso.test', 'owner') $$,
  'HX003', null, 'invitations cannot grant owner');
select throws_ok(
  $$ select public.update_member_role(current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111111', 'viewer') $$,
  'HX003', null, 'admin cannot demote an owner');
select throws_ok(
  $$ select public.update_member_role(current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111113', 'owner') $$,
  'HX003', null, 'admin cannot grant owner');
select throws_ok(
  $$ select public.update_member_role(current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111112', 'agent') $$,
  'HX008', null, 'members cannot change their own role');
select lives_ok(
  $$ select public.update_member_role(current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111113', 'supervisor') $$,
  'admin can change an agent to supervisor');

---------------------------------------------------------------------------
-- Invitation lifecycle
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
select set_config('test.token',
  (public.create_invitation(current_setting('test.a')::uuid, ' Invitee@ISO.test ', 'agent')) ->> 'token', true);
select ok(current_setting('test.token') ~ '^[0-9a-f]{64}$', 'invitation returns a 64-char hex token');
select is(
  (select email from public.tenant_invitations
    where tenant_id = current_setting('test.a')::uuid and accepted_at is null and revoked_at is null),
  'invitee@iso.test', 'invitation email is normalised');

select set_config('request.jwt.claims', '{"sub":"22222222-2222-4222-8222-222222222221","role":"authenticated","aal":"aal1"}', true);
select throws_ok($$ select public.accept_invitation(current_setting('test.token')) $$,
  'HX005', null, 'a different user cannot accept the invitation');

select set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-8444-444444444441","role":"authenticated","aal":"aal1"}', true);
select is((public.get_invitation(current_setting('test.token'))) ->> 'status', 'pending', 'invitee can view the invitation');
select lives_ok($$ select public.accept_invitation(current_setting('test.token')) $$, 'invitee accepts');
select is(app.member_role(current_setting('test.a')::uuid)::text, 'agent', 'invitee joined with the invited role');
select throws_ok($$ select public.accept_invitation(current_setting('test.token')) $$,
  'HX004', null, 'an invitation cannot be reused');
select throws_ok($$ select public.accept_invitation('deadbeef') $$, 'HX004', null, 'malformed tokens are rejected');
select is((select count(*)::int from public.tenants where slug = 'iso-tenant-b'), 0,
  'invitee still cannot see other tenants');

---------------------------------------------------------------------------
-- Owner protection
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}', true);
select throws_ok(
  $$ select public.remove_member(current_setting('test.a')::uuid, '11111111-1111-4111-8111-111111111111') $$,
  'HX006', null, 'the last owner cannot leave');

---------------------------------------------------------------------------
-- Platform admin access requires MFA (aal2)
---------------------------------------------------------------------------
reset role;
insert into public.platform_admins (user_id, role) values ('55555555-5555-4555-8555-555555555551', 'platform_admin');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"55555555-5555-4555-8555-555555555551","role":"authenticated","aal":"aal1"}', true);
select is((select count(*)::int from public.tenants where slug like 'iso-tenant-%'), 0,
  'platform admin without MFA sees no tenants');
select set_config('request.jwt.claims', '{"sub":"55555555-5555-4555-8555-555555555551","role":"authenticated","aal":"aal2"}', true);
select is((select count(*)::int from public.tenants where slug like 'iso-tenant-%'), 2,
  'platform admin with MFA can list tenants');

---------------------------------------------------------------------------
-- Anonymous users see nothing
---------------------------------------------------------------------------
reset role;
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
select throws_ok($$ select count(*) from public.tenants $$, '42501', null, 'anon cannot read tenants');

---------------------------------------------------------------------------
-- Worker role is bound to the job's tenant
---------------------------------------------------------------------------
reset role;
-- Test-only (rolled back): let the worker role call pgTAP's assertion functions.
grant usage on schema extensions to helixa_worker;
set local role helixa_worker;
select is((select count(*)::int from public.tenants), 0, 'worker without tenant context sees no tenants');
select set_config('app.tenant_id', current_setting('test.a'), true);
select results_eq($$ select slug from public.tenants $$, $$ values ('iso-tenant-a'::text) $$,
  'worker sees only the tenant of its job');
select throws_ok(
  $$ insert into public.audit_logs (tenant_id, actor_type, action)
     values (current_setting('test.b')::uuid, 'worker', 'job.ran') $$,
  '42501', null, 'worker cannot write audit entries for another tenant');
select lives_ok(
  $$ insert into public.audit_logs (tenant_id, actor_type, action)
     values (current_setting('test.a')::uuid, 'worker', 'job.ran') $$,
  'worker can write audit entries for its tenant');

---------------------------------------------------------------------------
-- Audit log is append-only, even for privileged roles
---------------------------------------------------------------------------
reset role;
select throws_ok($$ update public.audit_logs set action = 'x.y' $$, '42501', null, 'audit logs cannot be updated');
select throws_ok($$ delete from public.audit_logs $$, '42501', null, 'audit logs cannot be deleted');
select is((select count(*)::int from public.audit_logs
            where tenant_id = current_setting('test.a')::uuid and action = 'invitation.accepted'),
  1, 'invitation acceptance is audited');

select * from finish();
rollback;
