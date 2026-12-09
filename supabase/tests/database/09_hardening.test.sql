-- Phase 9: append-only bypass only inside purges, retention, data exports
-- (owner only, storage RLS, worker-only builders), workspace deletion (typed
-- confirmation, grace period, cancel, guard, purge keeps invoices), customer
-- erasure (owner/admin), system alerts (staff only, worker sync).
-- Tenant A: owner …01, admin …02, agent …04. Tenant B: owner …09.
-- Platform: admin …a1. Plain user …99.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a9a9a9a9-0000-4000-8000-000000000001', 'a-owner@hard.test', now(), 'authenticated', 'authenticated'),
  ('a9a9a9a9-0000-4000-8000-000000000002', 'a-admin@hard.test', now(), 'authenticated', 'authenticated'),
  ('a9a9a9a9-0000-4000-8000-000000000004', 'a-agent@hard.test', now(), 'authenticated', 'authenticated'),
  ('a9a9a9a9-0000-4000-8000-000000000009', 'b-owner@hard.test', now(), 'authenticated', 'authenticated'),
  ('a9a9a9a9-0000-4000-8000-0000000000a1', 'staff@hard.test', now(), 'authenticated', 'authenticated'),
  ('a9a9a9a9-0000-4000-8000-000000000099', 'nobody@hard.test', now(), 'authenticated', 'authenticated');
insert into public.platform_admins (user_id, role) values ('a9a9a9a9-0000-4000-8000-0000000000a1', 'platform_admin');

insert into public.tenants (id, slug, name) values
  ('b9b9b9b9-0000-4000-8000-000000000001', 'hard-tenant-a', 'Hard A'),
  ('b9b9b9b9-0000-4000-8000-000000000002', 'hard-tenant-b', 'Hard B');
insert into public.tenant_settings (tenant_id) values
  ('b9b9b9b9-0000-4000-8000-000000000001'), ('b9b9b9b9-0000-4000-8000-000000000002');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b9b9b9b9-0000-4000-8000-000000000001', 'a9a9a9a9-0000-4000-8000-000000000001', 'owner'),
  ('b9b9b9b9-0000-4000-8000-000000000001', 'a9a9a9a9-0000-4000-8000-000000000002', 'admin'),
  ('b9b9b9b9-0000-4000-8000-000000000001', 'a9a9a9a9-0000-4000-8000-000000000004', 'agent'),
  ('b9b9b9b9-0000-4000-8000-000000000002', 'a9a9a9a9-0000-4000-8000-000000000009', 'owner');

insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at) values
  ('f9f9f9f9-0000-4000-8000-000000000001', 'b9b9b9b9-0000-4000-8000-000000000001', 'connected', '9901', '990001', now()),
  ('f9f9f9f9-0000-4000-8000-000000000002', 'b9b9b9b9-0000-4000-8000-000000000002', 'connected', '9902', '990002', now());

-- Two customers with conversations in A, one in B.
insert into public.contacts (id, tenant_id, bsuid, wa_id, profile_name, source) values
  ('c9c9c9c9-0000-4000-8000-000000000001', 'b9b9b9b9-0000-4000-8000-000000000001', 'LK.h1', '94770000001', 'Old', 'inbound'),
  ('c9c9c9c9-0000-4000-8000-000000000002', 'b9b9b9b9-0000-4000-8000-000000000001', 'LK.h2', '94770000002', 'New', 'inbound'),
  ('c9c9c9c9-0000-4000-8000-000000000009', 'b9b9b9b9-0000-4000-8000-000000000002', 'LK.h9', '94770000009', 'B', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_message_at, created_at) values
  ('d9d9d9d9-0000-4000-8000-000000000001', 'b9b9b9b9-0000-4000-8000-000000000001', 'f9f9f9f9-0000-4000-8000-000000000001',
   'c9c9c9c9-0000-4000-8000-000000000001', now() - interval '5 months', now() - interval '5 months'),
  ('d9d9d9d9-0000-4000-8000-000000000002', 'b9b9b9b9-0000-4000-8000-000000000001', 'f9f9f9f9-0000-4000-8000-000000000001',
   'c9c9c9c9-0000-4000-8000-000000000002', now(), now()),
  ('d9d9d9d9-0000-4000-8000-000000000009', 'b9b9b9b9-0000-4000-8000-000000000002', 'f9f9f9f9-0000-4000-8000-000000000002',
   'c9c9c9c9-0000-4000-8000-000000000009', now() - interval '5 months', now() - interval '5 months');
