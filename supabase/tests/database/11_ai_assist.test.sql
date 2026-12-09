-- AI help after a handover: settings RPC, agent-activity rule, race-safe assist reply.
-- Tenant A: owner …01, supervisor …03. Tenant B: owner …09.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a1a1a1a1-1100-4000-8000-000000000001', 'a-owner@assist.test', now(), 'authenticated', 'authenticated'),
  ('a1a1a1a1-1100-4000-8000-000000000003', 'a-super@assist.test', now(), 'authenticated', 'authenticated'),
  ('a1a1a1a1-1100-4000-8000-000000000009', 'b-owner@assist.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b1b1b1b1-1100-4000-8000-000000000001', 'assist-a', 'Tenant A'),
  ('b1b1b1b1-1100-4000-8000-000000000002', 'assist-b', 'Tenant B');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b1b1b1b1-1100-4000-8000-000000000001', 'a1a1a1a1-1100-4000-8000-000000000001', 'owner'),
  ('b1b1b1b1-1100-4000-8000-000000000001', 'a1a1a1a1-1100-4000-8000-000000000003', 'supervisor'),
  ('b1b1b1b1-1100-4000-8000-000000000002', 'a1a1a1a1-1100-4000-8000-000000000009', 'owner');
insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at)
values ('c1c1c1c1-1100-4000-8000-000000000001', 'b1b1b1b1-1100-4000-8000-000000000001', 'connected', '1100', '110001', now());
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d1d1d1d1-1100-4000-8000-000000000001', 'b1b1b1b1-1100-4000-8000-000000000001', '94770001101', 'Nimal', 'inbound');
-- With the team (human), version 3, customer wrote 2 minutes ago.
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at, control_mode, version)
values ('e1e1e1e1-1100-4000-8000-000000000001', 'b1b1b1b1-1100-4000-8000-000000000001',
        'c1c1c1c1-1100-4000-8000-000000000001', 'd1d1d1d1-1100-4000-8000-000000000001',
        now() - interval '2 minutes', 'human', 3);

---------------------------------------------------------------------------
-- Defaults and settings RPC
---------------------------------------------------------------------------
update public.assistant_configurations set enabled = true where tenant_id = 'b1b1b1b1-1100-4000-8000-000000000001';
select results_eq($$ select assist_after_handover, agent_idle_minutes from public.assistant_configurations
                      where tenant_id = 'b1b1b1b1-1100-4000-8000-000000000001' $$,
  $$ values (true, 10) $$, 'assist after handover is on by default, 10 idle minutes');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-1100-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.set_assistant_assist('b1b1b1b1-1100-4000-8000-000000000001', false, 5) $$,
  'HX003', null, 'supervisors cannot change the assist setting');
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-1100-4000-8000-000000000009","role":"authenticated"}', true);
select throws_ok($$ select public.set_assistant_assist('b1b1b1b1-1100-4000-8000-000000000001', false, 5) $$,
  'HX003', null, 'another workspace''s owner cannot change it');
select set_config('request.jwt.claims', '{"sub":"a1a1a1a1-1100-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ select public.set_assistant_assist('b1b1b1b1-1100-4000-8000-000000000001', true, 0) $$,
  '22023', null, 'idle minutes below 1 are rejected');
select throws_ok($$ select public.set_assistant_assist('b1b1b1b1-1100-4000-8000-000000000001', true, 1441) $$,
  '22023', null, 'idle minutes above 1440 are rejected');
select lives_ok($$ select public.set_assistant_assist('b1b1b1b1-1100-4000-8000-000000000001', true, 5) $$,
  'the owner can change it');
reset role;
select results_eq($$ select assist_after_handover, agent_idle_minutes, enabled from public.assistant_configurations
                      where tenant_id = 'b1b1b1b1-1100-4000-8000-000000000001' $$,
  $$ values (true, 5, true) $$, 'saved without touching the other assistant settings');
