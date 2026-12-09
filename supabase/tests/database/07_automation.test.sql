-- Phase 7: automation — settings and rule RPCs (roles, validation, audit), opt-out
-- and consent (ledger, side effects, never messaging an opted-out contact),
-- idempotent follow-up scheduling with window/consent/template rules, send-time
-- re-checks, cancellation on reply, sweepers, dedupe ledger and isolation.
-- Tenant A: owner …01, supervisor …03, agent …04. Tenant B: owner …09.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a7a7a7a7-0000-4000-8000-000000000001', 'a-owner@auto.test', now(), 'authenticated', 'authenticated'),
  ('a7a7a7a7-0000-4000-8000-000000000003', 'a-super@auto.test', now(), 'authenticated', 'authenticated'),
  ('a7a7a7a7-0000-4000-8000-000000000004', 'a-agent@auto.test', now(), 'authenticated', 'authenticated'),
  ('a7a7a7a7-0000-4000-8000-000000000009', 'b-owner@auto.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b7b7b7b7-0000-4000-8000-000000000001', 'auto-tenant-a', 'Tenant A'),
  ('b7b7b7b7-0000-4000-8000-000000000002', 'auto-tenant-b', 'Tenant B');
insert into public.tenant_settings (tenant_id) values
  ('b7b7b7b7-0000-4000-8000-000000000001'), ('b7b7b7b7-0000-4000-8000-000000000002');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b7b7b7b7-0000-4000-8000-000000000001', 'a7a7a7a7-0000-4000-8000-000000000001', 'owner'),
  ('b7b7b7b7-0000-4000-8000-000000000001', 'a7a7a7a7-0000-4000-8000-000000000003', 'supervisor'),
  ('b7b7b7b7-0000-4000-8000-000000000001', 'a7a7a7a7-0000-4000-8000-000000000004', 'agent'),
  ('b7b7b7b7-0000-4000-8000-000000000002', 'a7a7a7a7-0000-4000-8000-000000000009', 'owner');

insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at)
values ('c7c7c7c7-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000001', 'connected', '700', '70001', now()),
       ('c7c7c7c7-0000-4000-8000-000000000002', 'b7b7b7b7-0000-4000-8000-000000000002', 'connected', '701', '70101', now());