insert into public.tenant_invitations (tenant_id, email, role, token_hash, expires_at)
values ('b9b9b9b9-0000-4000-8000-000000000001', 'invitee@hard.test', 'agent', '', now() + interval '7 days');
insert into public.contact_consents (tenant_id, contact_id, purpose, granted, source) values
  ('b9b9b9b9-0000-4000-8000-000000000001', 'c9c9c9c9-0000-4000-8000-000000000001', 'all_messages', false, 'team');

-- Raw webhook payloads: one old, one naming each A customer, one for B.
insert into public.webhook_events (body_sha256, item_index, field, payload, tenant_id, status, received_at) values
  (md5('w-old') || md5('w-old'), 0, 'messages', '{"contacts":[{"user_id":"LK.other"}]}', 'b9b9b9b9-0000-4000-8000-000000000001', 'processed', now() - interval '31 days'),
  (md5('w-h1') || md5('w-h1'), 0, 'messages', '{"contacts":[{"user_id":"LK.h1","wa_id":"94770000001"}]}', 'b9b9b9b9-0000-4000-8000-000000000001', 'processed', now()),
  (md5('w-h2') || md5('w-h2'), 0, 'messages', '{"contacts":[{"user_id":"LK.h2","wa_id":"94770000002"}]}', 'b9b9b9b9-0000-4000-8000-000000000001', 'processed', now()),
  (md5('w-h9') || md5('w-h9'), 0, 'messages', '{"contacts":[{"user_id":"LK.h9"}]}', 'b9b9b9b9-0000-4000-8000-000000000002', 'processed', now());