select ok(exists (select 1 from public.audit_logs where tenant_id = 'b1b1b1b1-1100-4000-8000-000000000001'
                    and action = 'assistant.updated'), 'the change is audited');
select throws_ok($$ insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status, ai_assist)
                    values ('b1b1b1b1-1100-4000-8000-000000000001', 'e1e1e1e1-1100-4000-8000-000000000001',
                            'outbound', 'agent', 'text', 'x', 'pending', true) $$,
  '23514', null, 'only AI messages can be assist replies');

---------------------------------------------------------------------------
-- Worker: assist reply
---------------------------------------------------------------------------
grant usage on schema extensions to helixa_worker;
set local role helixa_worker;
select set_config('app.tenant_id', 'b1b1b1b1-1100-4000-8000-000000000001', true);

select is(app.last_agent_activity('e1e1e1e1-1100-4000-8000-000000000001'), null, 'no team activity yet');
select is(app.ai_assist_reply('e1e1e1e1-1100-4000-8000-000000000001', 2, 'stale', 5), null,
  'a stale version is refused');
select isnt(app.ai_assist_reply('e1e1e1e1-1100-4000-8000-000000000001', 3, 'We deliver to Kandy.', 5), null,
  'with no team activity the assist reply is created');
select results_eq($$ select source, ai_assist, conversation_version from public.messages
                      where conversation_id = 'e1e1e1e1-1100-4000-8000-000000000001' and body = 'We deliver to Kandy.' $$,
  $$ values ('ai'::text, true, 3) $$, 'it is an AI message marked as assist');
select is((select control_mode from public.conversations where id = 'e1e1e1e1-1100-4000-8000-000000000001'),
  'human', 'the conversation stays with the team');

-- A team member replied 2 minutes ago: within the idle window, the AI stays silent.
insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status, created_at)
values ('b1b1b1b1-1100-4000-8000-000000000001', 'e1e1e1e1-1100-4000-8000-000000000001',
        'outbound', 'agent', 'text', 'Let me check.', 'sent', now() - interval '2 minutes');
select ok(app.last_agent_activity('e1e1e1e1-1100-4000-8000-000000000001') is not null, 'team activity is seen');
select is(app.ai_assist_reply('e1e1e1e1-1100-4000-8000-000000000001', 3, 'over the agent', 5), null,
  'no assist reply while a team member was active within the idle time');
select isnt(app.ai_assist_reply('e1e1e1e1-1100-4000-8000-000000000001', 3, 'after idle', 1), null,
  'after the idle time has passed it may answer again');

-- An explicit take-over counts as activity too.
insert into public.conversation_events (tenant_id, conversation_id, kind)
values ('b1b1b1b1-1100-4000-8000-000000000001', 'e1e1e1e1-1100-4000-8000-000000000001', 'taken_over');
select is(app.ai_assist_reply('e1e1e1e1-1100-4000-8000-000000000001', 3, 'after take-over', 1), null,
  'no assist reply right after a take-over');

-- Under AI control it is not an assist case (ai_begin_reply handles that).
reset role;
update public.conversations set control_mode = 'ai', version = 4 where id = 'e1e1e1e1-1100-4000-8000-000000000001';
set local role helixa_worker;
select set_config('app.tenant_id', 'b1b1b1b1-1100-4000-8000-000000000001', true);
select is(app.ai_assist_reply('e1e1e1e1-1100-4000-8000-000000000001', 4, 'x', 1), null,
  'no assist reply while the AI has the conversation');

-- Another tenant cannot see or write this conversation.
select set_config('app.tenant_id', 'b1b1b1b1-1100-4000-8000-000000000002', true);
select is(app.ai_assist_reply('e1e1e1e1-1100-4000-8000-000000000001', 4, 'cross', 1), null,
  'cross-tenant assist reply is refused');
select is(app.last_agent_activity('e1e1e1e1-1100-4000-8000-000000000001'), null,
  'cross-tenant activity is not visible');

reset role;
select * from finish();
rollback;
