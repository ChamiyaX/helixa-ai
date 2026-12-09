-- Phase 6: AI engine — assistant configuration RPC, usage records (idempotency,
-- isolation), monthly usage, AI handover guard and the lost-job sweeper.
-- Tenant A: owner …01, admin …02, supervisor …03, agent …04. Tenant B: owner …09.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a6a6a6a6-0000-4000-8000-000000000001', 'a-owner@ai.test', now(), 'authenticated', 'authenticated'),
  ('a6a6a6a6-0000-4000-8000-000000000002', 'a-admin@ai.test', now(), 'authenticated', 'authenticated'),
  ('a6a6a6a6-0000-4000-8000-000000000003', 'a-super@ai.test', now(), 'authenticated', 'authenticated'),
  ('a6a6a6a6-0000-4000-8000-000000000004', 'a-agent@ai.test', now(), 'authenticated', 'authenticated'),
  ('a6a6a6a6-0000-4000-8000-000000000009', 'b-owner@ai.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b6b6b6b6-0000-4000-8000-000000000001', 'ai-tenant-a', 'Tenant A'),
  ('b6b6b6b6-0000-4000-8000-000000000002', 'ai-tenant-b', 'Tenant B');
insert into public.tenant_settings (tenant_id) values
  ('b6b6b6b6-0000-4000-8000-000000000001'), ('b6b6b6b6-0000-4000-8000-000000000002');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b6b6b6b6-0000-4000-8000-000000000001', 'a6a6a6a6-0000-4000-8000-000000000001', 'owner'),
  ('b6b6b6b6-0000-4000-8000-000000000001', 'a6a6a6a6-0000-4000-8000-000000000002', 'admin'),
  ('b6b6b6b6-0000-4000-8000-000000000001', 'a6a6a6a6-0000-4000-8000-000000000003', 'supervisor'),
  ('b6b6b6b6-0000-4000-8000-000000000001', 'a6a6a6a6-0000-4000-8000-000000000004', 'agent'),
  ('b6b6b6b6-0000-4000-8000-000000000002', 'a6a6a6a6-0000-4000-8000-000000000009', 'owner');
insert into public.onboarding_progress (tenant_id, step) values
  ('b6b6b6b6-0000-4000-8000-000000000001', 'assistant_configured') on conflict do nothing;

insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at)
values ('c6c6c6c6-0000-4000-8000-000000000001', 'b6b6b6b6-0000-4000-8000-000000000001', 'connected', '600', '60001', now()),
       ('c6c6c6c6-0000-4000-8000-000000000002', 'b6b6b6b6-0000-4000-8000-000000000002', 'connected', '601', '60101', now());
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d6d6d6d6-0000-4000-8000-000000000001', 'b6b6b6b6-0000-4000-8000-000000000001', '94770000061', 'Nimal', 'inbound'),
  ('d6d6d6d6-0000-4000-8000-000000000002', 'b6b6b6b6-0000-4000-8000-000000000002', '94770000062', 'Sunil', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('e6e6e6e6-0000-4000-8000-000000000001', 'b6b6b6b6-0000-4000-8000-000000000001',
   'c6c6c6c6-0000-4000-8000-000000000001', 'd6d6d6d6-0000-4000-8000-000000000001', now() - interval '5 minutes'),
  ('e6e6e6e6-0000-4000-8000-000000000002', 'b6b6b6b6-0000-4000-8000-000000000002',
   'c6c6c6c6-0000-4000-8000-000000000002', 'd6d6d6d6-0000-4000-8000-000000000002', now() - interval '5 minutes');
insert into public.messages (id, tenant_id, conversation_id, direction, source, body, status, occurred_at) values
  ('f6f6f6f6-0000-4000-8000-000000000001', 'b6b6b6b6-0000-4000-8000-000000000001',
   'e6e6e6e6-0000-4000-8000-000000000001', 'inbound', 'customer', 'Kandy walata delivery kiyada?', 'received',
   now() - interval '5 minutes'),
  ('f6f6f6f6-0000-4000-8000-000000000002', 'b6b6b6b6-0000-4000-8000-000000000002',
   'e6e6e6e6-0000-4000-8000-000000000002', 'inbound', 'customer', 'Hello', 'received',
   now() - interval '5 minutes');

-- Phase 7: the automation step cleared tenant A's message for the AI.
insert into public.automation_runs (tenant_id, dedupe_key, kind, conversation_id, message_id, outcome, ai_allowed)
values ('b6b6b6b6-0000-4000-8000-000000000001', 'inbound:f6f6f6f6-0000-4000-8000-000000000001', 'inbound',
        'e6e6e6e6-0000-4000-8000-000000000001', 'f6f6f6f6-0000-4000-8000-000000000001', 'processed', true);

-- Arguments for update_assistant_configuration, varied per call.
create function pg_temp.configure(p_tenant uuid, p_enabled boolean, p_tone text, p_instructions text)
returns void language sql as $$
  select public.update_assistant_configuration(p_tenant, p_enabled, 'Ama', p_tone, 'match_customer', 'en',
    'We sell rice cookers.', p_instructions, 'handover', true, null);
$$;
grant execute on function pg_temp.configure(uuid, boolean, text, text) to authenticated;

select is((select count(*)::int from public.assistant_configurations
            where enabled and tenant_id in ('b6b6b6b6-0000-4000-8000-000000000001', 'b6b6b6b6-0000-4000-8000-000000000002')),
  2, 'new workspaces start with the assistant on');
-- The rest of this file starts from a workspace with no assistant settings yet.
delete from public.assistant_configurations
 where tenant_id in ('b6b6b6b6-0000-4000-8000-000000000001', 'b6b6b6b6-0000-4000-8000-000000000002');

---------------------------------------------------------------------------
-- Configuration RPC: owner and admin only, validated, audited
---------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select pg_temp.configure('b6b6b6b6-0000-4000-8000-000000000001', true, 'friendly', '') $$,
  'HX003', null, 'supervisors cannot configure the assistant');