-- Contacts: …01 active, …02 will opt out, …03 window closed; …09 in tenant B.
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d7d7d7d7-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000001', '94770000071', 'Nimal', 'inbound'),
  ('d7d7d7d7-0000-4000-8000-000000000002', 'b7b7b7b7-0000-4000-8000-000000000001', '94770000072', 'Kamal', 'inbound'),
  ('d7d7d7d7-0000-4000-8000-000000000003', 'b7b7b7b7-0000-4000-8000-000000000001', '94770000073', 'Saman', 'inbound'),
  ('d7d7d7d7-0000-4000-8000-000000000009', 'b7b7b7b7-0000-4000-8000-000000000002', '94770000079', 'Sunil', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('e7e7e7e7-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000001',
   'c7c7c7c7-0000-4000-8000-000000000001', 'd7d7d7d7-0000-4000-8000-000000000001', now() - interval '5 minutes'),
  ('e7e7e7e7-0000-4000-8000-000000000002', 'b7b7b7b7-0000-4000-8000-000000000001',
   'c7c7c7c7-0000-4000-8000-000000000001', 'd7d7d7d7-0000-4000-8000-000000000002', now() - interval '5 minutes'),
  ('e7e7e7e7-0000-4000-8000-000000000003', 'b7b7b7b7-0000-4000-8000-000000000001',
   'c7c7c7c7-0000-4000-8000-000000000001', 'd7d7d7d7-0000-4000-8000-000000000003', now() - interval '2 days'),
  ('e7e7e7e7-0000-4000-8000-000000000009', 'b7b7b7b7-0000-4000-8000-000000000002',
   'c7c7c7c7-0000-4000-8000-000000000002', 'd7d7d7d7-0000-4000-8000-000000000009', now() - interval '5 minutes');
insert into public.messages (id, tenant_id, conversation_id, direction, source, body, status, created_at) values
  ('f7f7f7f7-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000001',
   'e7e7e7e7-0000-4000-8000-000000000001', 'inbound', 'customer', 'Hi, price?', 'received', now() - interval '5 minutes'),
  ('f7f7f7f7-0000-4000-8000-000000000002', 'b7b7b7b7-0000-4000-8000-000000000001',
   'e7e7e7e7-0000-4000-8000-000000000002', 'inbound', 'customer', 'STOP', 'received', now() - interval '5 minutes');
insert into public.whatsapp_templates (id, tenant_id, connection_id, name, language, category, status, body, param_count) values
  ('a7e00000-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000001', 'c7c7c7c7-0000-4000-8000-000000000001',
   'order_update', 'en', 'UTILITY', 'APPROVED', 'Hi {{1}}, your order {{2}} is ready.', 2),
  ('a7e00000-0000-4000-8000-000000000002', 'b7b7b7b7-0000-4000-8000-000000000001', 'c7c7c7c7-0000-4000-8000-000000000001',
   'new_offers', 'en', 'MARKETING', 'APPROVED', 'New offers this week!', 0),
  ('a7e00000-0000-4000-8000-000000000003', 'b7b7b7b7-0000-4000-8000-000000000001', 'c7c7c7c7-0000-4000-8000-000000000001',
   'pending_one', 'en', 'UTILITY', 'PENDING', 'Pending', 0);

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
create function pg_temp.settings(p_tenant uuid, p_enabled boolean, p_welcome boolean, p_welcome_text text,
                                 p_hours jsonb, p_followups boolean)
returns void language sql as $$
  select public.update_automation_settings(p_tenant, p_enabled, p_welcome, p_welcome_text, false, '', 'always',
    p_hours, array['2026-12-24'::date, '2026-12-24'::date, '2026-12-04'::date], p_followups);
$$;
grant execute on function pg_temp.settings(uuid, boolean, boolean, text, jsonb, boolean) to authenticated;

select results_eq(
  $$ select enabled, welcome_enabled, out_of_hours_enabled, lead_capture_enabled, followups_enabled,
            jsonb_array_length(lead_fields) > 0, btrim(welcome_message) <> '', btrim(out_of_hours_message) <> ''
       from public.automation_settings where tenant_id = 'b7b7b7b7-0000-4000-8000-000000000001' $$,
  $$ values (true, true, true, true, true, true, true, true) $$,
  'new workspaces start with automation, welcome, out-of-hours, lead questions and follow-ups on');
-- The rest of this file starts from a workspace with no automation settings yet.
delete from public.automation_settings
 where tenant_id in ('b7b7b7b7-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000002');

---------------------------------------------------------------------------
-- Settings: owner, admin, supervisor; validated; audited
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000004');
select throws_ok($$ select pg_temp.settings('b7b7b7b7-0000-4000-8000-000000000001', true, false, '',
  '{"mon":[["09:00","18:00"]]}', false) $$, 'HX003', null, 'agents cannot change automation');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000009');
select throws_ok($$ select pg_temp.settings('b7b7b7b7-0000-4000-8000-000000000001', true, false, '',
  '{"mon":[["09:00","18:00"]]}', false) $$, 'HX003', null, 'another workspace''s owner cannot');

select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000003');
select throws_ok($$ select pg_temp.settings('b7b7b7b7-0000-4000-8000-000000000001', true, false, '',
  '{"mon":[["18:00","09:00"]]}', false) $$, '23514', null, 'closing before opening is rejected');
select throws_ok($$ select pg_temp.settings('b7b7b7b7-0000-4000-8000-000000000001', true, false, '',
  '{"funday":[]}', false) $$, '23514', null, 'unknown weekdays are rejected');
select throws_ok($$ select pg_temp.settings('b7b7b7b7-0000-4000-8000-000000000001', true, true, '  ',
  '{"mon":[["09:00","18:00"]]}', false) $$, '23514', null, 'a welcome message needs text');
select lives_ok($$ select pg_temp.settings('b7b7b7b7-0000-4000-8000-000000000001', true, true, 'Welcome!',
  '{"mon":[["09:00","12:00"],["13:00","18:00"]],"sun":[]}', false) $$, 'supervisors can configure automation');
select is((select closures from public.automation_settings where tenant_id = 'b7b7b7b7-0000-4000-8000-000000000001'),
  array['2026-12-04'::date, '2026-12-24'::date], 'closed dates are de-duplicated and sorted');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000001');
select is((select array_agg(action order by action) from public.audit_logs
           where tenant_id = 'b7b7b7b7-0000-4000-8000-000000000001' and action like 'automation.%'),
  array['automation.enabled', 'automation.updated'], 'creating and enabling are audited');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000003');

-- Lead capture
select throws_ok($$ select public.update_lead_capture('b7b7b7b7-0000-4000-8000-000000000001', true,
  '[{"key":"City","label":"City","question":"Which city?","type":"text","options":[],"required":true}]', '', '', true) $$,
  '23514', null, 'invalid lead field keys are rejected');
select throws_ok($$ select public.update_lead_capture('b7b7b7b7-0000-4000-8000-000000000001', true, '[]', '', '', true) $$,
  '23514', null, 'lead capture needs at least one question');
select lives_ok($$ select public.update_lead_capture('b7b7b7b7-0000-4000-8000-000000000001', true,
  '[{"key":"city","label":"City","question":"Which city?","type":"choice","options":["Colombo","Kandy"],"required":true}]',
  'A few questions:', 'Thanks!', true) $$, 'valid lead questions are saved');

-- Keyword rules
select throws_ok($$ select public.save_keyword_rule('b7b7b7b7-0000-4000-8000-000000000001', null, 'Stop',
  array['STOP'], 'reply', 'ok', true, 0) $$, '22023', null, 'STOP is reserved for opting out');
select throws_ok($$ select public.save_keyword_rule('b7b7b7b7-0000-4000-8000-000000000001', null, 'Price',
  array['price'], 'reply', '', true, 0) $$, '23514', null, 'a reply rule needs its reply');
select isnt(public.save_keyword_rule('b7b7b7b7-0000-4000-8000-000000000001', null, 'Refunds',
  array['refund', ' refund ', 'money back'], 'handover', '', true, 0), null, 'rules can be created');
select is((select keywords from public.keyword_rules where name = 'Refunds'), array['money back', 'refund'],
  'keywords are trimmed and de-duplicated');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000009');
select throws_ok(format('select public.delete_keyword_rule(%L)', (select id from public.keyword_rules limit 1)),
  'HX003', null, 'another workspace cannot see or delete the rule');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000004');
select is((select count(*)::int from public.keyword_rules), 1, 'agents can read rules');
select throws_ok($$ update public.keyword_rules set enabled = false $$, '42501', null, 'but not write them directly');
select throws_ok($$ insert into public.automation_runs (tenant_id, dedupe_key, kind, outcome)
  values ('b7b7b7b7-0000-4000-8000-000000000001', 'x:1', 'welcome', 'sent') $$, '42501', null,
  'users cannot write the automation ledger');
select throws_ok($$ select * from app.automation_due_work() $$, '42501', null, 'users cannot run the sweeper');

---------------------------------------------------------------------------
-- Follow-ups: off by default, then window / consent / template rules
---------------------------------------------------------------------------
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '1 hour',
  'Checking in', null, null, true, 'req-off-0001') $$, 'HX022', null, 'follow-ups are off until enabled');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000001');