create function pg_temp.as_user(p_sub text, p_aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

---------------------------------------------------------------------------
-- Append-only tables stay append-only outside a purge
---------------------------------------------------------------------------
select app.audit('b9b9b9b9-0000-4000-8000-000000000001', 'test.event');
select throws_ok($$ delete from public.audit_logs where action = 'test.event' $$, '42501', null,
  'audit logs cannot be deleted directly (even by the owner role)');
select set_config('app.purge', 'on', true);
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000001');
select throws_ok($$ update public.contact_consents set evidence = 'x' $$, '42501', null,
  'setting app.purge does not help a client');
reset role;
select set_config('app.purge', 'off', true);

---------------------------------------------------------------------------
-- Retention
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000002');
select throws_ok($$ select public.set_message_retention('b9b9b9b9-0000-4000-8000-000000000001', 3) $$,
  'HX003', null, 'only the owner sets message retention');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000001');
select throws_ok($$ select public.set_message_retention('b9b9b9b9-0000-4000-8000-000000000001', 2) $$,
  '22023', null, 'retention under 3 months is refused');
select lives_ok($$ select public.set_message_retention('b9b9b9b9-0000-4000-8000-000000000001', 3) $$,
  'the owner sets 3 months');
reset role;
select ok(exists (select 1 from public.audit_logs where action = 'settings.retention_changed'
                   and tenant_id = 'b9b9b9b9-0000-4000-8000-000000000001'), 'the change is audited');

select lives_ok($$ select app.apply_retention() $$, 'retention runs');
select is((select array_agg(id order by id) from public.conversations where tenant_id in
            ('b9b9b9b9-0000-4000-8000-000000000001', 'b9b9b9b9-0000-4000-8000-000000000002')),
  array['d9d9d9d9-0000-4000-8000-000000000002', 'd9d9d9d9-0000-4000-8000-000000000009']::uuid[],
  'only A''s inactive conversation is deleted; B keeps everything (no setting)');
select is((select count(*)::int from public.audit_logs where action = 'test.event'), 1,
  'recent audit logs are kept');
select is(current_setting('app.purge', true), 'off', 'the purge flag is off again afterwards');
select is((select count(*)::int from public.webhook_events where body_sha256 = md5('w-old') || md5('w-old')), 0,
  'raw webhook payloads older than 30 days are deleted');
select is((select count(*)::int from public.webhook_events where body_sha256 in (md5('w-h1') || md5('w-h1'), md5('w-h2') || md5('w-h2'), md5('w-h9') || md5('w-h9'))), 3,
  'recent payloads are kept');

---------------------------------------------------------------------------
-- Data exports
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000002');
select throws_ok($$ select public.request_data_export('b9b9b9b9-0000-4000-8000-000000000001') $$,
  'HX003', null, 'admins cannot export (owner only)');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000009');
select throws_ok($$ select public.request_data_export('b9b9b9b9-0000-4000-8000-000000000001') $$,
  'HX003', null, 'another workspace''s owner cannot export');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000001');
select lives_ok($$ select public.request_data_export('b9b9b9b9-0000-4000-8000-000000000001') $$,
  'the owner requests an export');
select throws_ok($$ select public.request_data_export('b9b9b9b9-0000-4000-8000-000000000001') $$,
  'HX035', null, 'one export at a time');
select is((select count(*)::int from public.data_exports), 1, 'the owner sees their export');
select throws_ok($$ select app.start_export(gen_random_uuid()) $$, '42501', null,
  'clients cannot run the worker''s export functions');
select throws_ok($$ insert into public.data_exports (tenant_id) values ('b9b9b9b9-0000-4000-8000-000000000001') $$,
  '42501', null, 'clients cannot write export rows');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000002');
select is((select count(*)::int from public.data_exports), 0, 'admins do not see exports');
reset role;

-- Worker builds it.
grant usage on schema extensions to helixa_worker;
grant execute on all functions in schema extensions to helixa_worker;
set local role helixa_worker;
select throws_ok($$ select * from app.export_page(
    (select id from public.data_exports limit 1), 'members', null, 10) $$,
  '42501', null, 'pages can only be read while the export is running');
reset role;
create temp table t_export as select id from public.data_exports where tenant_id = 'b9b9b9b9-0000-4000-8000-000000000001';
grant select on t_export to helixa_worker, authenticated;
set local role helixa_worker;
select is(app.start_export((select id from t_export)), 'b9b9b9b9-0000-4000-8000-000000000001'::uuid,
  'the worker claims the export');
select is(app.start_export((select id from t_export)), null, 'and only once');
select is((select count(*)::int from app.export_page((select id from t_export), 'contacts', null, 100)), 2,
  'contacts of this workspace only');
select is((select count(*)::int from app.export_page((select id from t_export), 'members', null, 2)), 2,
  'pages respect the limit');
select is((select count(*)::int from app.export_page((select id from t_export), 'members',
            (select key from app.export_page((select id from t_export), 'members', null, 2) order by key desc limit 1), 10)), 1,
  'keyset pagination continues after the last key');
select ok(not ((select data from app.export_page((select id from t_export), 'invitations', null, 1)) ? 'token_hash'),
  'no token hashes in exports');
select throws_ok($$ select * from app.export_page((select id from t_export), 'encrypted_credentials', null, 1) $$,
  '22023', null, 'credentials are not an export section');
select throws_ok($$ select app.finish_export((select id from t_export),
    'tenant/b9b9b9b9-0000-4000-8000-000000000002/exports/x.json.gz', 1, '{}', null) $$,
  '22023', null, 'the file must be in this workspace''s folder');
select lives_ok($$ select app.finish_export((select id from t_export),
    'tenant/b9b9b9b9-0000-4000-8000-000000000001/exports/' || (select id from t_export) || '.json.gz',
    123, '{"contacts": 2}', null) $$, 'the worker finishes the export');
reset role;
select is((select status || '/' || (expires_at > now() + interval '6 days')::text from public.data_exports
            where id = (select id from t_export)), 'ready/true', 'ready for 7 days');

-- Storage: only the owner can read export files.
insert into storage.objects (bucket_id, name, owner)
values ('exports', 'tenant/b9b9b9b9-0000-4000-8000-000000000001/exports/' || (select id from t_export) || '.json.gz', null);
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000001');
select is((select count(*)::int from storage.objects where bucket_id = 'exports'), 1, 'the owner can read the file');
select is(public.record_export_download((select id from t_export)),
  'tenant/b9b9b9b9-0000-4000-8000-000000000001/exports/' || (select id from t_export) || '.json.gz',
  'download is recorded and returns the path');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000002');
select is((select count(*)::int from storage.objects where bucket_id = 'exports'), 0, 'admins cannot');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000009');
select is((select count(*)::int from storage.objects where bucket_id = 'exports'), 0, 'other workspaces cannot');
select throws_ok($$ select public.record_export_download((select id from t_export)) $$, 'HX003', null,
  'and cannot record a download');
reset role;
select is((select count(*)::int from public.audit_logs where tenant_id = 'b9b9b9b9-0000-4000-8000-000000000001'
            and action in ('data_export.requested', 'data_export.ready', 'data_export.downloaded')), 3,
  'request, completion and download are audited');

---------------------------------------------------------------------------
-- Customer erasure
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000004');
select throws_ok($$ select public.erase_contact('b9b9b9b9-0000-4000-8000-000000000001', 'c9c9c9c9-0000-4000-8000-000000000002') $$,
  'HX003', null, 'agents cannot erase customers');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000001');
select throws_ok($$ select public.erase_contact('b9b9b9b9-0000-4000-8000-000000000001', 'c9c9c9c9-0000-4000-8000-000000000009') $$,
  'HX007', null, 'another workspace''s customer is not found');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000002');
select lives_ok($$ select public.erase_contact('b9b9b9b9-0000-4000-8000-000000000001', 'c9c9c9c9-0000-4000-8000-000000000001') $$,
  'an admin erases a customer (with consent records)');
reset role;
select is((select count(*)::int from public.contacts where id = 'c9c9c9c9-0000-4000-8000-000000000001'), 0, 'the customer is gone');
select is((select count(*)::int from public.contact_consents where contact_id = 'c9c9c9c9-0000-4000-8000-000000000001'), 0,
  'with their consent records');
select is((select count(*)::int from public.webhook_events where body_sha256 = md5('w-h1') || md5('w-h1')), 0,
  'and the raw webhook payloads that name them');
select is((select count(*)::int from public.webhook_events where body_sha256 = md5('w-h2') || md5('w-h2')), 1,
  'other customers'' payloads stay');
select is((select metadata from public.audit_logs where action = 'contact.erased'
            and tenant_id = 'b9b9b9b9-0000-4000-8000-000000000001'), '{}'::jsonb,
  'the audit row holds no personal data');

---------------------------------------------------------------------------
-- Workspace deletion
---------------------------------------------------------------------------
insert into public.billing_invoices (id, tenant_id, number, amount_minor, currency, description, period_start, period_end, due_at)
values ('e9e9e9e9-0000-4000-8000-000000000001', 'b9b9b9b9-0000-4000-8000-000000000002', 'HX-2026-990001',
        100000, 'LKR', 'B month', now(), now() + interval '1 month', now() + interval '7 days');
select is((select bill_to_name from public.billing_invoices where id = 'e9e9e9e9-0000-4000-8000-000000000001'),
  'Hard B', 'invoices keep the customer''s name');

set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000001');
select throws_ok($$ select public.request_workspace_deletion('b9b9b9b9-0000-4000-8000-000000000002', 'hard-tenant-b') $$,
  'HX003', null, 'only the workspace''s own owner can request deletion');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000009');
select throws_ok($$ select public.request_workspace_deletion('b9b9b9b9-0000-4000-8000-000000000002', 'Hard B') $$,
  'HX036', null, 'the address must be typed exactly');
select lives_ok($$ select public.request_workspace_deletion('b9b9b9b9-0000-4000-8000-000000000002', 'hard-tenant-b') $$,
  'the owner requests deletion');
select throws_ok($$ select public.request_workspace_deletion('b9b9b9b9-0000-4000-8000-000000000002', 'hard-tenant-b') $$,
  'HX034', null, 'not twice');
reset role;
select is((select status::text from public.tenants where id = 'b9b9b9b9-0000-4000-8000-000000000002'), 'suspended',
  'the workspace is suspended at once');
select is(app.service_state('b9b9b9b9-0000-4000-8000-000000000002'), 'suspended', 'nothing is sent');
select throws_ok($$ update public.tenants set status = 'active' where id = 'b9b9b9b9-0000-4000-8000-000000000002' $$,
  'HX034', null, 'it cannot be reactivated while deletion is scheduled');

set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-0000000000a1', 'aal1');
select throws_ok($$ select public.cancel_workspace_deletion('b9b9b9b9-0000-4000-8000-000000000002') $$,
  'HX003', null, 'platform admins need two-step verification to cancel');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-0000000000a1', 'aal2');
select lives_ok($$ select public.cancel_workspace_deletion('b9b9b9b9-0000-4000-8000-000000000002') $$,
  'a verified platform admin can cancel it');
reset role;
select is((select status::text || '/' || coalesce(deletion_scheduled_for::text, 'none') from public.tenants
            where id = 'b9b9b9b9-0000-4000-8000-000000000002'), 'active/none', 'the workspace is active again');
select ok(exists (select 1 from public.audit_logs where action = 'tenant.deletion_canceled'
                   and actor_type = 'platform_admin'), 'the staff cancellation is audited as staff');

set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000009');
select lives_ok($$ select public.request_workspace_deletion('b9b9b9b9-0000-4000-8000-000000000002', 'hard-tenant-b') $$,
  'requested again');
reset role;

set local role helixa_worker;
select is(app.purge_tenant('b9b9b9b9-0000-4000-8000-000000000002'), false, 'not purged before the grace period ends');
select throws_ok($$ select * from app.tenant_storage_objects('b9b9b9b9-0000-4000-8000-000000000002') $$,
  '42501', null, 'files are not listed before the grace period ends');
reset role;
update public.tenants set deletion_scheduled_for = now() - interval '1 minute'
 where id = 'b9b9b9b9-0000-4000-8000-000000000002';
set local role helixa_worker;
select is((select array_agg(tenant_id) from app.tenant_deletions_due()
            where tenant_id = 'b9b9b9b9-0000-4000-8000-000000000002'),
  array['b9b9b9b9-0000-4000-8000-000000000002']::uuid[], 'due after the grace period');
select is(app.purge_tenant('b9b9b9b9-0000-4000-8000-000000000002'), true, 'the worker purges it');
reset role;
select is((select count(*)::int from public.tenants where id = 'b9b9b9b9-0000-4000-8000-000000000002'), 0, 'workspace gone');
select is((select count(*)::int from public.contacts where tenant_id = 'b9b9b9b9-0000-4000-8000-000000000002'), 0, 'its data gone');
select is((select count(*)::int from public.webhook_events where body_sha256 = md5('w-h9') || md5('w-h9')), 0,
  'its raw webhook payloads are deleted, not left unlinked');
select is((select coalesce(tenant_id::text, 'unlinked') || '/' || bill_to_name from public.billing_invoices
            where id = 'e9e9e9e9-0000-4000-8000-000000000001'), 'unlinked/Hard B', 'its invoice is kept, unlinked');
select ok(exists (select 1 from public.audit_logs where action = 'tenant.purged'
                   and tenant_id = 'b9b9b9b9-0000-4000-8000-000000000002'), 'the purge is audited');
select ok(exists (select 1 from public.audit_logs where action = 'tenant.deletion_requested'
                   and tenant_id = 'b9b9b9b9-0000-4000-8000-000000000002'), 'its earlier audit trail is kept');

---------------------------------------------------------------------------
-- System alerts
---------------------------------------------------------------------------
set local role helixa_worker;
select is((select count(*)::int from app.sync_alerts('[{"key":"test.alert","severity":"warning","message":"Test"}]')
            where change = 'opened'), 1, 'a new alert opens');
select is((select count(*)::int from app.sync_alerts('[{"key":"test.alert","severity":"warning","message":"Test"}]')), 0,
  'the same alert does not open twice');
select ok((app.ops_signals() ? 'outbound_stuck'), 'the worker reads the signals');
reset role;
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-000000000001');
select is((select count(*)::int from public.system_alerts), 0, 'workspace users cannot see alerts');
select throws_ok($$ select app.ops_signals() $$, '42501', null, 'or read the signals');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-0000000000a1', 'aal1');
select is((select count(*)::int from public.system_alerts), 0, 'staff without two-step verification cannot');
select is((select count(*)::int from public.tenants where id = 'b9b9b9b9-0000-4000-8000-000000000001'), 0,
  'or see workspaces they are not members of');
select pg_temp.as_user('a9a9a9a9-0000-4000-8000-0000000000a1', 'aal2');
select ok((select count(*)::int from public.system_alerts where key = 'test.alert') = 1, 'verified staff can');
select is((select count(*)::int from public.tenants where id = 'b9b9b9b9-0000-4000-8000-000000000001'), 1,
  'verified staff see workspaces (for scheduled deletions)');
reset role;
set local role helixa_worker;
select is((select change from app.sync_alerts('[]') where key = 'test.alert'), 'resolved',
  'it resolves when no longer reported');
reset role;

---------------------------------------------------------------------------
-- Worker-only functions stay worker-only
---------------------------------------------------------------------------
select ok(not bool_or(has_function_privilege(r, f, 'execute')),
  'users cannot run worker lifecycle functions')
  from unnest(array['anon', 'authenticated']) r,
       unnest(array['app.apply_retention(integer)', 'app.purge_tenant(uuid)', 'app.tenant_storage_objects(uuid)',
                    'app.export_page(uuid,text,uuid,integer)', 'app.sync_alerts(jsonb)',
                    'app.credentials_to_reencrypt(integer,integer)']) f;
select ok(has_function_privilege('helixa_worker', 'app.credentials_to_reencrypt(integer,integer)', 'execute'),
  'the worker lists credentials to re-encrypt after a key rotation');

select * from finish();
rollback;
