-- Phase 6: AI engine.
--   * assistant_configurations: per-tenant assistant settings. Tenant text (business
--     description, instructions) is placed BELOW the fixed platform rules in the
--     prompt and can never override them. Limits are platform-managed (Phase 8 plans),
--     not editable by tenants.
--   * ai_usage_records: one row per AI decision (model, tokens, latency, retrieval
--     refs, cost estimate, outcome, guard flags). The unique trigger message makes
--     the reply job idempotent: a retried or duplicated job cannot answer twice.
--   * app.ai_handover(): hand a conversation to a human under the same lock and
--     version check as app.ai_begin_reply(), so it can never undo a human action.
--   * app.ai_due_work(): customer messages whose AI job was lost (Redis down).

-------------------------------------------------------------------------------
-- assistant_configurations
-------------------------------------------------------------------------------
create table public.assistant_configurations (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  -- Off until a manager turns it on: nothing is ever sent by AI by default.
  enabled boolean not null default false,
  display_name text not null default 'Assistant' check (char_length(display_name) between 1 and 60),
  tone text not null default 'friendly' check (tone in ('friendly', 'professional', 'concise')),
  reply_language_mode text not null default 'match_customer'
    check (reply_language_mode in ('match_customer', 'fixed')),
  fixed_language text not null default 'en' check (fixed_language in ('en', 'si', 'singlish')),
  business_description text not null default '' check (char_length(business_description) <= 1500),
  tenant_instructions text not null default '' check (char_length(tenant_instructions) <= 2000),
  -- When the knowledge does not cover a question: ask a clarifying question, or hand over.
  weak_context_action text not null default 'handover' check (weak_context_action in ('handover', 'clarify')),
  send_handover_message boolean not null default true,
  handover_message text check (handover_message is null or char_length(handover_message) between 1 and 500),
  -- Platform-managed limits (per calendar month in the workspace time zone).
  monthly_reply_limit integer not null default 1000 check (monthly_reply_limit >= 0),
  monthly_token_limit bigint not null default 5000000 check (monthly_token_limit >= 0),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger assistant_configurations_set_updated_at before update on public.assistant_configurations
  for each row execute function app.set_updated_at();

alter table public.assistant_configurations enable row level security;
revoke all on public.assistant_configurations from anon, authenticated;
grant select on public.assistant_configurations to authenticated;
create policy assistant_configurations_select on public.assistant_configurations for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
grant select on public.assistant_configurations to helixa_worker;
create policy assistant_configurations_worker on public.assistant_configurations for select to helixa_worker
  using (tenant_id = app.worker_tenant());

-------------------------------------------------------------------------------
-- ai_usage_records
-------------------------------------------------------------------------------
create table public.ai_usage_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  kind text not null check (kind in ('reply', 'test')),
  conversation_id uuid,
  -- The customer message that triggered a reply (unique per tenant for kind 'reply').
  trigger_message_id uuid,
  reply_message_id uuid,
  -- Who ran a test-console question.
  actor_user_id uuid references auth.users (id) on delete set null,
  provider text not null check (char_length(provider) <= 32),
  model text not null check (char_length(model) <= 64),
  embedding_model text check (char_length(embedding_model) <= 64),
  -- true when a LOCAL MOCK produced this (never a real AI model).
  mock boolean not null,
  outcome text not null check (outcome in (
    'sent', 'clarify', 'handover', 'blocked', 'superseded', 'skipped_limit', 'error', 'test'
  )),
  language text check (language in ('en', 'si', 'singlish')),
  input_tokens integer not null default 0 check (input_tokens >= 0),
  cached_tokens integer not null default 0 check (cached_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  embedding_tokens integer not null default 0 check (embedding_tokens >= 0),
  latency_ms integer check (latency_ms >= 0),
  -- Estimate from the published price list; null when the model's price is unknown.
  cost_usd numeric(12, 6) check (cost_usd >= 0),
  -- [{chunk_id, source_id, similarity, cited}] — references only, never passage text.
  retrieval jsonb not null default '[]'::jsonb
    check (jsonb_typeof(retrieval) = 'array' and pg_column_size(retrieval) <= 8192),
  flags text[] not null default '{}' check (cardinality(flags) <= 20),
  error_code text check (char_length(error_code) <= 64),
  created_at timestamptz not null default clock_timestamp(),
  check ((kind = 'reply') = (trigger_message_id is not null)),
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id)
    on delete set null (conversation_id)
);
create unique index ai_usage_records_trigger on public.ai_usage_records (tenant_id, trigger_message_id)
  where kind = 'reply';
create index ai_usage_records_tenant_created on public.ai_usage_records (tenant_id, created_at desc);

alter table public.ai_usage_records enable row level security;
revoke all on public.ai_usage_records from anon, authenticated;
grant select on public.ai_usage_records to authenticated;
create policy ai_usage_records_select on public.ai_usage_records for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
grant select, insert on public.ai_usage_records to helixa_worker;
create policy ai_usage_records_worker on public.ai_usage_records for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());

