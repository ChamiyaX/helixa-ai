-- Order management, part 6: order updates to the customer on WhatsApp.
--
-- When staff move an order that was placed in a WhatsApp conversation to
-- confirmed, shipped, delivered or cancelled, the customer can be told in that
-- same conversation. Off by default per workspace.
--
-- Nothing new is sent outside the rules that already apply to automated
-- texts: only inside the 24-hour window after the customer's last message,
-- never to someone who opted out, only while the connection is connected, and
-- over a Baileys connection only when its owner switched automation on. A
-- message that cannot be sent under those rules is skipped, not retried later
-- and not replaced by a template. There is no second sending path: the text
-- becomes an ordinary pending row in public.messages.

alter table public.stores
  add column customer_order_messages_enabled boolean not null default false;

alter table public.messages drop constraint messages_purpose_check;
alter table public.messages add constraint messages_purpose_check check (purpose in (
  'opt_out_confirmation', 'opt_in_confirmation', 'welcome', 'out_of_hours', 'keyword', 'lead', 'follow_up',
  'order_update'
));

create table public.order_customer_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  order_id uuid not null,
  status text not null check (status in ('confirmed', 'shipped', 'delivered', 'cancelled')),
  state text not null default 'queued' check (state in ('queued', 'sent', 'skipped')),
  -- Why it was not sent (WINDOW_CLOSED, OPTED_OUT, …).
  reason text check (char_length(reason) <= 40),
  message_id uuid references public.messages (id) on delete set null,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  -- At most one update per order and step.
  unique (order_id, status),
  foreign key (tenant_id, order_id) references public.orders (tenant_id, id) on delete cascade
);
create index order_customer_messages_queued on public.order_customer_messages (created_at) where state = 'queued';

alter table public.order_customer_messages enable row level security;
create policy order_customer_messages_member_select on public.order_customer_messages for select to authenticated
  using (app.is_member(tenant_id));
create policy order_customer_messages_worker_select on public.order_customer_messages for select to helixa_worker
  using (tenant_id = app.worker_tenant());
revoke all on public.order_customer_messages from anon, authenticated;
grant select on public.order_customer_messages to authenticated, helixa_worker;

create function public.set_customer_order_messages(p_tenant uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.commerce_require(p_tenant, 'manage');
  perform app.ensure_store(p_tenant);
  update public.stores set customer_order_messages_enabled = coalesce(p_enabled, false) where tenant_id = p_tenant;
  perform app.audit(p_tenant, 'store.customer_order_messages', 'tenant', p_tenant::text,
                    jsonb_build_object('enabled', coalesce(p_enabled, false)));
end;
$$;
revoke all on function public.set_customer_order_messages(uuid, boolean) from public, anon;
grant execute on function public.set_customer_order_messages(uuid, boolean) to authenticated;

-- Every status change is already a row in order_status_history; queue the
-- update from there. A step the customer took themselves (cancelling through
-- the assistant) is not announced back to them.
create function app.queue_order_customer_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.to_status in ('confirmed', 'shipped', 'delivered', 'cancelled')
     and new.actor_type <> 'customer'
     and exists (select 1 from public.stores s
                  where s.tenant_id = new.tenant_id and s.customer_order_messages_enabled)
     and exists (select 1 from public.orders o
                  where o.id = new.order_id and o.tenant_id = new.tenant_id and o.conversation_id is not null) then
    insert into public.order_customer_messages (tenant_id, order_id, status)
    values (new.tenant_id, new.order_id, new.to_status)
    on conflict (order_id, status) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function app.queue_order_customer_message() from public, anon, authenticated;
create trigger order_status_history_customer_message after insert on public.order_status_history
  for each row execute function app.queue_order_customer_message();

-- Sweeper: updates waiting to be sent. One that has waited an hour is dropped:
-- a late "your order is confirmed" is worse than none.
create function app.order_messages_due()
returns table (tenant_id uuid, message_ref uuid)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.order_customer_messages m
     set state = 'skipped', reason = 'STALE', processed_at = now()
   where m.state = 'queued' and m.created_at < now() - interval '1 hour';
  return query
    select m.tenant_id, m.id from public.order_customer_messages m
     where m.state = 'queued'
     order by m.created_at
     limit 200;
end;
$$;
revoke all on function app.order_messages_due() from public, anon, authenticated;
grant execute on function app.order_messages_due() to helixa_worker, service_role;

-- Worker: send one queued update. Every rule is checked here, under the row
-- lock, so an update is sent at most once and never against the rules above.
-- The text is supplied by the worker (it knows the conversation's language).
create function app.claim_order_message(p_id uuid, p_body text)
returns table (outcome text, message_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_m public.order_customer_messages;
  v_order public.orders;
  v_conv public.conversations;
  v_conn public.whatsapp_connections;
  v_body text := btrim(coalesce(p_body, ''));
  v_reason text;
  v_msg uuid;
begin
  select * into v_m from public.order_customer_messages m
   where m.id = p_id and m.tenant_id = app.worker_tenant() for update;
  if v_m.id is null or v_m.state <> 'queued' then
    return query select 'noop'::text, null::uuid; return;
  end if;
  select * into v_order from public.orders o where o.id = v_m.order_id and o.tenant_id = v_m.tenant_id;
  if v_order.conversation_id is not null then
    select * into v_conv from public.conversations c
     where c.id = v_order.conversation_id and c.tenant_id = v_m.tenant_id for update;
    select * into v_conn from public.whatsapp_connections w where w.id = v_conv.connection_id;
  end if;

  v_reason := case
    when not exists (select 1 from public.stores s
                      where s.tenant_id = v_m.tenant_id and s.customer_order_messages_enabled) then 'DISABLED'
    when app.service_state(v_m.tenant_id) <> 'active' then 'SERVICE_PAUSED'
    when v_conv.id is null then 'NO_CONVERSATION'
    -- The order has moved on (e.g. confirmed and shipped in one go).
    when v_order.order_status <> v_m.status then 'SUPERSEDED'
    when v_conn.id is null or v_conn.status <> 'connected' then 'NOT_CONNECTED'
    when exists (select 1 from public.contacts ct
                  where ct.id = v_conv.contact_id and ct.opted_out_at is not null) then 'OPTED_OUT'
    when v_conn.provider = 'baileys' and not v_conn.automation_enabled then 'AUTOMATION_OFF'
    when v_conv.last_inbound_at is null or v_conv.last_inbound_at < now() - interval '24 hours' then 'WINDOW_CLOSED'
    when char_length(v_body) not between 1 and 1000 then 'NO_TEXT'
    else null
  end;
  if v_reason is not null then
    update public.order_customer_messages set state = 'skipped', reason = v_reason, processed_at = now()
     where id = v_m.id;
    return query select 'skipped:' || v_reason, null::uuid; return;
  end if;

  insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status, purpose)
  values (v_m.tenant_id, v_conv.id, 'outbound', 'system', 'text', v_body, 'pending', 'order_update')
  returning id into v_msg;
  update public.order_customer_messages set state = 'sent', message_id = v_msg, processed_at = now()
   where id = v_m.id;
  update public.conversations
     set last_message_at = now(), last_message_preview = left(v_body, 200)
   where id = v_conv.id;
  return query select 'sent'::text, v_msg;
end;
$$;
revoke all on function app.claim_order_message(uuid, text) from public, anon, authenticated;
grant execute on function app.claim_order_message(uuid, text) to helixa_worker;
