-- Optional Baileys provider: operator switch, versioned consent, owner/admin
-- only, no silent switch from a Cloud API connection, pilot cap, RLS on the
-- new tables, worker tenant binding, secret destruction on disconnect,
-- automation off by default, no follow-ups, and Cloud sweeper isolation.
-- Tenant A (Cloud API connected): owner …01. Tenant C (Baileys): owner …03,
-- admin …04, agent …05. Tenant D: owner …06.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a0a0a0a0-0000-4000-8000-000000000001', 'a-owner@bly.test', now(), 'authenticated', 'authenticated'),
  ('a0a0a0a0-0000-4000-8000-000000000003', 'c-owner@bly.test', now(), 'authenticated', 'authenticated'),
  ('a0a0a0a0-0000-4000-8000-000000000004', 'c-admin@bly.test', now(), 'authenticated', 'authenticated'),
  ('a0a0a0a0-0000-4000-8000-000000000005', 'c-agent@bly.test', now(), 'authenticated', 'authenticated'),
  ('a0a0a0a0-0000-4000-8000-000000000006', 'd-owner@bly.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b0b0b0b0-0000-4000-8000-00000000000a', 'bly-tenant-a', 'Bly A'),
  ('b0b0b0b0-0000-4000-8000-00000000000c', 'bly-tenant-c', 'Bly C'),
  ('b0b0b0b0-0000-4000-8000-00000000000d', 'bly-tenant-d', 'Bly D');
insert into public.tenant_settings (tenant_id) values
  ('b0b0b0b0-0000-4000-8000-00000000000a'), ('b0b0b0b0-0000-4000-8000-00000000000c'),
  ('b0b0b0b0-0000-4000-8000-00000000000d');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b0b0b0b0-0000-4000-8000-00000000000a', 'a0a0a0a0-0000-4000-8000-000000000001', 'owner'),
  ('b0b0b0b0-0000-4000-8000-00000000000c', 'a0a0a0a0-0000-4000-8000-000000000003', 'owner'),
  ('b0b0b0b0-0000-4000-8000-00000000000c', 'a0a0a0a0-0000-4000-8000-000000000004', 'admin'),
  ('b0b0b0b0-0000-4000-8000-00000000000c', 'a0a0a0a0-0000-4000-8000-000000000005', 'agent'),
  ('b0b0b0b0-0000-4000-8000-00000000000d', 'a0a0a0a0-0000-4000-8000-000000000006', 'owner');

-- Tenant A: an existing Official Cloud API connection (no provider given).
insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at) values
  ('c0c0c0c0-0000-4000-8000-00000000000a', 'b0b0b0b0-0000-4000-8000-00000000000a', 'connected', '7701', '770001', now());

---------------------------------------------------------------------------
-- Schema: Cloud rows unchanged, Baileys rows isolated
---------------------------------------------------------------------------
select is((select provider from public.whatsapp_connections where id = 'c0c0c0c0-0000-4000-8000-00000000000a'),
  'cloud_api', 'existing connections default to the Official Cloud API');
select is((select automation_enabled from public.whatsapp_connections where id = 'c0c0c0c0-0000-4000-8000-00000000000a'),
  false, 'the Baileys automation switch is off on Cloud rows');
select throws_ok(
  $$ insert into public.whatsapp_connections (tenant_id, status) values ('b0b0b0b0-0000-4000-8000-00000000000d', 'onboarding') $$,
  '23514', null, 'a Cloud API row still needs its Meta IDs');
select throws_ok(
  $$ update public.whatsapp_connections set automation_enabled = true where id = 'c0c0c0c0-0000-4000-8000-00000000000a' $$,
  '23514', null, 'automation_enabled cannot be set on a Cloud API row');
select throws_ok(
  $$ update public.whatsapp_connections set baileys_state = 'connected' where id = 'c0c0c0c0-0000-4000-8000-00000000000a' $$,
  '23514', null, 'Cloud rows carry no Baileys state');
