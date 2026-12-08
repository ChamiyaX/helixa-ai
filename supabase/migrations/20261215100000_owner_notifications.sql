-- Personal WhatsApp notifications for the business owner.
--
-- The workspace's linked WhatsApp Web (Baileys) session sends a short internal
-- message to ONE personal number the owner entered and verified, when the AI
-- (or a keyword rule) hands a conversation to the team. No second WhatsApp
-- session, no messages to anyone but that verified number, never bulk.
--
--   * owner_notification_settings: the number, its verification and preferences.
--   * owner_notifications: one row per event (the delivery log). The row is
--     written in the same transaction as the handover, so a failed or slow
--     delivery can never block or undo a handover.
--   * A trigger on conversation_events creates the row; the baileys service
--     delivers it; the sweeper re-queues lost jobs and expires stale ones.
--
-- Order events (order_created, order_status) are accepted by app.owner_notify
-- for when order management exists; nothing in the product emits them yet.

-------------------------------------------------------------------------------
-- Settings
-------------------------------------------------------------------------------
create table public.owner_notification_settings (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  -- E.164. Stored like customer numbers (plain, protected by RLS); masked in the UI and logs.
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  -- The number's WhatsApp LID, learned from the first delivery (replies may arrive under it).
  recipient_lid text check (recipient_lid ~ '^[0-9]{5,24}$'),
  verified_at timestamptz,
  verify_code_hash bytea,
  verify_expires_at timestamptz,
  verify_attempts integer not null default 0,
  enabled boolean not null default true,
  notify_human_handover boolean not null default true,
  notify_customer_details boolean not null default true,
  notify_conversation_summary boolean not null default true,
  notify_last_customer_message boolean not null default true,
  notify_new_orders boolean not null default false,
  notify_order_status_changes boolean not null default false,
  notify_urgent_messages boolean not null default false,
  -- The owner agreed that customer details are sent to this number.
  consent_at timestamptz,
  consent_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (verified_at is null or phone_e164 is not null)
);
alter table public.owner_notification_settings enable row level security;
create policy owner_notification_settings_select on public.owner_notification_settings
  for select to authenticated
  using (app.has_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));
create policy owner_notification_settings_worker_select on public.owner_notification_settings
  for select to helixa_worker using (tenant_id = app.worker_tenant());
create policy owner_notification_settings_worker_update on public.owner_notification_settings
  for update to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
-- Members never read the code hash; all writes go through the RPCs below.
revoke all on public.owner_notification_settings from anon, authenticated;
grant select (tenant_id, phone_e164, verified_at, verify_expires_at, enabled, notify_human_handover,
              notify_customer_details, notify_conversation_summary, notify_last_customer_message,
              notify_new_orders, notify_order_status_changes, notify_urgent_messages,
              consent_at, updated_at)
  on public.owner_notification_settings to authenticated;
grant select, update (recipient_lid) on public.owner_notification_settings to helixa_worker;

-------------------------------------------------------------------------------
-- Delivery log
-------------------------------------------------------------------------------
create table public.owner_notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  event_type text not null check (event_type in (
    'human_handover', 'urgent', 'verification', 'test', 'order_created', 'order_status'
  )),
  -- Idempotency: one notification per event.
  event_key text not null check (char_length(event_key) between 1 and 200),
  conversation_id uuid references public.conversations (id) on delete set null,
  recipient text not null check (recipient ~ '^\+[1-9][0-9]{7,14}$'),
  -- Event details used to write the message (reason, summary, code, order). Cleared after sending.
  payload jsonb not null default '{}'::jsonb check (pg_column_size(payload) <= 8192),
  -- The business WhatsApp connection that sent it.
  connection_id uuid references public.whatsapp_connections (id) on delete set null,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  attempt_count integer not null default 0,
  provider_message_id text check (char_length(provider_message_id) <= 128),
  last_error text check (char_length(last_error) <= 60),
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (tenant_id, event_key)
);
create index owner_notifications_tenant_recent on public.owner_notifications (tenant_id, created_at desc);
create index owner_notifications_open on public.owner_notifications (created_at)
  where status in ('queued', 'sending');