select lives_ok($$ select pg_temp.settings('b7b7b7b7-0000-4000-8000-000000000001', true, true, 'Welcome!',
  '{"mon":[["09:00","18:00"]]}', true) $$, 'owner turns follow-ups on');

select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000004');
select isnt(public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '1 hour',
  'Checking in', null, null, true, 'req-text-0001'), null, 'agents schedule a text follow-up inside the window');
select is(public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '2 hours',
  'Checking in again', null, null, true, 'req-text-0001'),
  (select id from public.scheduled_messages where request_key = 'req-text-0001'),
  'scheduling is idempotent: the same request returns the same follow-up');
select is((select count(*)::int from public.scheduled_messages), 1, 'and creates nothing new');
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '2 days',
  'Later', null, null, true, 'req-text-0002') $$, 'HX013', null, 'free text after the window closes is refused');
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now(),
  'Now', null, null, true, 'req-text-0003') $$, '22023', null, 'the time must be in the future');
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '2 days',
  null, 'a7e00000-0000-4000-8000-000000000001', array['Nimal', 'A-42'], true, 'req-tpl-0001') $$,
  'HX025', null, 'templates need recorded follow-up consent');

select throws_ok($$ select public.record_follow_up_consent('d7d7d7d7-0000-4000-8000-000000000001', true,
  'Agreed on the phone') $$, 'HX003', null, 'agents cannot record consent');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000003');
