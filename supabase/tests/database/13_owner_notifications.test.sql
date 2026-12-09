-- Personal WhatsApp notifications: owner/admin only, tenant isolation, a number
-- is never "verified" just because it was entered, one notification per
-- handover, preferences, throttle, retry, and a handover that never depends
-- on the notification.
-- Tenant A (QR link connected): owner …01, admin …02, agent …03.
-- Tenant B (no link): owner …04.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a3a3a3a3-1300-4000-8000-000000000001', 'a-owner@ntf.test', now(), 'authenticated', 'authenticated'),
  ('a3a3a3a3-1300-4000-8000-000000000002', 'a-admin@ntf.test', now(), 'authenticated', 'authenticated'),
  ('a3a3a3a3-1300-4000-8000-000000000003', 'a-agent@ntf.test', now(), 'authenticated', 'authenticated'),
  ('a3a3a3a3-1300-4000-8000-000000000004', 'b-owner@ntf.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b3b3b3b3-1300-4000-8000-00000000000a', 'ntf-tenant-a', 'Ntf A'),
  ('b3b3b3b3-1300-4000-8000-00000000000b', 'ntf-tenant-b', 'Ntf B');
insert into public.tenant_settings (tenant_id) values
  ('b3b3b3b3-1300-4000-8000-00000000000a'), ('b3b3b3b3-1300-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b3b3b3b3-1300-4000-8000-00000000000a', 'a3a3a3a3-1300-4000-8000-000000000001', 'owner'),
  ('b3b3b3b3-1300-4000-8000-00000000000a', 'a3a3a3a3-1300-4000-8000-000000000002', 'admin'),
  ('b3b3b3b3-1300-4000-8000-00000000000a', 'a3a3a3a3-1300-4000-8000-000000000003', 'agent'),
  ('b3b3b3b3-1300-4000-8000-00000000000b', 'a3a3a3a3-1300-4000-8000-000000000004', 'owner');
update app.baileys_settings set enabled = true, pilot_limit = 100;

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;

-- Tenant A links its business number (+94 77 000 1111) with a QR code.
set local role authenticated;
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000001');
select set_config('test.conn',
  public.start_baileys_connection('b3b3b3b3-1300-4000-8000-00000000000a', '2026-12-1', true, true)::text, true);