create index owner_notifications_provider_id on public.owner_notifications (tenant_id, provider_message_id)
  where provider_message_id is not null;
alter table public.owner_notifications enable row level security;
create policy owner_notifications_select on public.owner_notifications for select to authenticated
  using (app.has_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));
create policy owner_notifications_worker_select on public.owner_notifications
  for select to helixa_worker using (tenant_id = app.worker_tenant());
create policy owner_notifications_worker_update on public.owner_notifications
  for update to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
revoke all on public.owner_notifications from anon, authenticated;
-- Members see the log but never the payload (it can hold a verification code).
grant select (id, tenant_id, event_type, conversation_id, recipient, status, attempt_count,
              last_error, created_at, sent_at, updated_at)
  on public.owner_notifications to authenticated;
grant select, update on public.owner_notifications to helixa_worker;

create trigger owner_notification_settings_touch before update on public.owner_notification_settings
  for each row execute function app.set_updated_at();
create trigger owner_notifications_touch before update on public.owner_notifications
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- Internal: create a notification for an event (idempotent, throttled)
-------------------------------------------------------------------------------
create function app.owner_notify(
  p_tenant uuid, p_type text, p_key text, p_conversation uuid, p_payload jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.owner_notification_settings;
  v_recent integer;
  v_id uuid;
begin
  select * into s from public.owner_notification_settings where tenant_id = p_tenant;
  if s.tenant_id is null or not s.enabled or s.phone_e164 is null or s.verified_at is null then
    return null;
  end if;
  if (p_type = 'human_handover' and not s.notify_human_handover)
     or (p_type = 'urgent' and not s.notify_urgent_messages)
     or (p_type = 'order_created' and not s.notify_new_orders)
     or (p_type = 'order_status' and not s.notify_order_status_changes) then
    return null;
  end if;
  -- Throttle: at most 30 event notifications an hour per workspace. Over it the
  -- event is logged as failed (visible to the owner), never sent late.
  select count(*) into v_recent from public.owner_notifications n
   where n.tenant_id = p_tenant and n.created_at > now() - interval '1 hour'
     and n.event_type not in ('verification', 'test');
  insert into public.owner_notifications
    (tenant_id, event_type, event_key, conversation_id, recipient, payload, status, last_error)
  values (p_tenant, p_type, left(p_key, 200), p_conversation, s.phone_e164,
          coalesce(p_payload, '{}'::jsonb),
          case when v_recent >= 30 then 'failed' else 'queued' end,
          case when v_recent >= 30 then 'THROTTLED' end)
  on conflict (tenant_id, event_key) do nothing
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function app.owner_notify(uuid, text, text, uuid, jsonb) from public, anon, authenticated;
grant execute on function app.owner_notify(uuid, text, text, uuid, jsonb) to helixa_worker;

-------------------------------------------------------------------------------
-- A handover creates the notification, in the handover's own transaction
-------------------------------------------------------------------------------
create function app.owner_notify_on_handover()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.owner_notification_settings;
  v_reason text := coalesce(new.metadata ->> 'reason',
                            case when new.kind = 'keyword_handover' then 'keyword_rule' else 'other' end);
  v_urgent boolean;
begin
  select * into s from public.owner_notification_settings where tenant_id = new.tenant_id;
  if s.tenant_id is null then return null; end if;
  v_urgent := v_reason in ('complaint', 'sensitive') and s.notify_urgent_messages;
  perform app.owner_notify(
    new.tenant_id,
    case when v_urgent then 'urgent' else 'human_handover' end,
    'handover:' || new.id::text,
    new.conversation_id,
    jsonb_strip_nulls(jsonb_build_object('reason', v_reason,
                                         'summary', left(new.metadata ->> 'summary', 400))));
  return null;
exception when others then
  -- A notification problem must never block or undo a handover.
  raise warning 'owner notification not created: %', sqlstate;
  return null;
end;
$$;
revoke all on function app.owner_notify_on_handover() from public;
create trigger conversation_events_owner_notify after insert on public.conversation_events
  for each row when (new.kind in ('ai_handover', 'keyword_handover'))
  execute function app.owner_notify_on_handover();

-- The AI's own one-line summary travels with the handover event.
drop function app.ai_handover(uuid, integer, text, text);
create function app.ai_handover(
  p_conversation uuid, p_expected_version integer, p_reason text, p_notice text default null,
  p_summary text default null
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
  values (v_conv.tenant_id, v_conv.id, 'ai_handover',
          jsonb_strip_nulls(jsonb_build_object('reason', p_reason,
                                               'summary', nullif(left(btrim(p_summary), 400), ''))));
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
revoke all on function app.ai_handover(uuid, integer, text, text, text) from public;
grant execute on function app.ai_handover(uuid, integer, text, text, text) to helixa_worker;

-------------------------------------------------------------------------------
-- Sweeper: lost jobs, stale rows, retention
-------------------------------------------------------------------------------
create function app.owner_notifications_due()
returns table (tenant_id uuid, notification_id uuid, attempt_count integer)
language sql
stable
security definer
set search_path = ''
as $$
  select n.tenant_id, n.id, n.attempt_count from public.owner_notifications n
   where n.status = 'queued' and n.updated_at < now() - interval '20 seconds'
   order by n.created_at limit 200;
$$;
revoke all on function app.owner_notifications_due() from public, anon, authenticated;
grant execute on function app.owner_notifications_due() to helixa_worker, service_role;

create function app.owner_notifications_maintain()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  -- Not delivered within 30 minutes (link down, service off): stop trying.
  update public.owner_notifications set status = 'failed', last_error = 'EXPIRED', payload = payload - 'code'
   where status = 'queued' and created_at < now() - interval '30 minutes';
  get diagnostics v_n = row_count;
  -- A send that never reported back: unknown, never resent automatically.
  update public.owner_notifications set status = 'failed', last_error = 'DELIVERY_UNKNOWN'
   where status = 'sending' and updated_at < now() - interval '10 minutes';
  delete from public.owner_notifications where created_at < now() - interval '90 days';
  return v_n;
end;
$$;
revoke all on function app.owner_notifications_maintain() from public, anon, authenticated;
grant execute on function app.owner_notifications_maintain() to helixa_worker, service_role;

-------------------------------------------------------------------------------
-- Owner / admin RPCs
-------------------------------------------------------------------------------
create function app.require_notification_manager(p_tenant uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
end;
$$;
revoke all on function app.require_notification_manager(uuid) from public, anon;

-- Enter (or change) the personal number: stores it unverified and queues a
-- 6-digit code to it over the workspace's WhatsApp link. The code is created
-- here and only ever leaves in that WhatsApp message.
create function public.set_owner_notification_number(p_tenant uuid, p_phone text, p_consent boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_phone text := btrim(coalesce(p_phone, ''));
  v_code text;
  v_business text;
  v_id uuid;
begin
  perform app.require_notification_manager(p_tenant);
  if v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception using errcode = '22023', message = 'Invalid phone number.';
  end if;
  if not coalesce(p_consent, false) then
    raise exception using errcode = 'HX047', message = 'Consent is required.';
  end if;
  select coalesce(w.baileys_phone, w.display_phone_number) into v_business from public.whatsapp_connections w
   where w.tenant_id = p_tenant and w.provider = 'baileys' and w.status = 'connected'
   order by w.updated_at desc limit 1;
  if not found then
    raise exception using errcode = 'HX043', message = 'No WhatsApp Web link is connected.';
  end if;
  if regexp_replace(coalesce(v_business, ''), '[^0-9]', '', 'g') = substr(v_phone, 2) then
    raise exception using errcode = 'HX046', message = 'That is the business number.';
  end if;
  if (select count(*) from public.owner_notifications n
       where n.tenant_id = p_tenant and n.event_type = 'verification'
         and n.created_at > now() - interval '1 hour') >= 5 then
    raise exception using errcode = 'HX044', message = 'Too many codes.';
  end if;
  v_code := lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
  insert into public.owner_notification_settings
    (tenant_id, phone_e164, verified_at, recipient_lid, verify_code_hash, verify_expires_at,
     verify_attempts, consent_at, consent_by, updated_by)
  values (p_tenant, v_phone, null, null, extensions.digest(v_code, 'sha256'),
          now() + interval '15 minutes', 0, now(), auth.uid(), auth.uid())
  on conflict (tenant_id) do update set
    phone_e164 = excluded.phone_e164, verified_at = null, recipient_lid = null,
    verify_code_hash = excluded.verify_code_hash, verify_expires_at = excluded.verify_expires_at,
    verify_attempts = 0, consent_at = excluded.consent_at, consent_by = excluded.consent_by,
    updated_by = excluded.updated_by;
  insert into public.owner_notifications (tenant_id, event_type, event_key, recipient, payload)
  values (p_tenant, 'verification', 'verify:' || gen_random_uuid()::text, v_phone,
          jsonb_build_object('code', v_code))
  returning id into v_id;
  -- The number itself is not written to the audit log (last 3 digits only).
  perform app.audit(p_tenant, 'notifications.number_changed', 'tenant', p_tenant::text,
                    jsonb_build_object('ending', right(v_phone, 3)));
  return v_id;
end;
$$;

create function public.verify_owner_notification_number(p_tenant uuid, p_code text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.owner_notification_settings;
begin
  perform app.require_notification_manager(p_tenant);
  select * into s from public.owner_notification_settings where tenant_id = p_tenant for update;
  if s.tenant_id is null or s.phone_e164 is null or s.verify_code_hash is null then
    raise exception using errcode = 'HX045', message = 'No code is waiting.';
  end if;
  if s.verify_expires_at < now() or s.verify_attempts >= 5 then
    update public.owner_notification_settings
       set verify_code_hash = null, verify_expires_at = null where tenant_id = p_tenant;
    return false;
  end if;
  if s.verify_code_hash <> extensions.digest(btrim(coalesce(p_code, '')), 'sha256') then
    update public.owner_notification_settings
       set verify_attempts = verify_attempts + 1 where tenant_id = p_tenant;
    return false;
  end if;
  update public.owner_notification_settings
     set verified_at = now(), verify_code_hash = null, verify_expires_at = null, verify_attempts = 0,
         updated_by = auth.uid()
   where tenant_id = p_tenant;
  perform app.audit(p_tenant, 'notifications.number_verified', 'tenant', p_tenant::text);
  return true;
end;
$$;

create function public.remove_owner_notification_number(p_tenant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_notification_manager(p_tenant);
  update public.owner_notification_settings
     set phone_e164 = null, verified_at = null, recipient_lid = null, verify_code_hash = null,
         verify_expires_at = null, verify_attempts = 0, consent_at = null, consent_by = null,
         updated_by = auth.uid()
   where tenant_id = p_tenant;
  -- Nothing still waiting goes to the removed number.
  update public.owner_notifications set status = 'failed', last_error = 'NUMBER_REMOVED', payload = payload - 'code'
   where tenant_id = p_tenant and status = 'queued';
  perform app.audit(p_tenant, 'notifications.number_removed', 'tenant', p_tenant::text);
end;
$$;

create function public.save_owner_notification_settings(
  p_tenant uuid, p_enabled boolean, p_human_handover boolean, p_customer_details boolean,
  p_conversation_summary boolean, p_last_customer_message boolean, p_urgent boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_notification_manager(p_tenant);
  insert into public.owner_notification_settings
    (tenant_id, enabled, notify_human_handover, notify_customer_details, notify_conversation_summary,
     notify_last_customer_message, notify_urgent_messages, updated_by)
  values (p_tenant, coalesce(p_enabled, false), coalesce(p_human_handover, false),
          coalesce(p_customer_details, false), coalesce(p_conversation_summary, false),
          coalesce(p_last_customer_message, false), coalesce(p_urgent, false), auth.uid())
  on conflict (tenant_id) do update set
    enabled = excluded.enabled, notify_human_handover = excluded.notify_human_handover,
    notify_customer_details = excluded.notify_customer_details,
    notify_conversation_summary = excluded.notify_conversation_summary,
    notify_last_customer_message = excluded.notify_last_customer_message,
    notify_urgent_messages = excluded.notify_urgent_messages, updated_by = excluded.updated_by;
  perform app.audit(p_tenant, 'notifications.updated', 'tenant', p_tenant::text,
                    jsonb_build_object('enabled', coalesce(p_enabled, false)));
end;
$$;

create function public.send_owner_test_notification(p_tenant uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.owner_notification_settings;
  v_id uuid;
begin
  perform app.require_notification_manager(p_tenant);
  select * into s from public.owner_notification_settings where tenant_id = p_tenant;
  if s.phone_e164 is null or s.verified_at is null then
    raise exception using errcode = 'HX048', message = 'The number is not verified.';
  end if;
  if (select count(*) from public.owner_notifications n
       where n.tenant_id = p_tenant and n.event_type = 'test'
         and n.created_at > now() - interval '1 hour') >= 5 then
    raise exception using errcode = 'HX044', message = 'Too many test messages.';
  end if;
  insert into public.owner_notifications (tenant_id, event_type, event_key, recipient)
  values (p_tenant, 'test', 'test:' || gen_random_uuid()::text, s.phone_e164)
  returning id into v_id;
  return v_id;
end;
$$;

-- Manual retry of a failed event notification (never a code; only once it has failed).
create function public.retry_owner_notification(p_tenant uuid, p_notification uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  n public.owner_notifications;
  s public.owner_notification_settings;
begin
  perform app.require_notification_manager(p_tenant);
  select * into n from public.owner_notifications
   where id = p_notification and tenant_id = p_tenant for update;
  if n.id is null then
    raise exception using errcode = 'HX007', message = 'Not found.';
  end if;
  select * into s from public.owner_notification_settings where tenant_id = p_tenant;
  if n.status <> 'failed' or n.event_type = 'verification'
     or n.created_at < now() - interval '24 hours' then
    raise exception using errcode = 'HX049', message = 'This notification cannot be retried.';
  end if;
  if s.phone_e164 is null or s.verified_at is null then
    raise exception using errcode = 'HX048', message = 'The number is not verified.';
  end if;
  -- Always to the currently verified number; created_at restarts the 30-minute window.
  update public.owner_notifications
     set status = 'queued', last_error = null, recipient = s.phone_e164, created_at = now(),
         provider_message_id = null, attempt_count = attempt_count + 1
   where id = n.id;
  return n.id;
end;
$$;

revoke all on function
  public.set_owner_notification_number(uuid, text, boolean),
  public.verify_owner_notification_number(uuid, text),
  public.remove_owner_notification_number(uuid),
  public.save_owner_notification_settings(uuid, boolean, boolean, boolean, boolean, boolean, boolean),
  public.send_owner_test_notification(uuid),
  public.retry_owner_notification(uuid, uuid)
from public, anon;
grant execute on function
  public.set_owner_notification_number(uuid, text, boolean),
  public.verify_owner_notification_number(uuid, text),
  public.remove_owner_notification_number(uuid),
  public.save_owner_notification_settings(uuid, boolean, boolean, boolean, boolean, boolean, boolean),
  public.send_owner_test_notification(uuid),
  public.retry_owner_notification(uuid, uuid)
to authenticated;

-------------------------------------------------------------------------------
-- Assistant tone: a "casual" option next to friendly / professional / concise
-------------------------------------------------------------------------------
alter table public.assistant_configurations drop constraint assistant_configurations_tone_check;
alter table public.assistant_configurations add constraint assistant_configurations_tone_check
  check (tone in ('friendly', 'professional', 'casual', 'concise'));
