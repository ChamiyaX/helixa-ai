-- Phase 8: plans and limits, subscriptions, invoices and verified payment
-- events, usage reporting, service state (suspension / lapsed subscription),
-- and the platform admin RPCs (MFA required, audited).
--
-- Rules:
-- * Plan limits are enforced in the database (seats, knowledge sources,
--   storage) or read by the worker from here (AI replies and tokens).
-- * An invoice becomes paid only through app.apply_payment_event, from a
--   payment event that is either gateway-verified (signature checked by the
--   provider adapter) or a manual payment recorded by a platform admin with a
--   reference ("staff_attestation"). The two are stored and shown differently.
-- * Platform staff see tenant metadata and aggregates only. Customer content
--   (webhook payloads) needs a time-boxed support grant, and viewing is audited.

-------------------------------------------------------------------------------
-- Platform staff helpers
-------------------------------------------------------------------------------
-- Admin or support staff, with MFA (aal2) in this session.
create function app.is_platform_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
     and exists (select 1 from public.platform_admins p where p.user_id = (select auth.uid()));
$$;
grant execute on function app.is_platform_staff() to authenticated, service_role;

create function app.require_platform_admin()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.is_platform_admin() then
    raise exception using errcode = 'HX031', message = 'Platform admin with MFA required.';
  end if;
end;
$$;

create function app.require_platform_staff()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.is_platform_staff() then
    raise exception using errcode = 'HX031', message = 'Platform staff with MFA required.';
  end if;
end;
$$;
revoke all on function app.require_platform_admin(), app.require_platform_staff()
  from public, anon, authenticated;

-- Audit an action by platform staff (actor_type platform_admin).
create function app.admin_audit(
  p_tenant uuid,
  p_action text,
  p_target_type text default null,
  p_target_id text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.audit_logs (tenant_id, actor_user_id, actor_type, action, target_type, target_id, metadata)
  values (p_tenant, auth.uid(), 'platform_admin', p_action, p_target_type, p_target_id,
          coalesce(p_metadata, '{}'::jsonb));
$$;
revoke all on function app.admin_audit(uuid, text, text, text, jsonb) from public, anon, authenticated;

-- Staff can read the platform_admins list (to pick a support grantee).
create policy platform_admins_select_staff on public.platform_admins for select to authenticated
  using (app.is_platform_staff());

-------------------------------------------------------------------------------
-- Plans
-------------------------------------------------------------------------------
create table public.plans (
  id text primary key check (id ~ '^[a-z0-9_]{2,32}$'),
  name text not null check (char_length(btrim(name)) between 2 and 60),
  description text not null default '' check (char_length(description) <= 300),
  -- Price in minor units (cents). Operator-configured; 0 = free.
  price_minor bigint not null default 0 check (price_minor between 0 and 100000000000),
  currency text not null default 'LKR' check (currency ~ '^[A-Z]{3}$'),
  billing_interval text not null default 'month' check (billing_interval in ('month', 'year')),
  trial_days integer not null default 0 check (trial_days between 0 and 90),
  is_public boolean not null default true,
  is_active boolean not null default true,
  -- The plan new workspaces start on (exactly one).
  is_default boolean not null default false,
  position integer not null default 0 check (position between 0 and 1000),
  -- Limits: null = no plan limit (platform hard caps still apply).
  max_seats integer check (max_seats between 1 and 10000),
  max_ai_replies_month integer check (max_ai_replies_month between 0 and 100000000),
  max_ai_tokens_month bigint check (max_ai_tokens_month between 0 and 100000000000),
  max_knowledge_sources integer check (max_knowledge_sources between 0 and 1000),
  max_storage_mb integer check (max_storage_mb between 0 and 1000000),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not is_default or (is_active and trial_days > 0 or is_active and price_minor = 0))
);
create unique index plans_one_default on public.plans ((true)) where is_default;
create trigger plans_set_updated_at before update on public.plans
  for each row execute function app.set_updated_at();
comment on table public.plans is 'SaaS plans and their limits. Prices are configured by the operator.';

-- Example plans. Prices are placeholders: set real ones under /admin/plans.
insert into public.plans
  (id, name, description, price_minor, currency, trial_days, is_default, position,
   max_seats, max_ai_replies_month, max_ai_tokens_month, max_knowledge_sources, max_storage_mb)
values
  ('trial', 'Free trial', '14 days to try Helixa AI.', 0, 'LKR', 14, true, 0,
   5, 200, 1000000, 20, 100),
  ('starter', 'Starter', 'For a small shop with one or two people answering.', 500000, 'LKR', 0, false, 1,
   3, 1000, 5000000, 50, 500),
  ('growth', 'Growth', 'For a growing team.', 1500000, 'LKR', 0, false, 2,
   10, 5000, 25000000, 200, 2000),
  ('business', 'Business', 'For larger teams and higher volumes.', 4000000, 'LKR', 0, false, 3,
   30, 20000, 100000000, 500, 10000);

-------------------------------------------------------------------------------
-- Subscriptions (one per workspace)
-------------------------------------------------------------------------------
create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null unique references public.tenants (id) on delete cascade,
  plan_id text not null references public.plans (id),
  status text not null check (status in ('trialing', 'active', 'past_due', 'canceled', 'expired')),
  trial_ends_at timestamptz,
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  canceled_at timestamptz,
  provider text not null default 'manual' check (provider ~ '^[a-z0-9_]{2,32}$'),
  provider_customer_ref text check (char_length(provider_customer_ref) <= 128),
  provider_subscription_ref text check (char_length(provider_subscription_ref) <= 128),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  check (status <> 'trialing' or trial_ends_at is not null),
  check (current_period_end is null or current_period_start is null
         or current_period_end > current_period_start)
);
create trigger subscriptions_set_updated_at before update on public.subscriptions
  for each row execute function app.set_updated_at();