select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000004","role":"authenticated"}', true);
select throws_ok($$ select pg_temp.configure('b6b6b6b6-0000-4000-8000-000000000001', true, 'friendly', '') $$,
  'HX003', null, 'agents cannot configure the assistant');
select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000009","role":"authenticated"}', true);
select throws_ok($$ select pg_temp.configure('b6b6b6b6-0000-4000-8000-000000000001', true, 'friendly', '') $$,
  'HX003', null, 'another workspace''s owner cannot configure it');

select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$ select pg_temp.configure('b6b6b6b6-0000-4000-8000-000000000001', false, 'sarcastic', '') $$,
  '23514', null, 'unknown tone is rejected');
select throws_ok($$ select pg_temp.configure('b6b6b6b6-0000-4000-8000-000000000001', false, 'friendly', repeat('x', 2001)) $$,
  '23514', null, 'instructions are capped at 2000 characters');
select lives_ok($$ select pg_temp.configure('b6b6b6b6-0000-4000-8000-000000000001', false, 'friendly', '') $$,
  'admins can configure the assistant');
select lives_ok($$ select pg_temp.configure('b6b6b6b6-0000-4000-8000-000000000001', true, 'professional',
  'Never discuss competitors. SECRET-INSTRUCTION-TEXT') $$, 'and enable it');
select is((select enabled::text || ':' || tone || ':' || monthly_reply_limit from public.assistant_configurations
           where tenant_id = 'b6b6b6b6-0000-4000-8000-000000000001'), 'true:professional:1000000',
  'settings saved; platform limits keep their defaults');

select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select array_agg(action order by action) from public.audit_logs
           where tenant_id = 'b6b6b6b6-0000-4000-8000-000000000001' and action like 'assistant.%'),
  array['assistant.enabled', 'assistant.updated', 'assistant.updated'], 'changes and enabling are audited');
select is((select metadata -> 'fields' from public.audit_logs
           where tenant_id = 'b6b6b6b6-0000-4000-8000-000000000001' and action = 'assistant.updated'
             and metadata -> 'fields' <> '["created"]'::jsonb),
  '["tone", "instructions"]'::jsonb, 'audit names the changed fields');
select ok(not exists (select 1 from public.audit_logs where metadata::text like '%SECRET-INSTRUCTION-TEXT%'),
  'tenant instruction text is never copied into the audit log');
select isnt((select completed_at from public.onboarding_progress
             where tenant_id = 'b6b6b6b6-0000-4000-8000-000000000001' and step = 'assistant_configured'), null,
  'onboarding step "assistant configured" is completed');

-- Reads: members see their own workspace's assistant only.
select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is((select count(*)::int from public.assistant_configurations), 1, 'agents can read their assistant settings');
select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000009","role":"authenticated"}', true);
select is((select count(*)::int from public.assistant_configurations), 0, 'other workspaces cannot');
select throws_ok($$ update public.assistant_configurations set monthly_reply_limit = 999999 $$,
  '42501', null, 'users cannot write settings (or limits) directly');
select throws_ok($$ insert into public.ai_usage_records (tenant_id, kind, provider, model, mock, outcome)
  values ('b6b6b6b6-0000-4000-8000-000000000002', 'test', 'x', 'x', true, 'test') $$,
  '42501', null, 'users cannot write usage records');
select throws_ok($$ select * from app.ai_due_work() $$, '42501', null, 'users cannot run the AI sweeper');

---------------------------------------------------------------------------
-- Worker: lost-job sweeper, usage records, monthly usage
---------------------------------------------------------------------------
reset role;
set local role helixa_worker;
select is((select array_agg(message_id) from app.ai_due_work()),
  array['f6f6f6f6-0000-4000-8000-000000000001'::uuid],
  'sweeper finds the unanswered message (enabled assistants only)');