select throws_ok($$ select public.record_follow_up_consent('d7d7d7d7-0000-4000-8000-000000000001', true, '') $$,
  '22023', null, 'consent needs a note on how it was given');
select lives_ok($$ select public.record_follow_up_consent('d7d7d7d7-0000-4000-8000-000000000001', true,
  'Agreed on the phone on 5 Dec') $$, 'supervisors record consent with evidence');
select is((select purpose || ':' || granted || ':' || source from public.contact_consents
           where contact_id = 'd7d7d7d7-0000-4000-8000-000000000001'), 'follow_up:true:team',
  'consent is written to the ledger');

select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000004');
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '2 days',
  null, 'a7e00000-0000-4000-8000-000000000001', array['Nimal'], true, 'req-tpl-0002') $$,
  '22023', null, 'every template value must be filled in');
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '2 days',
  null, 'a7e00000-0000-4000-8000-000000000001', array['Nimal', E'A\n42'], true, 'req-tpl-0003') $$,
  '22023', null, 'template values cannot contain line breaks');
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '2 days',
  null, 'a7e00000-0000-4000-8000-000000000003', null, true, 'req-tpl-0004') $$,
  'HX024', null, 'templates that are not approved are refused');
select lives_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000001', now() + interval '2 days',
  null, 'a7e00000-0000-4000-8000-000000000001', array[' Nimal ', 'A-42'], false, 'req-tpl-0005') $$,
  'an approved template with consent can be scheduled outside the window');
select is((select body || '|' || array_to_string(template_params, ',') from public.scheduled_messages
           where request_key = 'req-tpl-0005'), 'Hi Nimal, your order A-42 is ready.|Nimal,A-42',
  'the template body is rendered for the team to see');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000001');
select is((select count(*)::int from public.audit_logs where action = 'followup.scheduled'), 2,
  'scheduling is audited');

---------------------------------------------------------------------------
-- Opt-out: recorded by the customer (worker) or the team; blocks everything
---------------------------------------------------------------------------
reset role;
set local role helixa_worker;
select set_config('app.tenant_id', 'b7b7b7b7-0000-4000-8000-000000000001', true);
select is(app.worker_set_opt_out('d7d7d7d7-0000-4000-8000-000000000002', true, 'customer_keyword',
  'f7f7f7f7-0000-4000-8000-000000000002'), true, 'worker records a STOP');
select is(app.worker_set_opt_out('d7d7d7d7-0000-4000-8000-000000000002', true, 'customer_keyword', 'again'), false,
  'a repeated STOP changes nothing');
select is((select count(*)::int from public.contact_consents
           where contact_id = 'd7d7d7d7-0000-4000-8000-000000000002' and purpose = 'all_messages'), 1,
  'and is recorded once');
select is((select count(*)::int from public.conversation_events
           where conversation_id = 'e7e7e7e7-0000-4000-8000-000000000002' and kind = 'opted_out'), 1,
  'the thread shows the opt-out');
select is(app.automation_message('e7e7e7e7-0000-4000-8000-000000000002', 'Welcome!', 'welcome'), null,
  'no automated message reaches an opted-out contact');
