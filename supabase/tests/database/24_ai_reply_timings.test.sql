-- Reply timings: durations only, written by the worker, summarised for the
-- platform's own monitoring; not callable from the web app.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.tenants (id, slug, name) values
  ('b6b6b6b6-6000-4000-8000-00000000000a', 'tim-tenant-a', 'Tim A'),
  ('b6b6b6b6-6000-4000-8000-00000000000b', 'tim-tenant-b', 'Tim B');

select has_column('public', 'ai_usage_records', 'timings', 'usage records keep stage timings');
select col_is_null('public', 'ai_usage_records', 'timings', 'old rows need no timings');

select ok(not has_function_privilege('anon', 'app.ai_reply_sent(uuid, integer)', 'execute'),
          'visitors cannot record a send');
select ok(not has_function_privilege('authenticated', 'app.ai_reply_sent(uuid, integer)', 'execute'),
          'members cannot record a send');
select ok(has_function_privilege('helixa_worker', 'app.ai_reply_sent(uuid, integer)', 'execute'),
          'the worker can record a send');
select ok(not has_function_privilege('anon', 'app.ai_latency_report(timestamptz, uuid, boolean)', 'execute'),
          'visitors cannot read the latency report');
select ok(not has_function_privilege('authenticated', 'app.ai_latency_report(timestamptz, uuid, boolean)', 'execute'),
          'members cannot read the latency report');
select ok(not has_table_privilege('helixa_worker', 'public.ai_usage_records', 'update'),
          'the worker still cannot rewrite usage records directly');

select throws_ok($$ insert into public.ai_usage_records
    (tenant_id, kind, trigger_message_id, provider, model, mock, outcome, timings)
  values ('b6b6b6b6-6000-4000-8000-00000000000a', 'reply', gen_random_uuid(), 'openai', 'm', false, 'sent', '[1]') $$,
  '23514', null, 'timings must be an object');

insert into public.ai_usage_records
    (tenant_id, kind, trigger_message_id, provider, model, mock, outcome, timings)
select 'b6b6b6b6-6000-4000-8000-00000000000a', 'reply', gen_random_uuid(), 'openai', 'm', false, 'sent',
       jsonb_build_object('openai_total_ms', n * 100, 'end_to_end_ms', n * 100 + 1000, 'passages', 6)
  from generate_series(1, 9) n;
-- Another workspace, a mock record and a record without timings.
insert into public.ai_usage_records
    (tenant_id, kind, trigger_message_id, provider, model, mock, outcome, timings) values
  ('b6b6b6b6-6000-4000-8000-00000000000b', 'reply', gen_random_uuid(), 'openai', 'm', false, 'sent',
   '{"openai_total_ms": 9000}'),
  ('b6b6b6b6-6000-4000-8000-00000000000a', 'reply', gen_random_uuid(), 'mock', 'm', true, 'sent',
   '{"openai_total_ms": 1}'),
  ('b6b6b6b6-6000-4000-8000-00000000000a', 'reply', gen_random_uuid(), 'openai', 'm', false, 'sent', null);

select results_eq(
  $$ select stage, replies, p50_ms, max_ms
       from app.ai_latency_report(now() - interval '1 hour', 'b6b6b6b6-6000-4000-8000-00000000000a') $$,
  $$ values ('end_to_end_ms', 9::bigint, 1500, 1900), ('openai_total_ms', 9::bigint, 500, 900) $$,
  'the report gives percentiles per stage for one workspace, without mock records or counters');
select is(
  (select replies from app.ai_latency_report(now() - interval '1 hour',
                                             'b6b6b6b6-6000-4000-8000-00000000000a', true)
    where stage = 'openai_total_ms'),
  10::bigint, 'mock records are included only when asked for');
select is(
  (select max_ms from app.ai_latency_report(now() - interval '1 hour') where stage = 'openai_total_ms'),
  9000, 'without a workspace the report covers the platform');

select * from finish();
rollback;