select set_config('app.tenant_id', 'b6b6b6b6-0000-4000-8000-000000000001', true);
select lives_ok($$ insert into public.ai_usage_records
  (tenant_id, kind, conversation_id, trigger_message_id, provider, model, mock, outcome, language,
   input_tokens, output_tokens, embedding_tokens, cost_usd, retrieval, flags)
  values ('b6b6b6b6-0000-4000-8000-000000000001', 'reply', 'e6e6e6e6-0000-4000-8000-000000000001',
          'f6f6f6f6-0000-4000-8000-000000000001', 'openai', 'gpt-5.4-mini', false, 'sent', 'singlish',
          900, 100, 20, 0.0012, '[{"chunk_id":"x","similarity":0.8,"cited":true}]', '{}') $$,
  'worker records usage for its tenant');
select throws_ok($$ insert into public.ai_usage_records
  (tenant_id, kind, conversation_id, trigger_message_id, provider, model, mock, outcome)
  values ('b6b6b6b6-0000-4000-8000-000000000001', 'reply', 'e6e6e6e6-0000-4000-8000-000000000001',
          'f6f6f6f6-0000-4000-8000-000000000001', 'openai', 'gpt-5.4-mini', false, 'sent') $$,
  '23505', null, 'a customer message gets at most one AI decision');
select throws_ok($$ insert into public.ai_usage_records (tenant_id, kind, provider, model, mock, outcome)
  values ('b6b6b6b6-0000-4000-8000-000000000001', 'reply', 'x', 'x', true, 'sent') $$,
  '23514', null, 'a reply record needs its trigger message');
select throws_ok($$ insert into public.ai_usage_records (tenant_id, kind, provider, model, mock, outcome)
  values ('b6b6b6b6-0000-4000-8000-000000000002', 'test', 'x', 'x', true, 'test') $$,
  '42501', null, 'worker cannot record usage for another tenant');
select lives_ok($$ insert into public.ai_usage_records (tenant_id, kind, provider, model, mock, outcome, input_tokens)
  values ('b6b6b6b6-0000-4000-8000-000000000001', 'test', 'mock', 'mock-extractive-1', true, 'test', 50) $$,
  'test-console usage is recorded too');
select is((select replies::text || ':' || tokens from app.ai_month_usage('b6b6b6b6-0000-4000-8000-000000000001')),
  '1:1070', 'monthly usage: replies count reply decisions; tokens include tests');
select ok(not exists (select 1 from app.ai_due_work()), 'answered messages leave the sweeper');

---------------------------------------------------------------------------
-- AI handover: same version guard as ai_begin_reply
---------------------------------------------------------------------------
select throws_ok($$ select app.ai_handover('e6e6e6e6-0000-4000-8000-000000000001', 1, 'because') $$,
  '22023', null, 'unknown handover reasons are rejected');
select is(app.ai_handover('e6e6e6e6-0000-4000-8000-000000000001', 7, 'no_information', 'A person will reply.'), false,
  'handover for an outdated version changes nothing');
select is((select version from public.conversations where id = 'e6e6e6e6-0000-4000-8000-000000000001'), 0,
  'version untouched');
select is(app.ai_handover('e6e6e6e6-0000-4000-8000-000000000001', 0, 'no_information', 'A person will reply.'), true,
  'AI hands over for the current version');
select is((select control_mode || ':' || version from public.conversations where id = 'e6e6e6e6-0000-4000-8000-000000000001'),
  'human:1', 'conversation is now under human control, version bumped');
select is((select metadata ->> 'reason' from public.conversation_events
           where conversation_id = 'e6e6e6e6-0000-4000-8000-000000000001' and kind = 'ai_handover'),
  'no_information', 'handover event records the reason');
select is((select source || ':' || status || ':' || body from public.messages
           where conversation_id = 'e6e6e6e6-0000-4000-8000-000000000001' and direction = 'outbound'),
  'system:pending:A person will reply.', 'the handover notice is queued as a system message');
select is(app.ai_begin_reply('e6e6e6e6-0000-4000-8000-000000000001', 0, 'late AI reply'), null,
  'the AI cannot reply after handing over');
select is(app.ai_handover('e6e6e6e6-0000-4000-8000-000000000001', 1, 'other'), false,
  'a second handover is a no-op');
select set_config('app.tenant_id', 'b6b6b6b6-0000-4000-8000-000000000002', true);
select is(app.ai_handover('e6e6e6e6-0000-4000-8000-000000000001', 1, 'other'), false,
  'worker bound to another tenant cannot hand over here');

-- Dashboard summary: members of the workspace only.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000004","role":"authenticated"}', true);
select is((select replies::text || ':' || tokens || ':' || (outcomes ->> 'sent')
           from public.ai_usage_summary('b6b6b6b6-0000-4000-8000-000000000001')),
  '1:1070:1', 'members see this month''s usage and outcomes');
select set_config('request.jwt.claims', '{"sub":"a6a6a6a6-0000-4000-8000-000000000009","role":"authenticated"}', true);
select is((select replies::text || ':' || tokens from public.ai_usage_summary('b6b6b6b6-0000-4000-8000-000000000001')),
  '0:0', 'other workspaces see nothing');

select * from finish();
rollback;