select isnt(app.automation_message('e7e7e7e7-0000-4000-8000-000000000002', 'You are unsubscribed.', 'opt_out_confirmation'),
  null, 'except the opt-out confirmation itself');
select is(app.automation_message('e7e7e7e7-0000-4000-8000-000000000003', 'Welcome!', 'welcome'), null,
  'automated texts are never sent outside the 24-hour window');
select throws_ok($$ select app.automation_message('e7e7e7e7-0000-4000-8000-000000000001', 'x', 'promo') $$,
  '22023', null, 'unknown purposes are rejected');
select throws_ok($$ select app.worker_set_opt_out('d7d7d7d7-0000-4000-8000-000000000002', false, 'team', 'x') $$,
  '22023', null, 'the worker cannot claim a team source');
select set_config('app.tenant_id', 'b7b7b7b7-0000-4000-8000-000000000002', true);
select is(app.worker_set_opt_out('d7d7d7d7-0000-4000-8000-000000000001', true, 'customer_keyword', 'x'), false,
  'a worker bound to another tenant cannot opt this contact out');

reset role;
set local role authenticated;
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000004');
select throws_ok($$ select public.send_text_message('e7e7e7e7-0000-4000-8000-000000000002', 'hello?') $$,
  'HX015', null, 'agents cannot message an opted-out contact');
select throws_ok($$ select public.schedule_follow_up('e7e7e7e7-0000-4000-8000-000000000002', now() + interval '1 hour',
  'hello?', null, null, true, 'req-opted-0001') $$, 'HX015', null, 'nor schedule a follow-up to one');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000003');
select throws_ok($$ select public.record_follow_up_consent('d7d7d7d7-0000-4000-8000-000000000002', true,
  'Said yes in store') $$, 'HX015', null, 'nor record consent for one');

-- The team records a customer's request to stop: pending follow-ups are cancelled.
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000004');
select lives_ok($$ select public.mark_contact_opted_out('d7d7d7d7-0000-4000-8000-000000000001', 'Asked by phone') $$,
  'agents can record an opt-out');
select is((select array_agg(distinct status || ':' || reason) from public.scheduled_messages
           where contact_id = 'd7d7d7d7-0000-4000-8000-000000000001'), array['cancelled:OPTED_OUT'],
  'every pending follow-up to that contact is cancelled');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000001');
select is((select count(*)::int from public.audit_logs where action = 'contact.opted_out'), 1, 'and it is audited');

---------------------------------------------------------------------------
-- Send-time checks, cancellation on reply, sweepers
---------------------------------------------------------------------------
reset role;
-- Fresh contact state for contact …01 (team opt-out undone directly, as a fixture).
update public.contacts set opted_out_at = null where id = 'd7d7d7d7-0000-4000-8000-000000000001';
insert into public.scheduled_messages
  (id, tenant_id, conversation_id, contact_id, kind, body, template_id, template_params, send_at, cancel_on_reply, request_key)
values
  ('a7f00000-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000001', 'e7e7e7e7-0000-4000-8000-000000000001',
   'd7d7d7d7-0000-4000-8000-000000000001', 'text', 'Due now', null, '{}', now() - interval '1 minute', true, 'fixture-0001'),
  ('a7f00000-0000-4000-8000-000000000002', 'b7b7b7b7-0000-4000-8000-000000000001', 'e7e7e7e7-0000-4000-8000-000000000003',
   'd7d7d7d7-0000-4000-8000-000000000003', 'text', 'Window closed', null, '{}', now() - interval '1 minute', true, 'fixture-0002'),
  ('a7f00000-0000-4000-8000-000000000003', 'b7b7b7b7-0000-4000-8000-000000000001', 'e7e7e7e7-0000-4000-8000-000000000002',
   'd7d7d7d7-0000-4000-8000-000000000002', 'text', 'To opted out', null, '{}', now() - interval '1 minute', false, 'fixture-0003'),
  ('a7f00000-0000-4000-8000-000000000004', 'b7b7b7b7-0000-4000-8000-000000000001', 'e7e7e7e7-0000-4000-8000-000000000001',
   'd7d7d7d7-0000-4000-8000-000000000001', 'template', 'New offers this week!', 'a7e00000-0000-4000-8000-000000000002',
   '{}', now() + interval '3 days', false, 'fixture-0004'),
  ('a7f00000-0000-4000-8000-000000000005', 'b7b7b7b7-0000-4000-8000-000000000001', 'e7e7e7e7-0000-4000-8000-000000000001',
   'd7d7d7d7-0000-4000-8000-000000000001', 'text', 'Cancel me on reply', null, '{}', now() + interval '1 hour', true, 'fixture-0005');