select is(app.baileys_status_for('qr_ready')::text, 'onboarding', 'qr_ready maps to onboarding');
select is(app.baileys_status_for('reconnecting')::text, 'connected', 'reconnecting maps to connected');
select is(app.baileys_status_for('connection_lost')::text, 'action_required', 'connection_lost needs action');
select is(app.baileys_status_for('logged_out')::text, 'disconnected', 'logged_out is disconnected');

---------------------------------------------------------------------------
-- Operator switch is off by default
---------------------------------------------------------------------------
select is((select enabled from app.baileys_settings), false, 'Baileys is off by default');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', '2026-12-1', true, true) $$,
  'HX038', null, 'cannot start while the operator switch is off');
select throws_ok($$ select * from app.baileys_settings $$, '42501', null, 'users cannot read or change the operator switch');
reset role;
update app.baileys_settings set enabled = true, pilot_limit = 2;

---------------------------------------------------------------------------
-- Consent and roles
---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000005","role":"authenticated"}', true);
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', '2026-12-1', true, true) $$,
  'HX003', null, 'agents cannot start an unofficial connection');
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000006","role":"authenticated"}', true);
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', '2026-12-1', true, true) $$,
  'HX003', null, 'another workspace''s owner cannot start one here');
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', '2026-12-1', true, false) $$,
  'HX039', null, 'the ban-risk statement must be ticked');
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', '2026-12-1', false, true) $$,
  'HX039', null, 'the ownership statement must be ticked');
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', null, true, true) $$,
  'HX039', null, 'a disclosure version is required');
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', 'v1; drop', true, true) $$,
  'HX039', null, 'the disclosure version is validated');
select is((select count(*)::int from public.whatsapp_connection_consents), 0, 'refused starts record no consent');

-- A Cloud API connection is never switched silently.
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000a', '2026-12-1', true, true) $$,
  'HX040', null, 'a workspace with a Cloud API connection must disconnect it first');
select is((select status::text from public.whatsapp_connections where id = 'c0c0c0c0-0000-4000-8000-00000000000a'),
  'connected', 'the Cloud API connection is untouched');

select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000003","role":"authenticated"}', true);
select set_config('test.b1',
  public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', '2026-12-1', true, true)::text, true);
select ok(current_setting('test.b1') <> '', 'an owner who ticks both statements can start');
select results_eq(
  $$ select provider, status::text, baileys_state, automation_enabled, phone_number_id is null
       from public.whatsapp_connections where id = current_setting('test.b1')::uuid $$,
  $$ values ('baileys', 'onboarding', 'initializing', true, true) $$,
  'the new row is a Baileys row, onboarding, automated replies on by default, no Meta IDs');
select results_eq(
  $$ select k.disclosure_version, k.ownership_confirmed, k.risk_acknowledged, k.user_id
       from public.whatsapp_connection_consents k
       join public.whatsapp_connections c on c.consent_id = k.id
      where c.id = current_setting('test.b1')::uuid $$,
  $$ values ('2026-12-1'::text, true, true, 'a0a0a0a0-0000-4000-8000-000000000003'::uuid) $$,
  'the versioned consent is recorded and linked');
select throws_ok(
  $$ insert into public.whatsapp_connection_consents (tenant_id, provider, disclosure_version, ownership_confirmed, risk_acknowledged)
     values ('b0b0b0b0-0000-4000-8000-00000000000c', 'baileys', 'x', true, true) $$,
  '42501', null, 'consent can only be recorded through the RPC');
select throws_ok($$ update public.whatsapp_connection_consents set disclosure_version = 'x' $$,
  '42501', null, 'consent records cannot be edited');
select throws_ok($$ select * from public.baileys_auth_keys $$, '42501', null, 'users cannot read session keys');
select ok((select count(*) from public.whatsapp_connection_events) > 0, 'the owner sees lifecycle events');

-- Retrying replaces an unfinished Baileys attempt.
select set_config('test.b2',
  public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000c', '2026-12-1', true, true)::text, true);
select is((select status::text || '/' || status_reason from public.whatsapp_connections where id = current_setting('test.b1')::uuid),
  'disconnected/SUPERSEDED', 'a retry supersedes the unfinished attempt');
select is((select count(*)::int from public.whatsapp_connection_consents where tenant_id = 'b0b0b0b0-0000-4000-8000-00000000000c'),
  2, 'every attempt has its own consent record');

-- Role-scoped visibility.
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is((select count(*)::int from public.whatsapp_connection_consents), 0, 'agents do not see consent records');
select is((select count(*)::int from public.whatsapp_connection_events), 0, 'agents do not see lifecycle events');
select throws_ok($$ select public.set_baileys_automation('b0b0b0b0-0000-4000-8000-00000000000c', true) $$,
  'HX003', null, 'agents cannot switch automation on');
select throws_ok($$ select public.disconnect_baileys('b0b0b0b0-0000-4000-8000-00000000000c') $$,
  'HX003', null, 'agents cannot disconnect');
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.whatsapp_connection_consents), 0, 'other workspaces see no consent records');
select is((select count(*)::int from public.whatsapp_connection_events), 0, 'other workspaces see no lifecycle events');
select throws_ok($$ select public.disconnect_baileys('b0b0b0b0-0000-4000-8000-00000000000c') $$,
  'HX003', null, 'another workspace cannot disconnect it');