-------------------------------------------------------------------------------
-- conversation_events: AI handovers
-------------------------------------------------------------------------------
alter table public.conversation_events drop constraint conversation_events_kind_check;
alter table public.conversation_events add constraint conversation_events_kind_check check (kind in (
  'assigned', 'unassigned', 'status_changed', 'taken_over', 'ai_resumed',
  'handover_agent_reply', 'handover_business_app', 'ai_handover'
));

-------------------------------------------------------------------------------
-- Usage this month (workspace time zone). SECURITY INVOKER: RLS decides what
-- the caller (a member, or the tenant-bound worker) can count.
-------------------------------------------------------------------------------
create function app.ai_month_usage(p_tenant uuid)
returns table (replies bigint, tokens bigint, cost_usd numeric, period_start timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  with tz as (
    select coalesce((select s.timezone from public.tenant_settings s where s.tenant_id = p_tenant), 'UTC') as name
  ), start as (
    select (date_trunc('month', now() at time zone tz.name) at time zone tz.name) as at from tz
  )
  select
    count(*) filter (where u.kind = 'reply' and u.outcome not in ('skipped_limit', 'superseded')),
    coalesce(sum(u.input_tokens + u.output_tokens + u.embedding_tokens), 0)::bigint,
    coalesce(sum(u.cost_usd), 0),
    (select at from start)
  from public.ai_usage_records u
  where u.tenant_id = p_tenant and u.created_at >= (select at from start);
$$;
revoke all on function app.ai_month_usage(uuid) from public, anon;
grant execute on function app.ai_month_usage(uuid) to authenticated, helixa_worker;

-------------------------------------------------------------------------------
-- Worker: hand a conversation to a human (same guard as app.ai_begin_reply).
-- Returns false (and changes nothing) if a human already acted.
-------------------------------------------------------------------------------
create function app.ai_handover(
  p_conversation uuid, p_expected_version integer, p_reason text, p_notice text default null
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conv public.conversations;
begin
  if p_reason not in ('no_information', 'customer_request', 'complaint', 'sensitive', 'other',
                      'guard_blocked', 'limit_reached', 'ai_unavailable') then
    raise exception using errcode = '22023', message = 'Unknown handover reason.';
  end if;
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if v_conv.id is null or v_conv.control_mode <> 'ai' or v_conv.version <> p_expected_version
     or v_conv.status = 'resolved' then
    return false;
  end if;
  update public.conversations set control_mode = 'human', version = version + 1 where id = v_conv.id;
  insert into public.conversation_events (tenant_id, conversation_id, kind, metadata)
  values (v_conv.tenant_id, v_conv.id, 'ai_handover', jsonb_build_object('reason', p_reason));
  -- Optional notice to the customer: a fixed text, not AI output, so it is sent as
  -- a system message (inside the 24h window only).
  if p_notice is not null and v_conv.last_inbound_at > now() - interval '24 hours' then
    insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status)
    values (v_conv.tenant_id, v_conv.id, 'outbound', 'system', 'text', left(p_notice, 500), 'pending');
    update public.conversations
       set last_message_at = now(), last_message_preview = left(p_notice, 200)
     where id = v_conv.id;
  end if;
  return true;
end;
$$;
revoke all on function app.ai_handover(uuid, integer, text, text) from public;
grant execute on function app.ai_handover(uuid, integer, text, text) to helixa_worker;

-------------------------------------------------------------------------------
-- Sweeper: the latest customer message of an AI-controlled conversation that got
-- no AI decision (its job was lost). Only recent ones: an old question is better
-- left to a human than answered late.
-------------------------------------------------------------------------------
create function app.ai_due_work()
returns table (tenant_id uuid, conversation_id uuid, message_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select c.tenant_id, c.id, m.id
    from public.conversations c
    join public.assistant_configurations a on a.tenant_id = c.tenant_id and a.enabled
    cross join lateral (
      select mm.id, mm.source from public.messages mm
       where mm.tenant_id = c.tenant_id and mm.conversation_id = c.id and mm.direction = 'inbound'
       order by mm.occurred_at desc, mm.created_at desc limit 1
    ) m
   where c.control_mode = 'ai' and c.status <> 'resolved'
     and c.last_inbound_at between now() - interval '30 minutes' and now() - interval '1 minute'
     and m.source = 'customer'
     and not exists (select 1 from public.ai_usage_records u
                      where u.tenant_id = c.tenant_id and u.kind = 'reply' and u.trigger_message_id = m.id)
   limit 200;
$$;
revoke all on function app.ai_due_work() from public, anon, authenticated;
grant execute on function app.ai_due_work() to helixa_worker, service_role;

-------------------------------------------------------------------------------
-- User RPC (assistant.manage: owner, admin)
-------------------------------------------------------------------------------
create function public.update_assistant_configuration(
  p_tenant uuid,
  p_enabled boolean,
  p_display_name text,
  p_tone text,
  p_reply_language_mode text,
  p_fixed_language text,
  p_business_description text,
  p_tenant_instructions text,
  p_weak_context_action text,
  p_send_handover_message boolean,
  p_handover_message text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.assistant_configurations;
  v_after public.assistant_configurations;
  v_changed text[] := '{}';
begin
  if auth.uid() is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;

  select * into v_before from public.assistant_configurations where tenant_id = p_tenant for update;

  insert into public.assistant_configurations as a (
    tenant_id, enabled, display_name, tone, reply_language_mode, fixed_language, business_description,
    tenant_instructions, weak_context_action, send_handover_message, handover_message, updated_by
  ) values (
    p_tenant, coalesce(p_enabled, false), btrim(p_display_name), p_tone, p_reply_language_mode,
    p_fixed_language, btrim(coalesce(p_business_description, '')), btrim(coalesce(p_tenant_instructions, '')),
    p_weak_context_action, coalesce(p_send_handover_message, true), nullif(btrim(p_handover_message), ''),
    auth.uid()
  )
  on conflict (tenant_id) do update set
    enabled = excluded.enabled,
    display_name = excluded.display_name,
    tone = excluded.tone,
    reply_language_mode = excluded.reply_language_mode,
    fixed_language = excluded.fixed_language,
    business_description = excluded.business_description,
    tenant_instructions = excluded.tenant_instructions,
    weak_context_action = excluded.weak_context_action,
    send_handover_message = excluded.send_handover_message,
    handover_message = excluded.handover_message,
    updated_by = excluded.updated_by
  returning * into v_after;

  -- Audit which fields changed (names only: tenant text is not copied into the log).
  if v_before.tenant_id is null then
    v_changed := array['created'];
  else
    if v_before.display_name is distinct from v_after.display_name then v_changed := array_append(v_changed, 'display_name'); end if;
    if v_before.tone is distinct from v_after.tone then v_changed := array_append(v_changed, 'tone'); end if;
    if v_before.reply_language_mode is distinct from v_after.reply_language_mode
       or v_before.fixed_language is distinct from v_after.fixed_language then
      v_changed := array_append(v_changed, 'language');
    end if;
    if v_before.business_description is distinct from v_after.business_description then
      v_changed := array_append(v_changed, 'business_description');
    end if;
    if v_before.tenant_instructions is distinct from v_after.tenant_instructions then
      v_changed := array_append(v_changed, 'instructions');
    end if;
    if v_before.weak_context_action is distinct from v_after.weak_context_action then
      v_changed := array_append(v_changed, 'weak_context_action');
    end if;
    if v_before.send_handover_message is distinct from v_after.send_handover_message
       or v_before.handover_message is distinct from v_after.handover_message then
      v_changed := array_append(v_changed, 'handover_message');
    end if;
  end if;

  if cardinality(v_changed) > 0 then
    perform app.audit(p_tenant, 'assistant.updated', 'assistant', p_tenant::text,
                      jsonb_build_object('fields', to_jsonb(v_changed)));
  end if;
  if coalesce(v_before.enabled, false) is distinct from v_after.enabled then
    perform app.audit(p_tenant, case when v_after.enabled then 'assistant.enabled' else 'assistant.disabled' end,
                      'assistant', p_tenant::text);
  end if;

  update public.onboarding_progress set completed_at = now(), completed_by = auth.uid()
   where tenant_id = p_tenant and step = 'assistant_configured' and completed_at is null;
end;
$$;
revoke all on function public.update_assistant_configuration(
  uuid, boolean, text, text, text, text, text, text, text, boolean, text
) from public, anon;
grant execute on function public.update_assistant_configuration(
  uuid, boolean, text, text, text, text, text, text, text, boolean, text
) to authenticated;

-------------------------------------------------------------------------------
-- Dashboard: this month's usage and outcomes (SECURITY INVOKER: members only see
-- their own workspace through RLS).
-------------------------------------------------------------------------------
create function public.ai_usage_summary(p_tenant uuid)
returns table (
  replies bigint, tokens bigint, cost_usd numeric, period_start timestamptz, outcomes jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.replies, m.tokens, m.cost_usd, m.period_start,
         coalesce((select jsonb_object_agg(o.outcome, o.n) from (
           select u.outcome, count(*) as n from public.ai_usage_records u
            where u.tenant_id = p_tenant and u.kind = 'reply' and u.created_at >= m.period_start
            group by u.outcome) o), '{}'::jsonb)
    from app.ai_month_usage(p_tenant) m;
$$;
revoke all on function public.ai_usage_summary(uuid) from public, anon;
grant execute on function public.ai_usage_summary(uuid) to authenticated;
