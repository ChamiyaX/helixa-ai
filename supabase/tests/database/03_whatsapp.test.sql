-- Phase 3: WhatsApp coexistence tables and RPCs (RLS, authorization, 24h window, worker binding).
-- Tenant S: owner …01, admin …02, agent …03, viewer …04. Tenant X: owner eeee…01.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('dddddddd-0000-4000-8000-000000000001', 'w-owner@wa.test', now(), 'authenticated', 'authenticated'),
  ('dddddddd-0000-4000-8000-000000000002', 'w-admin@wa.test', now(), 'authenticated', 'authenticated'),
  ('dddddddd-0000-4000-8000-000000000003', 'w-agent@wa.test', now(), 'authenticated', 'authenticated'),
  ('dddddddd-0000-4000-8000-000000000004', 'w-viewer@wa.test', now(), 'authenticated', 'authenticated'),
  ('eeeeeeee-0000-4000-8000-000000000001', 'x-owner@wa.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('ffffffff-0000-4000-8000-000000000001', 'wa-tenant-s', 'Tenant S'),
  ('ffffffff-0000-4000-8000-000000000002', 'wa-tenant-x', 'Tenant X');
insert into public.tenant_settings (tenant_id) values
  ('ffffffff-0000-4000-8000-000000000001'), ('ffffffff-0000-4000-8000-000000000002');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('ffffffff-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000001', 'owner'),
  ('ffffffff-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000002', 'admin'),
  ('ffffffff-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000003', 'agent'),
  ('ffffffff-0000-4000-8000-000000000001', 'dddddddd-0000-4000-8000-000000000004', 'viewer'),
  ('ffffffff-0000-4000-8000-000000000002', 'eeeeeeee-0000-4000-8000-000000000001', 'owner');

-- Fixture: tenant X has a connected number, a credential, a contact and a conversation.
insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at)
values ('99999999-0000-4000-8000-000000000002', 'ffffffff-0000-4000-8000-000000000002', 'connected', '200', '20001', now());
-- An unverified attempt by tenant S for the same number must never receive its traffic.
insert into public.whatsapp_connections (tenant_id, status, status_reason, messaging_account_id, phone_number_id)
values ('ffffffff-0000-4000-8000-000000000001', 'unsupported', 'PHONE_IN_USE', '200', '20001');
insert into public.encrypted_credentials (tenant_id, connection_id, kind, ciphertext, key_version)
values ('ffffffff-0000-4000-8000-000000000002', '99999999-0000-4000-8000-000000000002', 'meta_business_token', 'hx1.1.xxx', 1);
insert into public.contacts (id, tenant_id, bsuid, wa_id, source)
values ('88888888-0000-4000-8000-000000000002', 'ffffffff-0000-4000-8000-000000000002', 'LK.X1', '94770000002', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at)
values ('77777777-0000-4000-8000-000000000002', 'ffffffff-0000-4000-8000-000000000002',
        '99999999-0000-4000-8000-000000000002', '88888888-0000-4000-8000-000000000002', now());
insert into public.webhook_events (body_sha256, item_index, field, payload, tenant_id, status)
values (repeat('a', 64), 0, 'messages', '{"secret":"payload"}', 'ffffffff-0000-4000-8000-000000000002', 'processed');

set local role authenticated;

---------------------------------------------------------------------------
-- Signup sessions
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.start_whatsapp_signup('ffffffff-0000-4000-8000-000000000001') $$,
  'HX003', null, 'agent cannot start WhatsApp signup');
select set_config('request.jwt.claims', '{"sub":"eeeeeeee-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ select public.start_whatsapp_signup('ffffffff-0000-4000-8000-000000000001') $$,
  'HX003', null, 'another tenant''s owner cannot start signup');
select throws_ok($$ select public.start_whatsapp_signup('ffffffff-0000-4000-8000-000000000002') $$,
  'HX017', null, 'cannot start signup while already connected');

select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000002","role":"authenticated"}', true);
select set_config('test.state', public.start_whatsapp_signup('ffffffff-0000-4000-8000-000000000001'), true);
select matches(current_setting('test.state'), '^[0-9a-f]{64}$', 'admin gets a 256-bit state value');

select throws_ok($$ select * from public.meta_signup_sessions $$, '42501', null,
  'users cannot read signup sessions');

select throws_ok(
  $$ select public.begin_whatsapp_connection('ffffffff-0000-4000-8000-000000000001', 'wrong', null, '100', '10001') $$,
  'HX016', null, 'unknown state is rejected');