-- Pilot cap (limit 2 here: C uses one; D takes the second; a third is refused).
reset role;
insert into public.tenants (id, slug, name) values ('b0b0b0b0-0000-4000-8000-00000000000e', 'bly-tenant-e', 'Bly E');
insert into public.tenant_settings (tenant_id) values ('b0b0b0b0-0000-4000-8000-00000000000e');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b0b0b0b0-0000-4000-8000-00000000000e', 'a0a0a0a0-0000-4000-8000-000000000006', 'owner');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000006","role":"authenticated"}', true);
select lives_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000d', '2026-12-1', true, true) $$,
  'a second pilot workspace can start');
select throws_ok($$ select public.start_baileys_connection('b0b0b0b0-0000-4000-8000-00000000000e', '2026-12-1', true, true) $$,
  'HX041', null, 'the pilot cap is enforced across workspaces');

---------------------------------------------------------------------------
-- Worker: tenant binding, state changes, secrets
---------------------------------------------------------------------------
reset role;
set local role helixa_worker;
select set_config('app.tenant_id', 'b0b0b0b0-0000-4000-8000-00000000000c', true);
insert into public.encrypted_credentials (tenant_id, connection_id, kind, ciphertext, key_version)
values ('b0b0b0b0-0000-4000-8000-00000000000c', current_setting('test.b2')::uuid, 'baileys_session', 'hx1.1.fixture', 1);
insert into public.baileys_auth_keys (tenant_id, connection_id, category, key_id, ciphertext, key_version) values
  ('b0b0b0b0-0000-4000-8000-00000000000c', current_setting('test.b2')::uuid, 'pre-key', '1', 'hx1.1.fixture', 1),
  ('b0b0b0b0-0000-4000-8000-00000000000c', current_setting('test.b2')::uuid, 'session', 'x.0', 'hx1.1.fixture', 1);
select throws_ok(
  $$ insert into public.baileys_auth_keys (tenant_id, connection_id, category, key_id, ciphertext, key_version)
     values ('b0b0b0b0-0000-4000-8000-00000000000c', current_setting('test.b2')::uuid, 'pre-key', '2', 'plaintext', 1) $$,
  '23514', null, 'session keys must be stored encrypted');
select throws_ok(
  $$ insert into public.baileys_auth_keys (tenant_id, connection_id, category, key_id, ciphertext, key_version)
     values ('b0b0b0b0-0000-4000-8000-00000000000d', current_setting('test.b2')::uuid, 'pre-key', '3', 'hx1.1.x', 1) $$,
  '42501', null, 'the worker cannot write keys into another workspace');
select is(app.baileys_set_state(current_setting('test.b2')::uuid, 'qr_ready', null), true, 'worker records qr_ready');
select is(app.baileys_set_state(current_setting('test.b2')::uuid, 'qr_ready', null), false, 'repeated states are ignored');
select is(app.baileys_set_state(current_setting('test.b2')::uuid, 'connected', 'LINKED', '94770000123'), true,
  'worker records the link');