-- Every new workspace starts on the default plan (trial or free).
create function app.start_default_subscription()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan public.plans;
begin
  select * into v_plan from public.plans p where p.is_default;
  if v_plan.id is null then
    raise exception using errcode = 'P0001', message = 'No default plan configured.';
  end if;
  insert into public.subscriptions (tenant_id, plan_id, status, trial_ends_at, current_period_start)
  values (
    new.id, v_plan.id,
    case when v_plan.trial_days > 0 then 'trialing' else 'active' end,
    case when v_plan.trial_days > 0 then now() + make_interval(days => v_plan.trial_days) end,
    now()
  )
  on conflict (tenant_id) do nothing;
  return new;
end;
$$;
create trigger tenants_start_subscription after insert on public.tenants
  for each row execute function app.start_default_subscription();

insert into public.subscriptions (tenant_id, plan_id, status, trial_ends_at, current_period_start)
select t.id, 'trial', 'trialing', now() + interval '14 days', now() from public.tenants t
on conflict (tenant_id) do nothing;

-- What the subscription means right now (dates decide; no cron needed).
-- trialing | trial_ended | active | past_due | overdue | canceling | canceled | expired | none
create function app.subscription_state(p_tenant uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      when s.status = 'expired' then 'expired'
      when s.status = 'trialing' then
        case when s.trial_ends_at > now() then 'trialing' else 'trial_ended' end
      when s.status = 'canceled' then
        case when s.current_period_end > now() then 'canceling' else 'canceled' end
      when s.current_period_end is not null and s.current_period_end <= now() then
        case
          when s.cancel_at_period_end then 'canceled'
          -- 14 days' grace after the paid period ends.
          when s.current_period_end + interval '14 days' > now() then 'past_due'
          else 'overdue'
        end
      when s.cancel_at_period_end then 'canceling'
      when s.status = 'past_due' then 'past_due'
      else 'active'
    end
    from public.subscriptions s where s.tenant_id = p_tenant
  ), 'none');
$$;