set local role helixa_worker;
select is((select array_agg(ref_id order by ref_id) from app.automation_due_work() where kind = 'followup'),
  array['a7f00000-0000-4000-8000-000000000001', 'a7f00000-0000-4000-8000-000000000002',
        'a7f00000-0000-4000-8000-000000000003']::uuid[], 'the sweeper lists due follow-ups only');
select is((select array_agg(ref_id order by ref_id) from app.automation_due_work() where kind = 'inbound'),
  array['f7f7f7f7-0000-4000-8000-000000000001', 'f7f7f7f7-0000-4000-8000-000000000002']::uuid[],
  'and customer messages automation has not processed');

select set_config('app.tenant_id', 'b7b7b7b7-0000-4000-8000-000000000001', true);
select is((select outcome from app.claim_follow_up('a7f00000-0000-4000-8000-000000000001')), 'sent', 'a due follow-up is sent');
select is((select m.source || ':' || m.purpose || ':' || m.status || ':' || m.body
           from public.scheduled_messages s join public.messages m on m.id = s.message_id
           where s.id = 'a7f00000-0000-4000-8000-000000000001'), 'system:follow_up:pending:Due now',
  'as a queued system message');
select is((select outcome from app.claim_follow_up('a7f00000-0000-4000-8000-000000000001')), 'noop',
  'a second claim does nothing (at most once)');
select is((select outcome from app.claim_follow_up('a7f00000-0000-4000-8000-000000000002')), 'skipped:WINDOW_CLOSED',
  'text follow-ups are skipped once the window has closed');
select is((select outcome from app.claim_follow_up('a7f00000-0000-4000-8000-000000000003')), 'skipped:OPTED_OUT',
  'follow-ups to an opted-out contact are skipped at send time');
select is((select outcome from app.claim_follow_up('a7f00000-0000-4000-8000-000000000004')), 'not_due',
  'future follow-ups are not sent early');
select is((select count(*)::int from public.messages m join public.conversations c on c.id = m.conversation_id
           where c.contact_id = 'd7d7d7d7-0000-4000-8000-000000000002' and m.direction = 'outbound'
             and coalesce(m.purpose, '') <> 'opt_out_confirmation'), 0,
  'nothing but the confirmation was ever queued to the opted-out contact');

select is(app.worker_set_marketing_preference('d7d7d7d7-0000-4000-8000-000000000001', true, now()), true,
  'Meta marketing stop is recorded');
select is((select status || ':' || reason from public.scheduled_messages where id = 'a7f00000-0000-4000-8000-000000000004'),
  'cancelled:MARKETING_OPTED_OUT', 'and cancels pending marketing follow-ups');

insert into public.messages (tenant_id, conversation_id, direction, source, body, status)
values ('b7b7b7b7-0000-4000-8000-000000000001', 'e7e7e7e7-0000-4000-8000-000000000001', 'inbound', 'customer', 'thanks', 'received');
select is((select status || ':' || reason from public.scheduled_messages where id = 'a7f00000-0000-4000-8000-000000000005'),
  'cancelled:CUSTOMER_REPLIED', 'a customer reply cancels follow-ups marked cancel-on-reply');

