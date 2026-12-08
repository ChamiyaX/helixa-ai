-- Response latency: where the time of one AI reply goes.
--
-- Until now only the model's own time was kept (latency_ms). `timings` holds
-- the duration of each stage of one reply, in milliseconds, plus a few
-- counters. It holds durations and counts only: never message text, phone
-- numbers or prompts. Old rows keep null. Nothing else changes; dropping the
-- column and the function undoes this migration.
--
-- Keys written by the worker (all optional):
--   queue_ms              customer message stored -> reply job started
--                         (includes the deliberate wait for follow-up messages)
--   conversation_load_ms  reading the conversation, settings and usage
--   embedding_ms          embedding the question (provider call)
--   vector_search_ms      finding the closest knowledge passages
--   retrieval_ms          the two above, as the reply waited for them
--   ordering_ms           reading the live catalog (0 when orders are off)
--   prompt_build_ms       building the prompt
--   openai_total_ms       the model call
--   postprocess_ms        checking the model's answer
--   processing_ms         reply job started -> decision about to be stored
--   whatsapp_send_ms      the provider call that sent the reply
--   end_to_end_ms         customer message stored -> reply sent
--   reasoning_tokens, passages, history_turns, attempt
alter table public.ai_usage_records
  add column timings jsonb
    check (timings is null or (jsonb_typeof(timings) = 'object' and pg_column_size(timings) <= 2048));

-- The reply's record is looked up by the message that was sent.
create index ai_usage_records_reply on public.ai_usage_records (reply_message_id)
  where reply_message_id is not null;

-- Called by the worker right after a reply was handed to WhatsApp. The worker
-- may only insert usage records, so this narrow function adds the two figures
-- that are known only then. It touches the worker's own tenant only.
create function app.ai_reply_sent(p_message uuid, p_send_ms integer)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.ai_usage_records u
     set timings = coalesce(u.timings, '{}'::jsonb) || jsonb_build_object(
           'whatsapp_send_ms', greatest(least(coalesce(p_send_ms, 0), 600000), 0),
           'end_to_end_ms', (
             select greatest(least(round(extract(epoch from clock_timestamp() - m.created_at) * 1000), 86400000), 0)::integer
               from public.messages m
              where m.id = u.trigger_message_id and m.tenant_id = u.tenant_id))
   where u.tenant_id = app.worker_tenant()
     and u.kind = 'reply'
     and u.reply_message_id = p_message
     and not coalesce(u.timings ? 'end_to_end_ms', false);
$$;
revoke all on function app.ai_reply_sent(uuid, integer) from public, anon, authenticated;
grant execute on function app.ai_reply_sent(uuid, integer) to helixa_worker;

-- Percentiles of every stage, for the platform's own monitoring (not exposed
-- to the web app). Run it from the SQL editor:
--   select * from app.ai_latency_report(now() - interval '24 hours');
create function app.ai_latency_report(
  p_since timestamptz, p_tenant uuid default null, p_include_mock boolean default false
)
returns table (stage text, replies bigint, p50_ms integer, p95_ms integer, p99_ms integer, max_ms integer)
language sql
stable
set search_path = ''
as $$
  select k.key, count(*),
         percentile_cont(0.5) within group (order by (k.value)::numeric)::integer,
         percentile_cont(0.95) within group (order by (k.value)::numeric)::integer,
         percentile_cont(0.99) within group (order by (k.value)::numeric)::integer,
         max((k.value)::numeric)::integer
    from public.ai_usage_records u
    cross join lateral jsonb_each_text(u.timings) k
   where u.kind = 'reply' and (p_include_mock or not u.mock) and u.timings is not null
     and u.created_at >= p_since
     and (p_tenant is null or u.tenant_id = p_tenant)
     and k.key like '%\_ms'
   group by k.key
   order by k.key;
$$;
revoke all on function app.ai_latency_report(timestamptz, uuid, boolean) from public, anon, authenticated;