-- active: everything works. paused: subscription lapsed — no AI replies and no
-- automated messages (STOP is still recorded; people can still reply).
-- suspended: the workspace was suspended — nothing is sent.
create function app.service_state(p_tenant uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when coalesce((select t.status from public.tenants t where t.id = p_tenant), 'suspended') <> 'active'
      then 'suspended'
    when app.subscription_state(p_tenant) in ('trialing', 'active', 'past_due', 'canceling') then 'active'
    else 'paused'
  end;
$$;

-- The workspace's plan limits (no row when there is no subscription: no plan limit).
create function app.tenant_limits(p_tenant uuid)
returns table (
  plan_id text,
  max_seats integer,
  max_ai_replies_month integer,
  max_ai_tokens_month bigint,
  max_knowledge_sources integer,
  max_storage_mb integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.max_seats, p.max_ai_replies_month, p.max_ai_tokens_month,
         p.max_knowledge_sources, p.max_storage_mb
    from public.subscriptions s join public.plans p on p.id = s.plan_id
   where s.tenant_id = p_tenant;
$$;

revoke all on function app.subscription_state(uuid), app.service_state(uuid), app.tenant_limits(uuid)
  from public, anon;
grant execute on function app.subscription_state(uuid), app.service_state(uuid), app.tenant_limits(uuid)
  to authenticated, helixa_worker;

-------------------------------------------------------------------------------
-- Limit enforcement
-------------------------------------------------------------------------------
-- Seats: members + pending invitations may not exceed the plan.
create function app.enforce_seat_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
  v_used integer;
begin
  select l.max_seats into v_max from app.tenant_limits(new.tenant_id) l;
  if v_max is null then return new; end if;
  -- Serialize seat changes per workspace.
  perform 1 from public.tenants t where t.id = new.tenant_id for update;
  v_used := (select count(*) from public.tenant_memberships m where m.tenant_id = new.tenant_id);
  if tg_table_name = 'tenant_invitations' then
    v_used := v_used + (select count(*) from public.tenant_invitations i
                         where i.tenant_id = new.tenant_id and i.accepted_at is null
                           and i.revoked_at is null and i.expires_at > now());
  end if;
  if v_used >= v_max then
    raise exception using errcode = 'HX027', message = 'Seat limit reached.';
  end if;
  return new;
end;
$$;
create trigger tenant_invitations_seat_limit before insert on public.tenant_invitations
  for each row execute function app.enforce_seat_limit();
create trigger tenant_memberships_seat_limit before insert on public.tenant_memberships
  for each row execute function app.enforce_seat_limit();

-- Knowledge sources: plan limit (platform hard cap 1000).
create or replace function app.check_knowledge_quota(p_tenant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  perform 1 from public.tenants t where t.id = p_tenant for update;
  select least(coalesce(l.max_knowledge_sources, 1000), 1000) into v_max from app.tenant_limits(p_tenant) l;
  v_max := coalesce(v_max, 1000);
  if (select count(*) from public.knowledge_sources s where s.tenant_id = p_tenant) >= v_max then
    raise exception using errcode = 'HX020', message = 'Knowledge source limit reached.';
  end if;
end;
$$;
revoke all on function app.check_knowledge_quota(uuid) from public, anon, authenticated;

-- Storage: uploaded files may not exceed the plan's storage.
create function app.enforce_storage_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  if new.file_size is null then return new; end if;
  select l.max_storage_mb into v_max from app.tenant_limits(new.tenant_id) l;
  if v_max is null then return new; end if;
  perform 1 from public.tenants t where t.id = new.tenant_id for update;
  if coalesce((select sum(s.file_size) from public.knowledge_sources s
                where s.tenant_id = new.tenant_id and s.id <> new.id), 0)
     + new.file_size > v_max::bigint * 1048576 then
    raise exception using errcode = 'HX029', message = 'Storage limit reached.';
  end if;
  return new;
end;
$$;
create trigger knowledge_sources_storage_limit before insert or update of file_size on public.knowledge_sources
  for each row execute function app.enforce_storage_limit();

-------------------------------------------------------------------------------
-- Invoices and payment events
-------------------------------------------------------------------------------
create sequence public.invoice_number_seq;

create table public.billing_invoices (
  id uuid primary key default gen_random_uuid(),
  -- Financial records are kept: a workspace with invoices cannot be hard-deleted.
  tenant_id uuid not null references public.tenants (id) on delete restrict,
  number text not null unique check (number ~ '^HX-[0-9]{4}-[0-9]{6}$'),
  plan_id text references public.plans (id),
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  amount_minor bigint not null check (amount_minor between 1 and 100000000000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  description text not null check (char_length(btrim(description)) between 2 and 300),
  period_start timestamptz not null,
  period_end timestamptz not null,
  issued_at timestamptz not null default now(),
  due_at timestamptz not null,
  paid_at timestamptz,
  paid_verification text check (paid_verification in ('gateway_signature', 'staff_attestation')),
  voided_at timestamptz,
  void_reason text check (char_length(void_reason) <= 300),
  provider text not null default 'manual' check (provider ~ '^[a-z0-9_]{2,32}$'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end > period_start),
  check ((status = 'paid') = (paid_at is not null and paid_verification is not null)),
  check ((status = 'void') = (voided_at is not null))
);
create index billing_invoices_tenant_idx on public.billing_invoices (tenant_id, issued_at desc);
create trigger billing_invoices_set_updated_at before update on public.billing_invoices
  for each row execute function app.set_updated_at();

create table public.payment_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider ~ '^[a-z0-9_]{2,32}$'),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 200),
  tenant_id uuid references public.tenants (id) on delete restrict,
  invoice_id uuid references public.billing_invoices (id) on delete restrict,
  type text not null check (type in ('payment_succeeded', 'payment_failed', 'refunded')),
  amount_minor bigint check (amount_minor >= 0),
  currency text check (currency ~ '^[A-Z]{3}$'),
  verification text not null check (verification in ('gateway_signature', 'staff_attestation')),
  -- What the event did: applied | amount_mismatch | invoice_not_open | recorded
  result text not null check (char_length(result) <= 32),
  -- Bank transfer / receipt reference (manual) or the gateway's payment id.
  reference text check (char_length(reference) <= 200),
  note text check (char_length(note) <= 500),
  recorded_by uuid references auth.users (id) on delete set null,
  received_at timestamptz not null default now(),
  unique (provider, provider_event_id)
);
create index payment_events_invoice_idx on public.payment_events (invoice_id, received_at desc);
create trigger payment_events_no_update before update or delete on public.payment_events
  for each row execute function app.prevent_audit_mutation();
comment on table public.payment_events is
  'Append-only. Only verified events (gateway signature, or a manual payment recorded by platform staff) are stored.';

-- Apply a verified payment event once. Never called with unverified data.
create function app.apply_payment_event(
  p_provider text,
  p_event_id text,
  p_invoice uuid,
  p_type text,
  p_amount_minor bigint,
  p_currency text,
  p_verification text,
  p_reference text,
  p_note text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.billing_invoices;
  v_result text;
  v_event uuid;
begin
  if p_verification not in ('gateway_signature', 'staff_attestation') then
    raise exception using errcode = '22023', message = 'Unverified payment events are not accepted.';
  end if;
  select * into v_inv from public.billing_invoices i where i.id = p_invoice for update;
  if v_inv.id is null then
    raise exception using errcode = 'HX032', message = 'Invoice not found.';
  end if;
  if exists (select 1 from public.payment_events e
              where e.provider = p_provider and e.provider_event_id = p_event_id) then
    return 'duplicate';
  end if;

  v_result := case
    when p_type <> 'payment_succeeded' then 'recorded'
    when v_inv.status <> 'open' then 'invoice_not_open'
    when p_amount_minor is distinct from v_inv.amount_minor
      or p_currency is distinct from v_inv.currency then 'amount_mismatch'
    else 'applied'
  end;

  insert into public.payment_events
    (provider, provider_event_id, tenant_id, invoice_id, type, amount_minor, currency,
     verification, result, reference, note, recorded_by)
  values (p_provider, p_event_id, v_inv.tenant_id, v_inv.id, p_type, p_amount_minor, p_currency,
          p_verification, v_result, p_reference, p_note, auth.uid())
  returning id into v_event;

  if v_result = 'applied' then
    update public.billing_invoices
       set status = 'paid', paid_at = now(), paid_verification = p_verification
     where id = v_inv.id;
    -- Paid: the subscription is active until the end of the invoiced period.
    update public.subscriptions s
       set status = 'active',
           plan_id = coalesce(v_inv.plan_id, s.plan_id),
           current_period_start = case
             when s.current_period_end is null or s.current_period_end < v_inv.period_end
               then v_inv.period_start else s.current_period_start end,
           current_period_end = greatest(coalesce(s.current_period_end, v_inv.period_end), v_inv.period_end),
           trial_ends_at = case when s.status = 'trialing' then least(s.trial_ends_at, now()) else s.trial_ends_at end,
           canceled_at = null,
           cancel_at_period_end = case when s.status = 'canceled' then false else s.cancel_at_period_end end
     where s.tenant_id = v_inv.tenant_id;
  end if;

  perform app.admin_audit(v_inv.tenant_id, 'billing.payment_' || v_result, 'invoice', v_inv.id::text,
    jsonb_build_object('number', v_inv.number, 'provider', p_provider, 'verification', p_verification,
                       'amount_minor', p_amount_minor, 'currency', p_currency));
  return v_result;
end;
$$;
revoke all on function app.apply_payment_event(text, text, uuid, text, bigint, text, text, text, text)
  from public, anon, authenticated;
grant execute on function app.apply_payment_event(text, text, uuid, text, bigint, text, text, text, text)
  to service_role;

-------------------------------------------------------------------------------
-- RLS
-------------------------------------------------------------------------------
alter table public.plans enable row level security;
alter table public.subscriptions enable row level security;
alter table public.billing_invoices enable row level security;
alter table public.payment_events enable row level security;

grant select on public.plans to authenticated;
create policy plans_select on public.plans for select to authenticated
  using (
    (is_public and is_active)
    or app.is_platform_staff()
    or exists (select 1 from public.subscriptions s
                where s.plan_id = plans.id and app.is_member(s.tenant_id))
  );

grant select on public.subscriptions to authenticated;
create policy subscriptions_select on public.subscriptions for select to authenticated
  using (app.is_member(tenant_id) or app.is_platform_staff());

-- Invoices: the workspace owner (billing) and platform staff.
grant select on public.billing_invoices to authenticated;
create policy billing_invoices_select on public.billing_invoices for select to authenticated
  using (app.has_role(tenant_id, array['owner']::public.tenant_role[]) or app.is_platform_staff());

grant select on public.payment_events to authenticated;
create policy payment_events_select on public.payment_events for select to authenticated
  using (app.has_role(tenant_id, array['owner']::public.tenant_role[]) or app.is_platform_staff());

-- The worker reads the subscription and plan of its own tenant.
grant select on public.subscriptions, public.plans to helixa_worker;
create policy subscriptions_worker on public.subscriptions for select to helixa_worker
  using (tenant_id = app.worker_tenant());
create policy plans_worker on public.plans for select to helixa_worker using (true);

-------------------------------------------------------------------------------
-- Usage
-------------------------------------------------------------------------------
-- Month start (in the workspace's time zone) for a date in that month.
create function app.month_bounds(p_tenant uuid, p_month date)
returns table (period_start timestamptz, period_end timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with tz as (
    select coalesce((select s.timezone from public.tenant_settings s where s.tenant_id = p_tenant), 'UTC') as name
  ), m as (
    select date_trunc('month', coalesce(p_month, (now() at time zone (select name from tz))::date))::timestamp as start
  )
  select (m.start at time zone tz.name), ((m.start + interval '1 month') at time zone tz.name)
    from m, tz;
$$;
revoke all on function app.month_bounds(uuid, date) from public, anon, authenticated;

-- Usage of one workspace in one month. AI, WhatsApp and storage are separate.
create function app.tenant_usage(p_tenant uuid, p_month date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with b as (select * from app.month_bounds(p_tenant, p_month))
  select jsonb_build_object(
    'period_start', (select period_start from b),
    'period_end', (select period_end from b),
    'seats', (select count(*) from public.tenant_memberships m where m.tenant_id = p_tenant),
    'pending_invitations', (select count(*) from public.tenant_invitations i
                             where i.tenant_id = p_tenant and i.accepted_at is null
                               and i.revoked_at is null and i.expires_at > now()),
    'ai', (select jsonb_build_object(
              'replies', count(*) filter (where u.kind = 'reply' and u.outcome in ('sent', 'clarify')),
              'decisions', count(*) filter (where u.kind = 'reply'),
              'tests', count(*) filter (where u.kind = 'test'),
              'input_tokens', coalesce(sum(u.input_tokens), 0),
              'output_tokens', coalesce(sum(u.output_tokens), 0),
              'embedding_tokens', coalesce(sum(u.embedding_tokens), 0),
              'cost_usd', coalesce(sum(u.cost_usd), 0),
              'cost_unknown', count(*) filter (where u.cost_usd is null and not u.mock))
            from public.ai_usage_records u, b
           where u.tenant_id = p_tenant and u.created_at >= b.period_start and u.created_at < b.period_end),
    'whatsapp', (select jsonb_build_object(
              'inbound', count(*) filter (where m.direction = 'inbound' and m.source = 'customer'),
              'outbound_api', count(*) filter (where m.direction = 'outbound'
                                                 and m.source in ('agent', 'ai', 'system')
                                                 and m.status in ('sent', 'delivered', 'read')),
              'outbound_templates', count(*) filter (where m.direction = 'outbound' and m.type = 'template'
                                                       and m.status in ('sent', 'delivered', 'read')),
              'outbound_failed', count(*) filter (where m.direction = 'outbound' and m.status = 'failed'),
              'business_app', count(*) filter (where m.source = 'business_app'))
            from public.messages m, b
           where m.tenant_id = p_tenant and m.created_at >= b.period_start and m.created_at < b.period_end),
    'webhook_events', (select count(*) from public.webhook_events w, b
                        where w.tenant_id = p_tenant and w.received_at >= b.period_start
                          and w.received_at < b.period_end),
    'knowledge_sources', (select count(*) from public.knowledge_sources s where s.tenant_id = p_tenant),
    'storage_bytes', (select coalesce(sum(s.file_size), 0) from public.knowledge_sources s
                       where s.tenant_id = p_tenant)
  );
$$;
revoke all on function app.tenant_usage(uuid, date) from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Workspace RPCs
-------------------------------------------------------------------------------
-- Plan, subscription, limits, usage and Meta billing arrangement (owner/admin).
create function public.billing_overview(p_tenant uuid, p_month date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  return (
    select jsonb_build_object(
      'plan', to_jsonb(p) - 'updated_by',
      'subscription', jsonb_build_object(
        'status', s.status, 'state', app.subscription_state(p_tenant),
        'trial_ends_at', s.trial_ends_at, 'current_period_start', s.current_period_start,
        'current_period_end', s.current_period_end, 'cancel_at_period_end', s.cancel_at_period_end,
        'canceled_at', s.canceled_at, 'provider', s.provider),
      'service', app.service_state(p_tenant),
      'meta_billing_mode', (select ts.meta_billing_mode from public.tenant_settings ts where ts.tenant_id = p_tenant),
      'usage', app.tenant_usage(p_tenant, p_month)
    )
    from public.subscriptions s join public.plans p on p.id = s.plan_id
    where s.tenant_id = p_tenant
  );
end;
$$;
revoke all on function public.billing_overview(uuid, date) from public, anon;
grant execute on function public.billing_overview(uuid, date) to authenticated;

-- Owner: cancel at the end of the period (or end the trial), or undo that.
create function public.set_subscription_cancellation(p_tenant uuid, p_cancel boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
begin
  if not app.has_role(p_tenant, array['owner']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if (select t.status from public.tenants t where t.id = p_tenant) <> 'active' then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  select * into v_sub from public.subscriptions s where s.tenant_id = p_tenant for update;
  if v_sub.id is null or v_sub.status = 'expired' then
    raise exception using errcode = 'HX032', message = 'No subscription to change.';
  end if;

  if v_sub.status = 'trialing' then
    if not p_cancel then
      raise exception using errcode = 'HX032', message = 'The trial was not canceled.';
    end if;
    -- Ending a trial takes effect at once.
    update public.subscriptions
       set status = 'canceled', canceled_at = now(), current_period_end = now(),
           current_period_start = least(coalesce(current_period_start, now()), now() - interval '1 second'),
           trial_ends_at = least(trial_ends_at, now())
     where id = v_sub.id;
  elsif v_sub.status = 'canceled' then
    if p_cancel or v_sub.current_period_end is null or v_sub.current_period_end <= now() then
      raise exception using errcode = 'HX032', message = 'Already canceled.';
    end if;
    update public.subscriptions set status = 'active', canceled_at = null, cancel_at_period_end = false
     where id = v_sub.id;
  else
    update public.subscriptions
       set cancel_at_period_end = p_cancel, canceled_at = case when p_cancel then now() end
     where id = v_sub.id;
  end if;
  perform app.audit(p_tenant, case when p_cancel then 'billing.cancel_requested' else 'billing.cancel_undone' end,
                    'subscription', v_sub.id::text, jsonb_build_object('plan', v_sub.plan_id));
end;
$$;
revoke all on function public.set_subscription_cancellation(uuid, boolean) from public, anon;
grant execute on function public.set_subscription_cancellation(uuid, boolean) to authenticated;

-------------------------------------------------------------------------------
-- Platform admin RPCs (MFA required; every change audited)
-------------------------------------------------------------------------------
create function public.admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_platform_staff();
  return jsonb_build_object(
    'tenants', (select jsonb_object_agg(status, n) from
                 (select t.status::text as status, count(*) as n from public.tenants t group by 1) x),
    'subscriptions', (select jsonb_object_agg(state, n) from
                 (select app.subscription_state(t.id) as state, count(*) as n from public.tenants t group by 1) y),
    'connections', (select jsonb_object_agg(status, n) from
                 (select w.status::text as status, count(*) as n from public.whatsapp_connections w group by 1) z),
    'webhooks_24h', (select jsonb_object_agg(status, n) from
                 (select w.status as status, count(*) as n from public.webhook_events w
                   where w.received_at > now() - interval '24 hours' group by 1) v),
    'open_invoices', (select count(*) from public.billing_invoices i where i.status = 'open'),
    'overdue_invoices', (select count(*) from public.billing_invoices i where i.status = 'open' and i.due_at < now()),
    'messages_pending', (select count(*) from public.messages m
                          where m.status in ('pending', 'sending') and m.created_at < now() - interval '5 minutes')
  );
end;
$$;

create function public.admin_tenants()
returns table (
  id uuid,
  slug text,
  name text,
  status text,
  created_at timestamptz,
  plan_id text,
  plan_name text,
  subscription_state text,
  service_state text,
  members bigint,
  connection_status text,
  connection_is_mock boolean,
  last_webhook_at timestamptz,
  connection_error text,
  ai_replies_month bigint,
  ai_cost_usd_month numeric,
  wa_outbound_month bigint,
  open_invoices bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_platform_staff();
  return query
  select t.id, t.slug, t.name, t.status::text, t.created_at, s.plan_id, p.name,
         app.subscription_state(t.id), app.service_state(t.id),
         (select count(*) from public.tenant_memberships m where m.tenant_id = t.id),
         w.status::text, w.is_mock, w.last_webhook_at, w.last_error_code,
         (select count(*) from public.ai_usage_records u
           where u.tenant_id = t.id and u.kind = 'reply' and u.outcome in ('sent', 'clarify')
             and u.created_at >= date_trunc('month', now())),
         (select coalesce(sum(u.cost_usd), 0) from public.ai_usage_records u
           where u.tenant_id = t.id and u.created_at >= date_trunc('month', now())),
         (select count(*) from public.messages m
           where m.tenant_id = t.id and m.direction = 'outbound' and m.source in ('agent', 'ai', 'system')
             and m.status in ('sent', 'delivered', 'read') and m.created_at >= date_trunc('month', now())),
         (select count(*) from public.billing_invoices i where i.tenant_id = t.id and i.status = 'open')
    from public.tenants t
    left join public.subscriptions s on s.tenant_id = t.id
    left join public.plans p on p.id = s.plan_id
    left join lateral (
      select c.status, c.is_mock, c.last_webhook_at, c.last_error_code
        from public.whatsapp_connections c where c.tenant_id = t.id
       order by (c.status = 'connected') desc, c.created_at desc limit 1
    ) w on true
   order by t.created_at desc;
end;
$$;

-- One workspace: details, subscription, usage (this or a given month), team size.
create function public.admin_tenant_detail(p_tenant uuid, p_month date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_platform_staff();
  return (
    select jsonb_build_object(
      'tenant', jsonb_build_object('id', t.id, 'slug', t.slug, 'name', t.name, 'status', t.status,
                                   'created_at', t.created_at),
      'subscription', to_jsonb(s) - 'updated_by',
      'subscription_state', app.subscription_state(t.id),
      'service_state', app.service_state(t.id),
      'meta_billing_mode', (select ts.meta_billing_mode from public.tenant_settings ts where ts.tenant_id = t.id),
      'usage', app.tenant_usage(t.id, p_month),
      'connections', coalesce((select jsonb_agg(jsonb_build_object(
          'id', c.id, 'status', c.status, 'status_reason', c.status_reason, 'is_mock', c.is_mock,
          'display_phone_number', c.display_phone_number, 'verified_name', c.verified_name,
          'is_on_biz_app', c.is_on_biz_app, 'connected_at', c.connected_at,
          'last_webhook_at', c.last_webhook_at, 'last_error_code', c.last_error_code,
          'last_error_message', c.last_error_message, 'history_sync_status', c.history_sync_status)
          order by c.created_at desc)
        from public.whatsapp_connections c where c.tenant_id = t.id), '[]'::jsonb),
      'owners', coalesce((select jsonb_agg(pr.email order by pr.email)
        from public.tenant_memberships m join public.profiles pr on pr.id = m.user_id
        where m.tenant_id = t.id and m.role = 'owner'), '[]'::jsonb)
    )
    from public.tenants t left join public.subscriptions s on s.tenant_id = t.id
    where t.id = p_tenant
  );
end;
$$;

create function public.admin_set_tenant_status(p_tenant uuid, p_status text, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.tenant_status;
begin
  perform app.require_platform_admin();
  if p_status not in ('active', 'suspended') then
    raise exception using errcode = '22023', message = 'Invalid status.';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 300 then
    raise exception using errcode = '22023', message = 'A reason is required.';
  end if;
  select t.status into v_old from public.tenants t where t.id = p_tenant for update;
  if v_old is null then
    raise exception using errcode = 'HX007', message = 'Workspace not found.';
  end if;
  if v_old::text = p_status then return; end if;
  update public.tenants set status = p_status::public.tenant_status where id = p_tenant;
  perform app.admin_audit(p_tenant,
    case when p_status = 'suspended' then 'tenant.suspended' else 'tenant.reactivated' end,
    'tenant', p_tenant::text, jsonb_build_object('reason', btrim(p_reason), 'from', v_old));
end;
$$;

create function public.admin_update_subscription(
  p_tenant uuid,
  p_plan text,
  p_status text,
  p_trial_ends_at timestamptz,
  p_current_period_end timestamptz,
  p_cancel_at_period_end boolean,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.subscriptions;
begin
  perform app.require_platform_admin();
  if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 300 then
    raise exception using errcode = '22023', message = 'A reason is required.';
  end if;
  if not exists (select 1 from public.plans p where p.id = p_plan) then
    raise exception using errcode = '22023', message = 'Unknown plan.';
  end if;
  if p_status not in ('trialing', 'active', 'past_due', 'canceled', 'expired') then
    raise exception using errcode = '22023', message = 'Invalid status.';
  end if;
  if p_status = 'trialing' and p_trial_ends_at is null then
    raise exception using errcode = '22023', message = 'A trial needs an end date.';
  end if;
  select * into v_old from public.subscriptions s where s.tenant_id = p_tenant for update;
  if v_old.id is null then
    raise exception using errcode = 'HX007', message = 'Workspace not found.';
  end if;
  update public.subscriptions
     set plan_id = p_plan,
         status = p_status,
         trial_ends_at = p_trial_ends_at,
         current_period_end = p_current_period_end,
         current_period_start = case
           when p_current_period_end is not null and (current_period_start is null or current_period_start >= p_current_period_end)
             then p_current_period_end - interval '1 month'
           else current_period_start end,
         cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
         canceled_at = case when p_status = 'canceled' then coalesce(canceled_at, now())
                            when coalesce(p_cancel_at_period_end, false) then coalesce(canceled_at, now()) end,
         updated_by = auth.uid()
   where id = v_old.id;
  perform app.admin_audit(p_tenant, 'subscription.updated', 'subscription', v_old.id::text,
    jsonb_build_object('reason', btrim(p_reason),
                       'from', jsonb_build_object('plan', v_old.plan_id, 'status', v_old.status),
                       'to', jsonb_build_object('plan', p_plan, 'status', p_status)));
end;
$$;

create function public.admin_save_plan(
  p_id text,
  p_name text,
  p_description text,
  p_price_minor bigint,
  p_currency text,
  p_billing_interval text,
  p_trial_days integer,
  p_is_public boolean,
  p_is_active boolean,
  p_position integer,
  p_max_seats integer,
  p_max_ai_replies_month integer,
  p_max_ai_tokens_month bigint,
  p_max_knowledge_sources integer,
  p_max_storage_mb integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existed boolean;
begin
  perform app.require_platform_admin();
  v_existed := exists (select 1 from public.plans p where p.id = p_id);
  if v_existed and not coalesce(p_is_active, true)
     and (select p.is_default from public.plans p where p.id = p_id) then
    raise exception using errcode = '22023', message = 'The default plan must stay active.';
  end if;
  insert into public.plans as p
    (id, name, description, price_minor, currency, billing_interval, trial_days, is_public, is_active,
     position, max_seats, max_ai_replies_month, max_ai_tokens_month, max_knowledge_sources, max_storage_mb,
     updated_by)
  values (p_id, btrim(p_name), coalesce(btrim(p_description), ''), p_price_minor, upper(p_currency),
          p_billing_interval, p_trial_days, p_is_public, p_is_active, p_position, p_max_seats,
          p_max_ai_replies_month, p_max_ai_tokens_month, p_max_knowledge_sources, p_max_storage_mb, auth.uid())
  on conflict (id) do update set
    name = excluded.name, description = excluded.description, price_minor = excluded.price_minor,
    currency = excluded.currency, billing_interval = excluded.billing_interval,
    trial_days = excluded.trial_days, is_public = excluded.is_public, is_active = excluded.is_active,
    position = excluded.position, max_seats = excluded.max_seats,
    max_ai_replies_month = excluded.max_ai_replies_month, max_ai_tokens_month = excluded.max_ai_tokens_month,
    max_knowledge_sources = excluded.max_knowledge_sources, max_storage_mb = excluded.max_storage_mb,
    updated_by = excluded.updated_by;
  perform app.admin_audit(null, case when v_existed then 'plan.updated' else 'plan.created' end,
    'plan', p_id, jsonb_build_object('price_minor', p_price_minor, 'currency', upper(p_currency),
      'limits', jsonb_build_object('seats', p_max_seats, 'ai_replies', p_max_ai_replies_month,
        'ai_tokens', p_max_ai_tokens_month, 'knowledge_sources', p_max_knowledge_sources,
        'storage_mb', p_max_storage_mb)));
end;
$$;

create function public.admin_create_invoice(
  p_tenant uuid,
  p_plan text,
  p_amount_minor bigint,
  p_currency text,
  p_description text,
  p_period_start timestamptz,
  p_period_end timestamptz,
  p_due_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_number text;
begin
  perform app.require_platform_admin();
  if not exists (select 1 from public.tenants t where t.id = p_tenant) then
    raise exception using errcode = 'HX007', message = 'Workspace not found.';
  end if;
  v_number := 'HX-' || to_char(now() at time zone 'UTC', 'YYYY') || '-'
              || lpad(nextval('public.invoice_number_seq')::text, 6, '0');
  insert into public.billing_invoices
    (tenant_id, number, plan_id, amount_minor, currency, description, period_start, period_end, due_at,
     created_by)
  values (p_tenant, v_number, p_plan, p_amount_minor, upper(p_currency), btrim(p_description),
          p_period_start, p_period_end, p_due_at, auth.uid())
  returning id into v_id;
  perform app.admin_audit(p_tenant, 'billing.invoice_created', 'invoice', v_id::text,
    jsonb_build_object('number', v_number, 'amount_minor', p_amount_minor, 'currency', upper(p_currency)));
  return v_id;
end;
$$;

create function public.admin_void_invoice(p_invoice uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.billing_invoices;
begin
  perform app.require_platform_admin();
  if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 300 then
    raise exception using errcode = '22023', message = 'A reason is required.';
  end if;
  select * into v_inv from public.billing_invoices i where i.id = p_invoice for update;
  if v_inv.id is null or v_inv.status <> 'open' then
    raise exception using errcode = 'HX032', message = 'Only open invoices can be voided.';
  end if;
  update public.billing_invoices set status = 'void', voided_at = now(), void_reason = btrim(p_reason)
   where id = v_inv.id;
  perform app.admin_audit(v_inv.tenant_id, 'billing.invoice_voided', 'invoice', v_inv.id::text,
    jsonb_build_object('number', v_inv.number, 'reason', btrim(p_reason)));
end;
$$;

-- A payment received outside a gateway (e.g. bank transfer), confirmed by a
-- platform admin with a reference. Idempotent by request key.
create function public.admin_record_manual_payment(
  p_invoice uuid,
  p_amount_minor bigint,
  p_currency text,
  p_reference text,
  p_note text,
  p_request_key text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_platform_admin();
  if char_length(btrim(coalesce(p_reference, ''))) not between 3 and 200 then
    raise exception using errcode = '22023', message = 'A payment reference is required.';
  end if;
  if char_length(coalesce(p_request_key, '')) not between 8 and 100 then
    raise exception using errcode = '22023', message = 'Invalid request.';
  end if;
  return app.apply_payment_event('manual', 'manual:' || p_request_key, p_invoice, 'payment_succeeded',
    p_amount_minor, upper(p_currency), 'staff_attestation', btrim(p_reference), nullif(btrim(p_note), ''));
end;
$$;

create function public.admin_grant_support_access(
  p_tenant uuid,
  p_admin_user uuid,
  p_reason text,
  p_hours integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.require_platform_admin();
  if char_length(btrim(coalesce(p_reason, ''))) not between 10 and 300 then
    raise exception using errcode = '22023', message = 'Describe why access is needed (10+ characters).';
  end if;
  if p_hours is null or p_hours not between 1 and 72 then
    raise exception using errcode = '22023', message = 'Access lasts 1 to 72 hours.';
  end if;
  if not exists (select 1 from public.platform_admins p where p.user_id = p_admin_user) then
    raise exception using errcode = '22023', message = 'Access can only be given to platform staff.';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant) then
    raise exception using errcode = 'HX007', message = 'Workspace not found.';
  end if;
  insert into public.support_access_grants (tenant_id, admin_user_id, reason, expires_at, created_by)
  values (p_tenant, p_admin_user, btrim(p_reason), now() + make_interval(hours => p_hours), auth.uid())
  returning id into v_id;
  perform app.admin_audit(p_tenant, 'support.access_granted', 'support_grant', v_id::text,
    jsonb_build_object('grantee', p_admin_user, 'hours', p_hours, 'reason', btrim(p_reason)));
  return v_id;
end;
$$;

create function public.admin_revoke_support_access(p_grant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_g public.support_access_grants;
begin
  perform app.require_platform_admin();
  select * into v_g from public.support_access_grants g where g.id = p_grant for update;
  if v_g.id is null or v_g.revoked_at is not null then return; end if;
  update public.support_access_grants set revoked_at = now() where id = v_g.id;
  perform app.admin_audit(v_g.tenant_id, 'support.access_revoked', 'support_grant', v_g.id::text, '{}'::jsonb);
end;
$$;

-- Webhook events: metadata only (no payload) for staff.
create function public.admin_webhook_events(p_tenant uuid, p_status text, p_limit integer default 100)
returns table (
  id uuid,
  received_at timestamptz,
  field text,
  tenant_id uuid,
  tenant_slug text,
  phone_number_id text,
  status text,
  attempts integer,
  last_error text,
  processed_at timestamptz,
  payload_bytes integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_platform_staff();
  return query
  select w.id, w.received_at, w.field, w.tenant_id, t.slug, w.phone_number_id, w.status, w.attempts,
         w.last_error, w.processed_at, pg_column_size(w.payload)
    from public.webhook_events w left join public.tenants t on t.id = w.tenant_id
   where (p_tenant is null or w.tenant_id = p_tenant)
     and (p_status is null or w.status = p_status)
   order by w.received_at desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;

-- The payload holds customer content: only with a support grant for that
-- workspace (or a platform admin for events that reached no workspace). Audited.
create function public.admin_webhook_event_payload(p_event uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_w public.webhook_events;
begin
  perform app.require_platform_staff();
  select * into v_w from public.webhook_events w where w.id = p_event;
  if v_w.id is null then
    raise exception using errcode = 'HX007', message = 'Event not found.';
  end if;
  if v_w.tenant_id is not null and not app.has_support_grant(v_w.tenant_id) then
    raise exception using errcode = 'HX033', message = 'A support access grant is required.';
  end if;
  if v_w.tenant_id is null and not app.is_platform_admin() then
    raise exception using errcode = 'HX031', message = 'Platform admin required.';
  end if;
  perform app.admin_audit(v_w.tenant_id, 'support.webhook_payload_viewed', 'webhook_event', v_w.id::text,
                          jsonb_build_object('field', v_w.field));
  return v_w.payload;
end;
$$;

-- Usage and cost per workspace for one month (UTC month for the report;
-- each workspace's own month boundaries are in its time zone).
create function public.admin_usage_report(p_month date)
returns table (
  tenant_id uuid,
  slug text,
  name text,
  plan_id text,
  usage jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_platform_staff();
  return query
  select t.id, t.slug, t.name, s.plan_id, app.tenant_usage(t.id, coalesce(p_month, current_date))
    from public.tenants t left join public.subscriptions s on s.tenant_id = t.id
   order by t.name;
end;
$$;

revoke all on function
  public.admin_overview(),
  public.admin_tenants(),
  public.admin_tenant_detail(uuid, date),
  public.admin_set_tenant_status(uuid, text, text),
  public.admin_update_subscription(uuid, text, text, timestamptz, timestamptz, boolean, text),
  public.admin_save_plan(text, text, text, bigint, text, text, integer, boolean, boolean, integer, integer, integer, bigint, integer, integer),
  public.admin_create_invoice(uuid, text, bigint, text, text, timestamptz, timestamptz, timestamptz),
  public.admin_void_invoice(uuid, text),
  public.admin_record_manual_payment(uuid, bigint, text, text, text, text),
  public.admin_grant_support_access(uuid, uuid, text, integer),
  public.admin_revoke_support_access(uuid),
  public.admin_webhook_events(uuid, text, integer),
  public.admin_webhook_event_payload(uuid),
  public.admin_usage_report(date)
from public, anon;
grant execute on function
  public.admin_overview(),
  public.admin_tenants(),
  public.admin_tenant_detail(uuid, date),
  public.admin_set_tenant_status(uuid, text, text),
  public.admin_update_subscription(uuid, text, text, timestamptz, timestamptz, boolean, text),
  public.admin_save_plan(text, text, text, bigint, text, text, integer, boolean, boolean, integer, integer, integer, bigint, integer, integer),
  public.admin_create_invoice(uuid, text, bigint, text, text, timestamptz, timestamptz, timestamptz),
  public.admin_void_invoice(uuid, text),
  public.admin_record_manual_payment(uuid, bigint, text, text, text, text),
  public.admin_grant_support_access(uuid, uuid, text, integer),
  public.admin_revoke_support_access(uuid),
  public.admin_webhook_events(uuid, text, integer),
  public.admin_webhook_event_payload(uuid),
  public.admin_usage_report(date)
to authenticated;

-- Staff see support grants (already: platform admins); let support staff see their own.
create policy support_access_grants_select_own on public.support_access_grants for select to authenticated
  using (admin_user_id = (select auth.uid()) and app.is_platform_staff());

-- Platform staff read the platform-level audit trail (admin actions); tenant
-- audit visibility is unchanged.
create policy audit_logs_select_staff on public.audit_logs for select to authenticated
  using (actor_type = 'platform_admin' and app.is_platform_staff());

-- The AI never answers for a workspace whose service is not active
-- (Phase 7 definition plus the service check).
create or replace function app.ai_due_work()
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
     and exists (select 1 from public.automation_runs r
                  where r.tenant_id = c.tenant_id and r.dedupe_key = 'inbound:' || m.id::text and r.ai_allowed)
     and not exists (select 1 from public.ai_usage_records u
                      where u.tenant_id = c.tenant_id and u.kind = 'reply' and u.trigger_message_id = m.id)
     and app.service_state(c.tenant_id) = 'active'
   limit 200;
$$;

-- For every member: is the service running, and the subscription state (for
-- the workspace banner). No prices or invoices.
create function public.workspace_service(p_tenant uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.is_member(p_tenant) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  return jsonb_build_object(
    'service', app.service_state(p_tenant),
    'subscription_state', app.subscription_state(p_tenant),
    'trial_ends_at', (select s.trial_ends_at from public.subscriptions s where s.tenant_id = p_tenant)
  );
end;
$$;
revoke all on function public.workspace_service(uuid) from public, anon;
grant execute on function public.workspace_service(uuid) to authenticated;