-- The owner cannot use a state issued to the admin.
select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok(
  format($$ select public.begin_whatsapp_connection('ffffffff-0000-4000-8000-000000000001', %L, null, '100', '10001') $$,
         current_setting('test.state')),
  'HX016', null, 'state is bound to the user who started signup');

select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000002","role":"authenticated"}', true);
select set_config('test.conn',
  public.begin_whatsapp_connection('ffffffff-0000-4000-8000-000000000001', current_setting('test.state'), '300', '100', '10001')::text,
  true);
select is((select status::text from public.whatsapp_connections where id = current_setting('test.conn')::uuid),
  'onboarding', 'connection starts in onboarding');
select throws_ok(
  format($$ select public.begin_whatsapp_connection('ffffffff-0000-4000-8000-000000000001', %L, null, '100', '10001') $$,
         current_setting('test.state')),
  'HX016', null, 'state is single-use');

select set_config('test.state2', public.start_whatsapp_signup('ffffffff-0000-4000-8000-000000000001'), true);
select throws_ok(
  format($$ select public.begin_whatsapp_connection('ffffffff-0000-4000-8000-000000000001', %L, null, '1; drop', '10001') $$,
         current_setting('test.state2')),
  '22023', null, 'non-numeric Meta IDs are rejected');

select ok(exists (select 1 from public.audit_logs where tenant_id = 'ffffffff-0000-4000-8000-000000000001'
                  and action = 'whatsapp.connection_started'), 'connection start is audited');

---------------------------------------------------------------------------
-- Read isolation and secrets
---------------------------------------------------------------------------
select is((select count(*)::int from public.whatsapp_connections where tenant_id = 'ffffffff-0000-4000-8000-000000000002'),
  0, 'members cannot see another tenant''s connection');
select throws_ok($$ select ciphertext from public.encrypted_credentials $$, '42501', null,
  'users can never read encrypted credentials');
select throws_ok($$ insert into public.whatsapp_connections (tenant_id, messaging_account_id, phone_number_id)
                    values ('ffffffff-0000-4000-8000-000000000001', '1', '1') $$,
  '42501', null, 'users cannot insert connections directly');
select throws_ok($$ select payload from public.webhook_events $$, '42501', null,
  'webhook payloads are not readable by users');

