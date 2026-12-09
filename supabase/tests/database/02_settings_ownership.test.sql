-- Phase 2: settings editing and ownership transfer (authorization, validation, audit).
-- Tenant S: OW owner (…0001), AD admin (…0002), AG agent (…0003). Tenant X: XO owner.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 's-owner@set.test', now(), 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-4000-8000-000000000002', 's-admin@set.test', now(), 'authenticated', 'authenticated'),
  ('aaaaaaaa-0000-4000-8000-000000000003', 's-agent@set.test', now(), 'authenticated', 'authenticated'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'x-owner@set.test', now(), 'authenticated', 'authenticated');

insert into public.tenants (id, slug, name) values
  ('cccccccc-0000-4000-8000-000000000001', 'set-tenant-s', 'Tenant S'),
  ('cccccccc-0000-4000-8000-000000000002', 'set-tenant-x', 'Tenant X');
insert into public.tenant_settings (tenant_id) values
  ('cccccccc-0000-4000-8000-000000000001'),
  ('cccccccc-0000-4000-8000-000000000002');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'owner'),
  ('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'admin'),
  ('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000003', 'agent'),
  ('cccccccc-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000001', 'owner');

set local role authenticated;

---------------------------------------------------------------------------
-- update_tenant_settings
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok(
  $$ select public.update_tenant_settings('cccccccc-0000-4000-8000-000000000001', 'Hacked', 'Asia/Colombo', 'en', true) $$,
  'HX003', null, 'agent cannot edit settings');

select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok(
  $$ select public.update_tenant_settings('cccccccc-0000-4000-8000-000000000001', 'Hacked', 'Asia/Colombo', 'en', true) $$,
  'HX003', null, 'owner of another tenant cannot edit settings');

select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok(
  $$ select public.update_tenant_settings('cccccccc-0000-4000-8000-000000000001', 'Tenant S', 'Mars/Olympus', 'en', true) $$,
  '22023', null, 'invalid time zone is rejected');
select throws_ok(
  $$ select public.update_tenant_settings('cccccccc-0000-4000-8000-000000000001', 'Tenant S', 'Asia/Colombo', 'fr', true) $$,
  '22023', null, 'unsupported language is rejected');
select throws_ok(
  $$ select public.update_tenant_settings('cccccccc-0000-4000-8000-000000000001', 'X', 'Asia/Colombo', 'en', true) $$,
  '22023', null, 'too-short name is rejected');

select is(
  (public.update_tenant_settings('cccccccc-0000-4000-8000-000000000001', 'Tenant S', 'Asia/Colombo', 'en', true)) ->> 'changed',
  'false', 'saving unchanged values is a no-op');

select is(
  (public.update_tenant_settings('cccccccc-0000-4000-8000-000000000001', '  Tenant S Renamed ', 'Asia/Dubai', 'si', false)) ->> 'changed',
  'true', 'admin can update settings');
select is((select name from public.tenants where id = 'cccccccc-0000-4000-8000-000000000001'),
  'Tenant S Renamed', 'name is trimmed and saved');
select results_eq(
  $$ select timezone, default_language, echo_handover_enabled from public.tenant_settings
     where tenant_id = 'cccccccc-0000-4000-8000-000000000001' $$,
  $$ values ('Asia/Dubai'::text, 'si'::text, false) $$,
  'settings are saved');

reset role;
select is(
  (select count(*)::int from public.audit_logs
    where tenant_id = 'cccccccc-0000-4000-8000-000000000001' and action = 'settings.updated'),
  1, 'only the real change is audited (no entry for the no-op)');
select is(
  (select metadata #>> '{changes,timezone,to}' from public.audit_logs
    where tenant_id = 'cccccccc-0000-4000-8000-000000000001' and action = 'settings.updated'),
  'Asia/Dubai', 'audit entry records the field diff');

update public.tenants set status = 'suspended' where id = 'cccccccc-0000-4000-8000-000000000002';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok(
  $$ select public.update_tenant_settings('cccccccc-0000-4000-8000-000000000002', 'Tenant X', 'Asia/Colombo', 'en', true) $$,
  'HX011', null, 'suspended workspaces cannot change settings');

---------------------------------------------------------------------------
-- transfer_ownership
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok(
  $$ select public.transfer_ownership('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000003') $$,
  'HX003', null, 'admin cannot transfer ownership');

select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok(
  $$ select public.transfer_ownership('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001') $$,
  'HX008', null, 'cannot transfer ownership to yourself');
select throws_ok(
  $$ select public.transfer_ownership('cccccccc-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001') $$,
  'HX007', null, 'cannot transfer ownership to a non-member');
select lives_ok(
  $$ select public.transfer_ownership('cccccccc-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000003') $$,
  'owner can transfer ownership to a member');

select is(app.member_role('cccccccc-0000-4000-8000-000000000001')::text, 'admin', 'previous owner becomes admin');
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is(app.member_role('cccccccc-0000-4000-8000-000000000001')::text, 'owner', 'new owner has the owner role');

reset role;
select is(
  (select count(*)::int from public.audit_logs
    where tenant_id = 'cccccccc-0000-4000-8000-000000000001' and action = 'ownership.transferred'),
  1, 'ownership transfer is audited');

select * from finish();
rollback;