reset role;
set local role helixa_worker;
select set_config('app.tenant_id', 'b3b3b3b3-1300-4000-8000-00000000000a', true);
select app.baileys_set_state(current_setting('test.conn')::uuid, 'connected', 'LINKED', '94770001111');
reset role;
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d3d3d3d3-1300-4000-8000-000000000001', 'b3b3b3b3-1300-4000-8000-00000000000a', '94775550001', 'Nimal', 'inbound'),
  ('d3d3d3d3-1300-4000-8000-000000000002', 'b3b3b3b3-1300-4000-8000-00000000000a', '94775550002', 'Kamal', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('e3e3e3e3-1300-4000-8000-000000000001', 'b3b3b3b3-1300-4000-8000-00000000000a', current_setting('test.conn')::uuid,
   'd3d3d3d3-1300-4000-8000-000000000001', now()),
  ('e3e3e3e3-1300-4000-8000-000000000002', 'b3b3b3b3-1300-4000-8000-00000000000a', current_setting('test.conn')::uuid,
   'd3d3d3d3-1300-4000-8000-000000000002', now());

---------------------------------------------------------------------------
-- Who may set it up, and what is refused
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000003');
select throws_ok($$ select public.set_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', '+94771234567', true) $$,
  'HX003', null, 'an agent cannot set the personal number');
select throws_ok($$ select public.save_owner_notification_settings('b3b3b3b3-1300-4000-8000-00000000000a', true, true, true, true, true, false) $$,
  'HX003', null, 'an agent cannot change notification settings');
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000004');
select throws_ok($$ select public.set_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', '+94771234567', true) $$,
  'HX003', null, 'another workspace''s owner cannot set it');
select throws_ok($$ select public.set_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000b', '+94771234567', true) $$,
  'HX043', null, 'a workspace with no QR link cannot send a code');

select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000001');
select throws_ok($$ select public.set_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', '0771234567', true) $$,
  '22023', null, 'the number must be E.164');
select throws_ok($$ select public.set_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', '+94771234567', false) $$,
  'HX047', null, 'consent is required');
select throws_ok($$ select public.set_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', '+94770001111', true) $$,
  'HX046', null, 'the business number itself is refused');
select throws_ok($$ select public.send_owner_test_notification('b3b3b3b3-1300-4000-8000-00000000000a') $$,
  'HX048', null, 'no test message before a number is verified');

---------------------------------------------------------------------------
-- Entering a number does not verify it
---------------------------------------------------------------------------
select lives_ok($$ select public.set_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', '+94771234567', true) $$,
  'the owner enters a personal number');
select results_eq(
  $$ select phone_e164, verified_at is null, consent_at is not null from public.owner_notification_settings
      where tenant_id = 'b3b3b3b3-1300-4000-8000-00000000000a' $$,
  $$ values ('+94771234567', true, true) $$, 'stored, NOT verified, consent recorded');
select throws_ok($$ select verify_code_hash from public.owner_notification_settings $$,
  '42501', null, 'members cannot read the code hash');
select throws_ok($$ select payload from public.owner_notifications $$,
  '42501', null, 'members cannot read notification payloads (the code)');
select is((select count(*)::int from public.owner_notifications where event_type = 'verification' and status = 'queued'),
  1, 'one code message is queued');
reset role;
select is((select action from public.audit_logs where tenant_id = 'b3b3b3b3-1300-4000-8000-00000000000a'
            and action = 'notifications.number_changed'), 'notifications.number_changed', 'the change is audited');
select ok(not exists (select 1 from public.audit_logs where tenant_id = 'b3b3b3b3-1300-4000-8000-00000000000a'
                       and metadata::text like '%94771234567%'), 'the audit log does not hold the number');
select ok((select payload ->> 'code' from public.owner_notifications where event_type = 'verification') ~ '^[0-9]{6}$',
  'the code is six digits');
select set_config('test.code', (select payload ->> 'code' from public.owner_notifications where event_type = 'verification'), true);

-- A handover before verification sends nothing.
set local role helixa_worker;
select set_config('app.tenant_id', 'b3b3b3b3-1300-4000-8000-00000000000a', true);
select is(app.ai_handover('e3e3e3e3-1300-4000-8000-000000000002', 0, 'other'), true, 'handover works before verification');
reset role;
select is((select count(*)::int from public.owner_notifications where event_type in ('human_handover', 'urgent')),
  0, 'an unverified number gets no handover notification');

set local role authenticated;
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000001');
select is(public.verify_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', '000000'),
  (current_setting('test.code') = '000000'), 'a wrong code does not verify');
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000004');
select throws_ok(format($$ select public.verify_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', %L) $$, current_setting('test.code')),
  'HX003', null, 'another workspace cannot verify it, even with the code');
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000002');
select is(public.verify_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', current_setting('test.code')),
  true, 'the right code verifies (an admin may do it)');
select is((select verified_at is not null from public.owner_notification_settings
            where tenant_id = 'b3b3b3b3-1300-4000-8000-00000000000a'), true, 'now verified');
select throws_ok(format($$ select public.verify_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a', %L) $$, current_setting('test.code')),
  'HX045', null, 'a code works once');

---------------------------------------------------------------------------
-- Isolation
---------------------------------------------------------------------------
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000004');
select is((select count(*)::int from public.owner_notification_settings), 0, 'tenant B sees no settings of tenant A');
select is((select count(*)::int from public.owner_notifications), 0, 'tenant B sees no notifications of tenant A');
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000003');
select is((select count(*)::int from public.owner_notification_settings), 0, 'an agent does not see the personal number');
select is((select count(*)::int from public.owner_notifications), 0, 'an agent does not see the history');
reset role;
set local role helixa_worker;
select set_config('app.tenant_id', 'b3b3b3b3-1300-4000-8000-00000000000b', true);
select is((select count(*)::int from public.owner_notification_settings), 0, 'a worker bound to tenant B sees nothing of A');
select is((select count(*)::int from public.owner_notifications), 0, 'nor its notifications');
select throws_ok($$ update public.owner_notification_settings set phone_e164 = '+94779999999' $$,
  '42501', null, 'the worker cannot change the number');

---------------------------------------------------------------------------
-- One notification per handover
---------------------------------------------------------------------------
select set_config('app.tenant_id', 'b3b3b3b3-1300-4000-8000-00000000000a', true);
select is(app.ai_handover('e3e3e3e3-1300-4000-8000-000000000001', 0, 'customer_request', null, '  Wants to change the delivery address.  '),
  true, 'the AI hands the conversation over');
select is(app.ai_handover('e3e3e3e3-1300-4000-8000-000000000001', 0, 'customer_request'), false,
  'a second handover of the same conversation does nothing');
reset role;
select results_eq(
  $$ select event_type, status, recipient, payload ->> 'reason', payload ->> 'summary'
       from public.owner_notifications where conversation_id = 'e3e3e3e3-1300-4000-8000-000000000001' $$,
  $$ values ('human_handover', 'queued', '+94771234567', 'customer_request', 'Wants to change the delivery address.') $$,
  'exactly one notification, with reason and summary');
select is(
  app.owner_notify('b3b3b3b3-1300-4000-8000-00000000000a', 'human_handover',
    (select event_key from public.owner_notifications where conversation_id = 'e3e3e3e3-1300-4000-8000-000000000001'),
    'e3e3e3e3-1300-4000-8000-000000000001', '{}'::jsonb),
  null, 'the same event key never creates a second notification');
select is((select count(*)::int from public.owner_notifications where conversation_id = 'e3e3e3e3-1300-4000-8000-000000000001'),
  1, 'still one');

---------------------------------------------------------------------------
-- Preferences
---------------------------------------------------------------------------
update public.conversations set control_mode = 'ai' where id = 'e3e3e3e3-1300-4000-8000-000000000002';
set local role authenticated;
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000001');
select lives_ok($$ select public.save_owner_notification_settings('b3b3b3b3-1300-4000-8000-00000000000a', true, false, true, true, true, true) $$,
  'handover off, urgent on');
reset role;
set local role helixa_worker;
select set_config('app.tenant_id', 'b3b3b3b3-1300-4000-8000-00000000000a', true);
select is(app.ai_handover('e3e3e3e3-1300-4000-8000-000000000002',
  (select version from public.conversations where id = 'e3e3e3e3-1300-4000-8000-000000000002'), 'no_information'), true,
  'an ordinary handover still happens');
reset role;
select is((select count(*)::int from public.owner_notifications where conversation_id = 'e3e3e3e3-1300-4000-8000-000000000002'),
  0, 'but with the handover option off nothing is sent for it');
update public.conversations set control_mode = 'ai' where id = 'e3e3e3e3-1300-4000-8000-000000000002';
set local role helixa_worker;
select is(app.ai_handover('e3e3e3e3-1300-4000-8000-000000000002',
  (select version from public.conversations where id = 'e3e3e3e3-1300-4000-8000-000000000002'), 'complaint'), true,
  'a complaint is handed over');
reset role;
select is((select event_type from public.owner_notifications where conversation_id = 'e3e3e3e3-1300-4000-8000-000000000002'),
  'urgent', 'a complaint is sent as urgent');

set local role authenticated;
select lives_ok($$ select public.save_owner_notification_settings('b3b3b3b3-1300-4000-8000-00000000000a', false, true, true, true, true, true) $$,
  'notifications switched off');
reset role;
select is(app.owner_notify('b3b3b3b3-1300-4000-8000-00000000000a', 'human_handover', 'off:1', null, '{}'::jsonb),
  null, 'nothing is created while notifications are off');
select is(app.owner_notify('b3b3b3b3-1300-4000-8000-00000000000a', 'order_created', 'order:1', null, '{}'::jsonb),
  null, 'order notifications are off (no order system yet)');
set local role authenticated;
select lives_ok($$ select public.save_owner_notification_settings('b3b3b3b3-1300-4000-8000-00000000000a', true, true, true, true, true, false) $$,
  'back on');

---------------------------------------------------------------------------
-- Test message, failure, retry
---------------------------------------------------------------------------
select set_config('test.t1', public.send_owner_test_notification('b3b3b3b3-1300-4000-8000-00000000000a')::text, true);
select throws_ok(format($$ select public.retry_owner_notification('b3b3b3b3-1300-4000-8000-00000000000a', %L) $$, current_setting('test.t1')),
  'HX049', null, 'a notification still waiting cannot be retried');
reset role;
update public.owner_notifications set status = 'failed', last_error = 'NOT_CONNECTED' where id = current_setting('test.t1')::uuid;
set local role authenticated;
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000004');
select throws_ok(format($$ select public.retry_owner_notification('b3b3b3b3-1300-4000-8000-00000000000a', %L) $$, current_setting('test.t1')),
  'HX003', null, 'another workspace cannot retry it');
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000001');
select lives_ok(format($$ select public.retry_owner_notification('b3b3b3b3-1300-4000-8000-00000000000a', %L) $$, current_setting('test.t1')),
  'the owner retries a failed one');
select results_eq(format($$ select status, attempt_count, last_error from public.owner_notifications where id = %L $$, current_setting('test.t1')),
  $$ values ('queued', 1, null::text) $$, 'queued again, with a new attempt number');
reset role;
update public.owner_notifications set status = 'failed' where event_type = 'verification';
set local role authenticated;
select throws_ok(format($$ select public.retry_owner_notification('b3b3b3b3-1300-4000-8000-00000000000a', %L) $$,
  (select id from public.owner_notifications where event_type = 'verification' limit 1)),
  'HX049', null, 'a verification code is never resent by retry');
reset role;

---------------------------------------------------------------------------
-- Sweeper and throttle
---------------------------------------------------------------------------
update public.owner_notifications set updated_at = now() - interval '1 minute' where id = current_setting('test.t1')::uuid;
alter table public.owner_notifications disable trigger owner_notifications_touch;
update public.owner_notifications set updated_at = now() - interval '1 minute' where id = current_setting('test.t1')::uuid;
select ok(exists (select 1 from app.owner_notifications_due() where notification_id = current_setting('test.t1')::uuid),
  'a queued notification whose job was lost is due again');
update public.owner_notifications set created_at = now() - interval '31 minutes' where id = current_setting('test.t1')::uuid;
select lives_ok($$ select app.owner_notifications_maintain() $$, 'maintenance runs');
select results_eq(format($$ select status, last_error from public.owner_notifications where id = %L $$, current_setting('test.t1')),
  $$ values ('failed', 'EXPIRED') $$, 'undelivered after 30 minutes: expired, not sent late');
alter table public.owner_notifications enable trigger owner_notifications_touch;

insert into public.owner_notifications (tenant_id, event_type, event_key, recipient)
  select 'b3b3b3b3-1300-4000-8000-00000000000a', 'human_handover', 'flood:' || g, '+94771234567' from generate_series(1, 30) g;
select set_config('test.over', app.owner_notify('b3b3b3b3-1300-4000-8000-00000000000a', 'human_handover', 'flood:over', null, '{}'::jsonb)::text, true);
select results_eq(format($$ select status, last_error from public.owner_notifications where id = %L $$, current_setting('test.over')),
  $$ values ('failed', 'THROTTLED') $$, 'over 30 an hour the notification is logged, not sent');

---------------------------------------------------------------------------
-- Removing the number
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a3a3a3a3-1300-4000-8000-000000000001');
select lives_ok($$ select public.remove_owner_notification_number('b3b3b3b3-1300-4000-8000-00000000000a') $$, 'the owner removes the number');
reset role;
select results_eq(
  $$ select phone_e164, verified_at, consent_at from public.owner_notification_settings
      where tenant_id = 'b3b3b3b3-1300-4000-8000-00000000000a' $$,
  $$ values (null::text, null::timestamptz, null::timestamptz) $$, 'number, verification and consent are cleared');
select is((select count(*)::int from public.owner_notifications where tenant_id = 'b3b3b3b3-1300-4000-8000-00000000000a' and status = 'queued'),
  0, 'nothing is left waiting for the removed number');

-- A failing notification never blocks a handover.
update public.conversations set control_mode = 'ai' where id = 'e3e3e3e3-1300-4000-8000-000000000002';
alter table public.owner_notifications add constraint ntf_test_break check (event_type = 'never') not valid;
update public.owner_notification_settings
   set phone_e164 = '+94771234567', verified_at = now(), enabled = true, notify_human_handover = true
 where tenant_id = 'b3b3b3b3-1300-4000-8000-00000000000a';
set local role helixa_worker;
select set_config('app.tenant_id', 'b3b3b3b3-1300-4000-8000-00000000000a', true);
select is(app.ai_handover('e3e3e3e3-1300-4000-8000-000000000002',
  (select version from public.conversations where id = 'e3e3e3e3-1300-4000-8000-000000000002'), 'other'), true,
  'the handover succeeds even when the notification cannot be created');
reset role;
select is((select control_mode::text from public.conversations where id = 'e3e3e3e3-1300-4000-8000-000000000002'),
  'human', 'and the conversation is with the team');

select * from finish();
rollback;