select set_config('request.jwt.claims', '{"sub":"eeeeeeee-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.webhook_events), 1, 'owner sees own tenant webhook metadata');
select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is((select count(*)::int from public.webhook_events), 0, 'other tenant sees no webhook events');
select throws_ok($$ select app.route_whatsapp('20001', null) $$, '42501', null,
  'users cannot call worker routing helpers');

---------------------------------------------------------------------------
-- send_text_message (24h window, roles, opt-out, connection)
---------------------------------------------------------------------------
reset role;
-- Make tenant S's connection connected with a conversation.
update public.whatsapp_connections set status = 'connected' where id = current_setting('test.conn')::uuid;
insert into public.contacts (id, tenant_id, bsuid, wa_id, source) values
  ('88888888-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000001', 'LK.S1', '94770000001', 'inbound'),
  ('88888888-0000-4000-8000-000000000003', 'ffffffff-0000-4000-8000-000000000001', 'LK.S2', '94770000003', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('77777777-0000-4000-8000-000000000001', 'ffffffff-0000-4000-8000-000000000001',
   current_setting('test.conn')::uuid, '88888888-0000-4000-8000-000000000001', now() - interval '1 hour'),
  ('77777777-0000-4000-8000-000000000003', 'ffffffff-0000-4000-8000-000000000001',
   current_setting('test.conn')::uuid, '88888888-0000-4000-8000-000000000003', now() - interval '25 hours');
set local role authenticated;

select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000004","role":"authenticated"}', true);
select throws_ok($$ select public.send_text_message('77777777-0000-4000-8000-000000000001', 'hi') $$,
  'HX003', null, 'viewers cannot reply');

select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.send_text_message('77777777-0000-4000-8000-000000000002', 'hi') $$,
  'HX003', null, 'cannot reply in another tenant''s conversation');
select throws_ok($$ select public.send_text_message('77777777-0000-4000-8000-000000000003', 'hi') $$,
  'HX013', null, 'free-form replies are blocked outside the 24-hour window');
select throws_ok($$ select public.send_text_message('77777777-0000-4000-8000-000000000001', '   ') $$,
  '22023', null, 'empty replies are rejected');

select set_config('test.msg', public.send_text_message('77777777-0000-4000-8000-000000000001', ' Hello! ')::text, true);
select results_eq(
  format($$ select direction, source, status, body from public.messages where id = %L $$, current_setting('test.msg')),
  $$ values ('outbound'::text, 'agent'::text, 'pending'::text, 'Hello!'::text) $$,
  'agent reply is queued as a pending outbound message');
select is((select control_mode from public.conversations where id = '77777777-0000-4000-8000-000000000001'),
  'human', 'a human reply switches the conversation to human control');

reset role;
update public.contacts set opted_out_at = now() where id = '88888888-0000-4000-8000-000000000001';
set local role authenticated;
select throws_ok($$ select public.send_text_message('77777777-0000-4000-8000-000000000001', 'hi') $$,
  'HX015', null, 'opted-out contacts cannot be messaged');

---------------------------------------------------------------------------
-- disconnect
---------------------------------------------------------------------------
select throws_ok($$ select public.disconnect_whatsapp('ffffffff-0000-4000-8000-000000000001') $$,
  'HX003', null, 'agents cannot disconnect WhatsApp');
select set_config('request.jwt.claims', '{"sub":"dddddddd-0000-4000-8000-000000000001","role":"authenticated"}', true);
select lives_ok($$ select public.disconnect_whatsapp('ffffffff-0000-4000-8000-000000000001') $$,
  'owner can disconnect');
select is((select status::text from public.whatsapp_connections where id = current_setting('test.conn')::uuid),
  'disconnected', 'connection is disconnected');
select throws_ok($$ select public.send_text_message('77777777-0000-4000-8000-000000000003', 'hi') $$,
  'HX014', null, 'cannot send after disconnecting');
select throws_ok($$ select public.disconnect_whatsapp('ffffffff-0000-4000-8000-000000000001') $$,
  'HX014', null, 'disconnecting twice reports not connected');

---------------------------------------------------------------------------
-- Worker role binding
---------------------------------------------------------------------------
reset role;
grant usage on schema extensions to helixa_worker;
set local role helixa_worker;
select set_config('app.tenant_id', 'ffffffff-0000-4000-8000-000000000001', true);
select is((select count(*)::int from public.whatsapp_connections where tenant_id <> 'ffffffff-0000-4000-8000-000000000001'),
  0, 'worker sees only its bound tenant''s connections');
select ok((select count(*) from public.whatsapp_connections) > 0, 'worker sees its own tenant''s connections');
select is((select count(*)::int from public.encrypted_credentials), 0, 'worker cannot see another tenant''s credentials');
select throws_ok(
  $$ insert into public.messages (tenant_id, conversation_id, direction, source, body, status)
     values ('ffffffff-0000-4000-8000-000000000002', '77777777-0000-4000-8000-000000000002', 'inbound', 'customer', 'x', 'received') $$,
  '42501', null, 'worker cannot write into another tenant');
select is((select r.tenant_id from app.route_whatsapp('20001', null) r),
  'ffffffff-0000-4000-8000-000000000002'::uuid, 'routing resolves the tenant by phone number id');
select is((select r.tenant_id from app.route_whatsapp(null, '200') r),
  'ffffffff-0000-4000-8000-000000000002'::uuid, 'routing falls back to the messaging account id');
select is((select count(*)::int from app.route_whatsapp('424242', null)), 0, 'unknown numbers do not route');
select is((select count(*)::int from app.route_whatsapp('20001', null) r where r.tenant_id = 'ffffffff-0000-4000-8000-000000000001'), 0,
  'unverified signup attempts never receive another tenant''s traffic');
select set_config('app.tenant_id', '', true);
select is((select count(*)::int from public.contacts), 0, 'worker without a tenant sees no tenant data');

---------------------------------------------------------------------------
-- Integrity
---------------------------------------------------------------------------
reset role;
select throws_ok(
  $$ insert into public.whatsapp_connections (tenant_id, status, messaging_account_id, phone_number_id)
     values ('ffffffff-0000-4000-8000-000000000001', 'connected', '201', '20001') $$,
  '23505', null, 'a phone number can be connected to only one tenant');
select throws_ok(
  $$ insert into public.conversations (tenant_id, connection_id, contact_id)
     values ('ffffffff-0000-4000-8000-000000000001', '99999999-0000-4000-8000-000000000002', '88888888-0000-4000-8000-000000000001') $$,
  '23503', null, 'conversations cannot reference another tenant''s connection');
select throws_ok(
  $$ insert into public.messages (tenant_id, conversation_id, direction, source, body, status)
     values ('ffffffff-0000-4000-8000-000000000002', '77777777-0000-4000-8000-000000000002', 'inbound', 'customer', 'x', 'sent') $$,
  '23514', null, 'inbound messages must have status received');

select * from finish();
rollback;