select results_eq(
  $$ select status::text, baileys_state, baileys_phone, connected_at is not null
       from public.whatsapp_connections where id = current_setting('test.b2')::uuid $$,
  $$ values ('connected', 'connected', '94770000123', true) $$, 'the link shows as connected');
select throws_ok($$ select app.baileys_set_state(current_setting('test.b2')::uuid, 'banned_lol', null) $$,
  '22023', null, 'unknown states are refused');

select set_config('app.tenant_id', 'b0b0b0b0-0000-4000-8000-00000000000d', true);
select is((select count(*)::int from public.baileys_auth_keys), 0, 'the worker sees no keys of another workspace');
select is(app.baileys_set_state(current_setting('test.b2')::uuid, 'failed', 'X'), false,
  'the worker cannot change another workspace''s connection');
reset role;
set local role helixa_worker;
select ok((select count(*) from app.baileys_live_connections()) >= 2, 'the service can list live Baileys links');

---------------------------------------------------------------------------
-- Automation switched off by the owner; no follow-ups
---------------------------------------------------------------------------
reset role;
update public.whatsapp_connections set automation_enabled = false where id = current_setting('test.b2')::uuid;
insert into public.contacts (id, tenant_id, wa_lid, profile_name, source) values
  ('d0d0d0d0-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-00000000000c', '123456789012345', 'Lid only', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('e0e0e0e0-0000-4000-8000-000000000001', 'b0b0b0b0-0000-4000-8000-00000000000c', current_setting('test.b2')::uuid,
   'd0d0d0d0-0000-4000-8000-000000000001', now());
select throws_ok(
  $$ insert into public.contacts (tenant_id, source) values ('b0b0b0b0-0000-4000-8000-00000000000c', 'inbound') $$,
  '23514', null, 'a contact still needs at least one identity');

set local role helixa_worker;
select set_config('app.tenant_id', 'b0b0b0b0-0000-4000-8000-00000000000c', true);
select is(app.automation_message('e0e0e0e0-0000-4000-8000-000000000001', 'Welcome!', 'welcome'), null,
  'no automated welcome while Baileys automation is off');
select isnt(app.automation_message('e0e0e0e0-0000-4000-8000-000000000001', 'You are unsubscribed.', 'opt_out_confirmation'),
  null, 'an opt-out confirmation still answers the customer''s STOP');

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is(public.set_baileys_automation('b0b0b0b0-0000-4000-8000-00000000000c', true), true, 'an admin can switch automation on');
reset role;
set local role helixa_worker;
select set_config('app.tenant_id', 'b0b0b0b0-0000-4000-8000-00000000000c', true);
select isnt(app.automation_message('e0e0e0e0-0000-4000-8000-000000000001', 'Welcome!', 'welcome'), null,
  'automated replies are allowed once switched on');
select is(app.baileys_pause_automation(current_setting('test.b2')::uuid, 'ERROR_SPIKE'), true, 'the worker can auto-pause');
select is((select automation_enabled from public.whatsapp_connections where id = current_setting('test.b2')::uuid), false,
  'auto-pause switches automation off');
select ok(exists (select 1 from public.whatsapp_connection_events where kind = 'auto_paused' and reason = 'ERROR_SPIKE'),
  'the auto-pause is recorded');

reset role;
select throws_ok(
  $$ insert into public.scheduled_messages (tenant_id, conversation_id, contact_id, kind, body, send_at, request_key)
     values ('b0b0b0b0-0000-4000-8000-00000000000c', 'e0e0e0e0-0000-4000-8000-000000000001',
             'd0d0d0d0-0000-4000-8000-000000000001', 'text', 'later', now() + interval '1 hour', 'baileys-0001') $$,
  'HX042', null, 'follow-ups are never scheduled over Baileys');

---------------------------------------------------------------------------
-- Cloud sweeper ignores Baileys rows
---------------------------------------------------------------------------
update public.whatsapp_connections set created_at = now() - interval '2 hours'
 where tenant_id = 'b0b0b0b0-0000-4000-8000-00000000000d' and provider = 'baileys' and status <> 'disconnected';
set local role helixa_worker;
select is((select count(*)::int from app.worker_due_work() w
            join public.whatsapp_connections c on c.id = w.ref_id where w.kind = 'stale_signup' and c.provider = 'baileys'),
  0, 'an unscanned QR is not treated as a stale Cloud signup');
select is((select count(*)::int from app.credentials_to_reencrypt(2, 100) r
            join public.encrypted_credentials k on k.id = r.credential_id where k.kind = 'baileys_session'),
  0, 'Cloud token rotation skips Baileys secrets');
select set_config('app.tenant_id', '', true);
select ok((select count(*) from app.baileys_secrets_to_reencrypt(2)) >= 1, 'Baileys secrets have their own rotation list');

---------------------------------------------------------------------------
-- Disconnect destroys the secrets at once; no revival afterwards
---------------------------------------------------------------------------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0a0a0a0-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is(public.disconnect_baileys('b0b0b0b0-0000-4000-8000-00000000000c'), current_setting('test.b2')::uuid,
  'the owner can disconnect');
reset role;
select is((select count(*)::int from public.baileys_auth_keys where connection_id = current_setting('test.b2')::uuid), 0,
  'session keys are deleted on disconnect');
select results_eq(
  $$ select ciphertext is null, revoked_at is not null from public.encrypted_credentials
      where connection_id = current_setting('test.b2')::uuid and kind = 'baileys_session' $$,
  $$ values (true, true) $$, 'the session credential is destroyed on disconnect');
select results_eq(
  $$ select status::text, baileys_state, automation_enabled from public.whatsapp_connections
      where id = current_setting('test.b2')::uuid $$,
  $$ values ('disconnected', 'disconnecting', false) $$, 'the row waits for the device logout');
set local role helixa_worker;
select set_config('app.tenant_id', 'b0b0b0b0-0000-4000-8000-00000000000c', true);
select is(app.baileys_set_state(current_setting('test.b2')::uuid, 'connected', null), false,
  'a disconnected link is never revived');
select is(app.baileys_set_state(current_setting('test.b2')::uuid, 'logged_out', 'LOGGED_OUT'), true,
  'the device logout is recorded');
select is(app.baileys_set_state(current_setting('test.b2')::uuid, 'disconnected', null), false,
  'and only once');

-- Any path that disconnects a Baileys row (e.g. a Cloud signup superseding it) destroys its secrets.
reset role;
insert into public.baileys_auth_keys (tenant_id, connection_id, category, key_id, ciphertext, key_version)
select tenant_id, id, 'pre-key', '9', 'hx1.1.fixture', 1 from public.whatsapp_connections
 where tenant_id = 'b0b0b0b0-0000-4000-8000-00000000000d' and provider = 'baileys' and status <> 'disconnected';
update public.whatsapp_connections set status = 'disconnected', status_reason = 'SUPERSEDED'
 where tenant_id = 'b0b0b0b0-0000-4000-8000-00000000000d' and provider = 'baileys' and status <> 'disconnected';
select is((select count(*)::int from public.baileys_auth_keys where tenant_id = 'b0b0b0b0-0000-4000-8000-00000000000d'), 0,
  'superseding a Baileys row also deletes its keys');

---------------------------------------------------------------------------
-- Privileges
---------------------------------------------------------------------------
select ok(not has_function_privilege('authenticated', 'app.baileys_set_state(uuid,text,text,text)', 'execute'),
  'users cannot set Baileys states');
select ok(not has_function_privilege('anon', 'public.start_baileys_connection(uuid,text,boolean,boolean)', 'execute'),
  'anonymous callers cannot start a link');
select ok(not has_table_privilege('authenticated', 'public.baileys_auth_keys', 'select'), 'no user access to session keys');
select ok(not has_table_privilege('helixa_worker', 'app.baileys_settings', 'update'),
  'the worker cannot turn the pilot on');

select * from finish();
rollback;