-- Dedupe ledger and AI gating
select lives_ok($$ insert into public.automation_runs (tenant_id, dedupe_key, kind, conversation_id, message_id, outcome, ai_allowed)
  values ('b7b7b7b7-0000-4000-8000-000000000001', 'inbound:f7f7f7f7-0000-4000-8000-000000000001', 'inbound',
          'e7e7e7e7-0000-4000-8000-000000000001', 'f7f7f7f7-0000-4000-8000-000000000001', 'processed', false) $$,
  'worker records an automation decision');
select throws_ok($$ insert into public.automation_runs (tenant_id, dedupe_key, kind, outcome, ai_allowed)
  values ('b7b7b7b7-0000-4000-8000-000000000001', 'inbound:f7f7f7f7-0000-4000-8000-000000000001', 'inbound', 'again', true) $$,
  '23505', null, 'the same decision cannot be made twice');
select throws_ok($$ insert into public.automation_runs (tenant_id, dedupe_key, kind, outcome)
  values ('b7b7b7b7-0000-4000-8000-000000000002', 'welcome:x', 'welcome', 'sent') $$,
  '42501', null, 'worker cannot write another tenant''s ledger');
select ok(not exists (select 1 from app.automation_due_work() where ref_id = 'f7f7f7f7-0000-4000-8000-000000000001'),
  'processed messages leave the automation sweeper');

reset role;
insert into public.assistant_configurations (tenant_id, enabled) values ('b7b7b7b7-0000-4000-8000-000000000001', true)
  on conflict (tenant_id) do update set enabled = true;
-- Leave f7…01 as the latest customer message of the conversation.
delete from public.messages where conversation_id = 'e7e7e7e7-0000-4000-8000-000000000001' and body = 'thanks';
set local role helixa_worker;
select ok(not exists (select 1 from app.ai_due_work() where message_id = 'f7f7f7f7-0000-4000-8000-000000000001'),
  'the AI sweeper skips messages automation kept from the AI');

---------------------------------------------------------------------------
-- Leads and isolation
---------------------------------------------------------------------------
select set_config('app.tenant_id', 'b7b7b7b7-0000-4000-8000-000000000001', true);
select lives_ok($$ insert into public.leads (id, tenant_id, contact_id, conversation_id, fields)
  values ('a7d00000-0000-4000-8000-000000000001', 'b7b7b7b7-0000-4000-8000-000000000001',
          'd7d7d7d7-0000-4000-8000-000000000001', 'e7e7e7e7-0000-4000-8000-000000000001',
          (select lead_fields from public.automation_settings)) $$, 'worker starts a lead capture');
select throws_ok($$ insert into public.leads (tenant_id, contact_id, conversation_id)
  values ('b7b7b7b7-0000-4000-8000-000000000001', 'd7d7d7d7-0000-4000-8000-000000000001',
          'e7e7e7e7-0000-4000-8000-000000000001') $$, '23505', null, 'one active capture per conversation');

reset role;
set local role authenticated;
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000004');
select lives_ok($$ select public.update_lead_status('a7d00000-0000-4000-8000-000000000001', 'qualified') $$,
  'agents update lead status');
select throws_ok($$ select public.update_lead_status('a7d00000-0000-4000-8000-000000000001', 'hot') $$,
  '23514', null, 'unknown statuses are rejected');
select pg_temp.as_user('a7a7a7a7-0000-4000-8000-000000000009');
select is((select count(*)::int from public.leads) + (select count(*)::int from public.scheduled_messages)
          + (select count(*)::int from public.contact_consents) + (select count(*)::int from public.automation_runs)
          + (select count(*)::int from public.whatsapp_templates) + (select count(*)::int from public.automation_settings)
          + (select count(*)::int from public.keyword_rules), 0,
  'another workspace sees none of this workspace''s automation data');
select throws_ok($$ select public.update_lead_status('a7d00000-0000-4000-8000-000000000001', 'won') $$,
  'HX003', null, 'and cannot change its leads');
select throws_ok($$ select public.cancel_follow_up('a7f00000-0000-4000-8000-000000000004') $$,
  'HX003', null, 'or cancel its follow-ups');

select * from finish();
rollback;
