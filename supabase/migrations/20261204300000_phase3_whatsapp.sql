-- Helixa AI — Phase 3: WhatsApp Business App coexistence.
--
-- Write paths:
--   * Tenant users call SECURITY DEFINER RPCs (start/begin signup, disconnect, send).
--   * The worker (role helixa_worker, bound to SET LOCAL app.tenant_id) ingests
--     webhooks, finalizes connections, stores encrypted tokens and sends messages.
--   * authenticated users get SELECT only, and never on secrets.

-------------------------------------------------------------------------------
-- Types
-------------------------------------------------------------------------------
create type public.whatsapp_connection_status as enum (
  'onboarding', 'action_required', 'connected', 'disconnected', 'permission_issue', 'unsupported'
);

-------------------------------------------------------------------------------
-- whatsapp_connections (no secrets here)
-------------------------------------------------------------------------------
create table public.whatsapp_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  status public.whatsapp_connection_status not null default 'onboarding',
  status_reason text check (char_length(status_reason) <= 64),
  -- true only for the local mock Graph API (development/tests); shown with a MOCK badge.
  is_mock boolean not null default false,
  business_id text check (business_id ~ '^[0-9]{1,32}$'),
  -- Messaging account ID (formerly WABA ID) returned by Embedded Signup v5.
  messaging_account_id text not null check (messaging_account_id ~ '^[0-9]{1,32}$'),
  phone_number_id text not null check (phone_number_id ~ '^[0-9]{1,32}$'),
  -- Meta's WhatsApp account (WAAC) ID — only returned from 2027 (account model phase 2).
  waac_id text check (waac_id ~ '^[0-9]{1,32}$'),
  display_phone_number text check (char_length(display_phone_number) <= 32),
  verified_name text check (char_length(verified_name) <= 200),
  is_on_biz_app boolean,
  platform_type text check (char_length(platform_type) <= 32),
  contacts_sync_status text not null default 'pending'
    check (contacts_sync_status in ('pending', 'requested', 'failed')),
  history_sync_status text not null default 'pending'
    check (history_sync_status in ('pending', 'requested', 'in_progress', 'complete', 'declined', 'failed')),
  history_progress smallint check (history_progress between 0 and 100),
  -- Both syncs must be requested within 24h of onboarding (Meta rule).
  sync_deadline_at timestamptz,
  subscribed_at timestamptz,
  connected_at timestamptz,
  disconnected_at timestamptz,
  last_webhook_at timestamptz,
  last_error_code text check (char_length(last_error_code) <= 32),
  last_error_message text check (char_length(last_error_message) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
comment on table public.whatsapp_connections is
  'WhatsApp coexistence connection per tenant. Tokens live in encrypted_credentials.';
-- One live connection per tenant (disconnected rows are history).
create unique index whatsapp_connections_one_live_per_tenant
  on public.whatsapp_connections (tenant_id) where status <> 'disconnected';
-- A phone number can be *connected* to only one tenant. Onboarding rows do not
-- reserve a number, so nobody can squat on someone else's number.
create unique index whatsapp_connections_phone_connected
  on public.whatsapp_connections (phone_number_id) where status = 'connected';
create index whatsapp_connections_phone_idx on public.whatsapp_connections (phone_number_id);
create index whatsapp_connections_account_idx on public.whatsapp_connections (messaging_account_id);
create trigger whatsapp_connections_set_updated_at before update on public.whatsapp_connections
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- encrypted_credentials (envelope-encrypted by the worker; never readable by users)
-------------------------------------------------------------------------------
create table public.encrypted_credentials (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  connection_id uuid not null,
  kind text not null check (kind in ('meta_business_token')),
  -- "hx1.<keyVersion>.<…>" (packages/crypto). Nulled when revoked.
  ciphertext text check (ciphertext like 'hx1.%'),
  key_version integer not null check (key_version > 0),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, connection_id)
    references public.whatsapp_connections (tenant_id, id) on delete cascade,
  check (revoked_at is not null or ciphertext is not null)
);
create unique index encrypted_credentials_one_active
  on public.encrypted_credentials (connection_id, kind) where revoked_at is null;

-------------------------------------------------------------------------------
-- meta_signup_sessions (single-use state for Embedded Signup; hash only)
-------------------------------------------------------------------------------
create table public.meta_signup_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  state_hash bytea not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index meta_signup_sessions_tenant_idx on public.meta_signup_sessions (tenant_id, created_at desc);

-------------------------------------------------------------------------------
-- webhook_events (one row per entry[].changes[] item; raw value kept for replay/diagnostics)
-------------------------------------------------------------------------------
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  received_at timestamptz not null default now(),
  -- SHA-256 of the raw body + item index: Meta redelivers identical bodies.
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  item_index integer not null check (item_index >= 0),
  field text not null check (char_length(field) <= 64),
  account_id text check (char_length(account_id) <= 32),
  phone_number_id text check (char_length(phone_number_id) <= 32),
  payload jsonb not null,
  tenant_id uuid references public.tenants (id) on delete set null,
  connection_id uuid references public.whatsapp_connections (id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'processed', 'ignored', 'failed')),
  attempts integer not null default 0,
  last_error text check (char_length(last_error) <= 300),
  processed_at timestamptz,
  unique (body_sha256, item_index)
);
create index webhook_events_due_idx on public.webhook_events (received_at)
  where status in ('pending', 'failed');
create index webhook_events_tenant_idx on public.webhook_events (tenant_id, received_at desc);

-------------------------------------------------------------------------------
-- contacts, conversations, messages
-------------------------------------------------------------------------------
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  -- Business-scoped user ID: Meta's primary user identity (phone may be absent).
  bsuid text check (char_length(bsuid) <= 64),
  -- WhatsApp phone ID (digits). Needed to send; may be unknown.
  wa_id text check (wa_id ~ '^[0-9]{5,20}$'),
  profile_name text check (char_length(profile_name) <= 200),
  username text check (char_length(username) <= 100),
  -- Name the business saved in its WhatsApp Business App (contact sync).
  app_contact_name text check (char_length(app_contact_name) <= 200),
  in_app_contacts boolean not null default false,
  source text not null check (source in ('inbound', 'echo', 'history', 'app_sync')),
  opted_out_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (bsuid is not null or wa_id is not null),
  unique (tenant_id, id)
);
create unique index contacts_tenant_bsuid on public.contacts (tenant_id, bsuid) where bsuid is not null;
create unique index contacts_tenant_wa_id on public.contacts (tenant_id, wa_id) where wa_id is not null;
create trigger contacts_set_updated_at before update on public.contacts
  for each row execute function app.set_updated_at();

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  connection_id uuid not null,
  contact_id uuid not null,
  status text not null default 'open' check (status in ('open', 'pending', 'resolved')),
  -- Who answers: the AI (Phase 6) or a human. Echoes and agent replies switch to human.
  control_mode text not null default 'ai' check (control_mode in ('ai', 'human')),
  assigned_user_id uuid references auth.users (id) on delete set null,
  last_message_at timestamptz,
  -- Last message FROM the customer via the API: opens the 24h customer service window.
  last_inbound_at timestamptz,
  last_message_preview text check (char_length(last_message_preview) <= 200),
  -- Bumped on every control change; AI jobs abort if it changed (Phase 4/6).
  version integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, connection_id, contact_id),
  foreign key (tenant_id, connection_id) references public.whatsapp_connections (tenant_id, id) on delete cascade,
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id) on delete cascade
);
create index conversations_tenant_recent_idx on public.conversations (tenant_id, last_message_at desc nulls last);
create trigger conversations_set_updated_at before update on public.conversations
  for each row execute function app.set_updated_at();

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  conversation_id uuid not null,
  direction text not null check (direction in ('inbound', 'outbound')),
  source text not null check (source in ('customer', 'agent', 'ai', 'business_app', 'history', 'system')),
  wa_message_id text check (char_length(wa_message_id) <= 128),
  type text not null default 'text' check (char_length(type) <= 32),
  body text check (char_length(body) <= 4096),
  status text not null check (status in ('received', 'pending', 'sending', 'sent', 'delivered', 'read', 'failed')),
  error_code text check (char_length(error_code) <= 32),
  error_title text check (char_length(error_title) <= 200),
  sent_by_user_id uuid references auth.users (id) on delete set null,
  -- When the message happened (Meta timestamp for inbound/echo/history, queue time for outbound).
  occurred_at timestamptz not null default now(),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id) on delete cascade,
  check ((direction = 'inbound') = (status = 'received'))
);
create unique index messages_tenant_wamid on public.messages (tenant_id, wa_message_id) where wa_message_id is not null;
create index messages_conversation_idx on public.messages (tenant_id, conversation_id, occurred_at);
create index messages_outbound_due_idx on public.messages (created_at) where status = 'pending';
create trigger messages_set_updated_at before update on public.messages
  for each row execute function app.set_updated_at();

-- Status webhooks can arrive before we have stored the wamid of our own send,
-- so they are kept by wamid and applied when the send completes.
create table public.message_status_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  wa_message_id text not null check (char_length(wa_message_id) <= 128),
  status text not null check (status in ('sent', 'delivered', 'read', 'failed')),
  occurred_at timestamptz not null,
  error_code text check (char_length(error_code) <= 32),
  error_title text check (char_length(error_title) <= 200),
  created_at timestamptz not null default now(),
  unique (tenant_id, wa_message_id, status)
);

-------------------------------------------------------------------------------
-- Row Level Security
-------------------------------------------------------------------------------
alter table public.whatsapp_connections enable row level security;
alter table public.encrypted_credentials enable row level security;
alter table public.meta_signup_sessions enable row level security;
alter table public.webhook_events enable row level security;
alter table public.contacts enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.message_status_events enable row level security;

-- Supabase's default privileges grant new tables to anon/authenticated; start from nothing.
revoke all on public.whatsapp_connections, public.encrypted_credentials, public.meta_signup_sessions,
  public.webhook_events, public.contacts, public.conversations, public.messages,
  public.message_status_events from anon, authenticated;
-- …and make future tables start locked down too (explicit grants only).
alter default privileges in schema public revoke all on tables from anon, authenticated;

-- Users: read-only. encrypted_credentials and meta_signup_sessions: no access at all.
grant select on public.whatsapp_connections, public.contacts, public.conversations,
  public.messages, public.message_status_events to authenticated;
grant select (id, received_at, field, tenant_id, status, attempts, last_error, processed_at)
  on public.webhook_events to authenticated;

create policy whatsapp_connections_select on public.whatsapp_connections for select to authenticated
  using (app.is_member(tenant_id) or app.is_platform_admin());
create policy contacts_select on public.contacts for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy conversations_select on public.conversations for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy messages_select on public.messages for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy message_status_events_select on public.message_status_events for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
-- Diagnostics: owners/admins see their workspace's deliveries (metadata columns only).
create policy webhook_events_select on public.webhook_events for select to authenticated
  using (
    (tenant_id is not null and app.has_role(tenant_id, array['owner', 'admin']::public.tenant_role[]))
    or app.is_platform_admin()
  );

-- Worker: bound to app.tenant_id for all tenant data.
grant select, insert, update on public.whatsapp_connections, public.encrypted_credentials,
  public.contacts, public.conversations, public.messages, public.message_status_events
  to helixa_worker;
grant select, update (completed_at, completed_by) on public.onboarding_progress to helixa_worker;

create policy whatsapp_connections_worker on public.whatsapp_connections for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy encrypted_credentials_worker on public.encrypted_credentials for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy contacts_worker on public.contacts for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy conversations_worker on public.conversations for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy messages_worker on public.messages for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy message_status_events_worker on public.message_status_events for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy onboarding_progress_worker on public.onboarding_progress for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());

-- The worker is also the webhook ingester: it stores deliveries before it knows
-- the tenant, so webhook_events is not tenant-bound for it.
grant select, insert, update, delete on public.webhook_events to helixa_worker;
create policy webhook_events_worker on public.webhook_events for all to helixa_worker
  using (true) with check (true);

grant all on public.whatsapp_connections, public.encrypted_credentials, public.meta_signup_sessions,
  public.webhook_events, public.contacts, public.conversations, public.messages,
  public.message_status_events to service_role;

-------------------------------------------------------------------------------
-- Worker helpers (cross-tenant lookups that return identifiers only)
-------------------------------------------------------------------------------
-- Route a webhook item to a tenant by phone number ID, else by Messaging account ID.
-- Only connections verified with Meta (token exchanged and app subscribed) can
-- receive data, so an unverified signup attempt for someone else's number never does.
create function app.route_whatsapp(p_phone_number_id text, p_account_id text)
returns table (tenant_id uuid, connection_id uuid, status public.whatsapp_connection_status, is_mock boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select c.tenant_id, c.id, c.status, c.is_mock
  from public.whatsapp_connections c
  where c.subscribed_at is not null
    and ((p_phone_number_id is not null and c.phone_number_id = p_phone_number_id)
      or (p_phone_number_id is null and p_account_id is not null and c.messaging_account_id = p_account_id))
  order by (c.status = 'connected') desc, (c.status <> 'disconnected') desc, c.created_at desc
  limit 1;
$$;

-- Work the sweeper should (re)schedule. Returns identifiers only.
create function app.worker_due_work()
returns table (kind text, tenant_id uuid, ref_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select 'webhook_event', e.tenant_id, e.id from public.webhook_events e
   where (e.status = 'pending' and e.received_at < now() - interval '2 minutes')
      or (e.status = 'failed' and e.attempts < 5 and e.received_at > now() - interval '7 days')
  union all
  select 'outbound_message', m.tenant_id, m.id from public.messages m
   where m.status = 'pending' and m.created_at < now() - interval '2 minutes'
     and m.created_at > now() - interval '1 day'
  union all
  select 'stale_signup', c.tenant_id, c.id from public.whatsapp_connections c
   where c.status = 'onboarding' and c.created_at < now() - interval '30 minutes'
  union all
  select 'sync_retry', c.tenant_id, c.id from public.whatsapp_connections c
   where c.status = 'action_required' and c.status_reason = 'SYNC_PENDING'
     and c.sync_deadline_at > now()
  union all
  select 'sync_deadline_missed', c.tenant_id, c.id from public.whatsapp_connections c
   where c.status in ('action_required', 'onboarding') and c.sync_deadline_at <= now()
     and coalesce(c.status_reason, '') <> 'SYNC_DEADLINE_MISSED'
  union all
  select 'purge_credential', k.tenant_id, k.id from public.encrypted_credentials k
   where k.revoked_at is not null and k.ciphertext is not null and k.revoked_at < now() - interval '1 hour'
  limit 500;
$$;

revoke all on function app.route_whatsapp(text, text), app.worker_due_work() from public, anon, authenticated;
grant execute on function app.route_whatsapp(text, text), app.worker_due_work() to helixa_worker, service_role;

-------------------------------------------------------------------------------
-- User RPCs
-------------------------------------------------------------------------------
-- Step 1: owner/admin starts Embedded Signup; returns a single-use state value.
create function public.start_whatsapp_signup(p_tenant uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_state text;
begin
  if v_uid is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  if exists (select 1 from public.whatsapp_connections c
             where c.tenant_id = p_tenant and c.status = 'connected') then
    raise exception using errcode = 'HX017', message = 'WhatsApp is already connected.';
  end if;

  delete from public.meta_signup_sessions s
   where s.tenant_id = p_tenant and (s.expires_at < now() or s.consumed_at is not null);
  if (select count(*) from public.meta_signup_sessions s where s.tenant_id = p_tenant) >= 5 then
    raise exception using errcode = 'HX010', message = 'Too many signup attempts. Try again shortly.';
  end if;

  v_state := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.meta_signup_sessions (tenant_id, user_id, state_hash, expires_at)
  values (p_tenant, v_uid, extensions.digest(v_state, 'sha256'), now() + interval '15 minutes');

  perform app.audit(p_tenant, 'whatsapp.signup_started', 'tenant', p_tenant::text, '{}'::jsonb);
  return v_state;
end;
$$;

-- Step 2: after Embedded Signup finishes in the browser, record the returned IDs.
-- The IDs are UNVERIFIED until the worker cross-checks them with Meta using the
-- exchanged token; until then the row is 'onboarding' and reserves nothing.
create function public.begin_whatsapp_connection(
  p_tenant uuid,
  p_state text,
  p_business_id text,
  p_messaging_account_id text,
  p_phone_number_id text,
  p_is_mock boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_session public.meta_signup_sessions;
  v_id uuid;
  -- Business ID is optional in the signup payload; treat empty as absent.
  v_business_id text := nullif(btrim(coalesce(p_business_id, '')), '');
begin
  if v_uid is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;

  update public.meta_signup_sessions s
     set consumed_at = now()
   where s.state_hash = extensions.digest(coalesce(p_state, ''), 'sha256')
     and s.tenant_id = p_tenant and s.user_id = v_uid
     and s.consumed_at is null and s.expires_at > now()
  returning * into v_session;
  if v_session.id is null then
    raise exception using errcode = 'HX016', message = 'Signup session is invalid or expired.';
  end if;

  if coalesce(p_messaging_account_id, '') !~ '^[0-9]{1,32}$'
     or coalesce(p_phone_number_id, '') !~ '^[0-9]{1,32}$'
     or (v_business_id is not null and v_business_id !~ '^[0-9]{1,32}$') then
    raise exception using errcode = '22023', message = 'Invalid signup data.';
  end if;

  if exists (select 1 from public.whatsapp_connections c
             where c.tenant_id = p_tenant and c.status = 'connected') then
    raise exception using errcode = 'HX017', message = 'WhatsApp is already connected.';
  end if;

  -- Any earlier unfinished/failed attempt is superseded.
  update public.whatsapp_connections c
     set status = 'disconnected', status_reason = 'SUPERSEDED', disconnected_at = now()
   where c.tenant_id = p_tenant and c.status <> 'disconnected';
  update public.encrypted_credentials k
     set revoked_at = now()
   where k.tenant_id = p_tenant and k.revoked_at is null;

  insert into public.whatsapp_connections
    (tenant_id, status, is_mock, business_id, messaging_account_id, phone_number_id, created_by)
  values
    (p_tenant, 'onboarding', coalesce(p_is_mock, false), v_business_id, p_messaging_account_id,
     p_phone_number_id, v_uid)
  returning id into v_id;

  perform app.audit(p_tenant, 'whatsapp.connection_started', 'whatsapp_connection', v_id::text,
                    jsonb_build_object('phone_number_id', p_phone_number_id, 'mock', coalesce(p_is_mock, false)));
  return v_id;
end;
$$;

create function public.disconnect_whatsapp(p_tenant uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_previous public.whatsapp_connection_status;
begin
  if v_uid is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  select c.id, c.status into v_id, v_previous
    from public.whatsapp_connections c
   where c.tenant_id = p_tenant and c.status <> 'disconnected'
   for update;
  if v_id is null then
    raise exception using errcode = 'HX014', message = 'WhatsApp is not connected.';
  end if;

  update public.whatsapp_connections
     set status = 'disconnected', status_reason = 'DISCONNECTED_BY_USER', disconnected_at = now()
   where id = v_id;
  -- The worker unsubscribes from Meta and then purges the ciphertext.
  update public.encrypted_credentials k
     set revoked_at = now()
   where k.connection_id = v_id and k.revoked_at is null;

  perform app.audit(p_tenant, 'whatsapp.disconnected', 'whatsapp_connection', v_id::text,
                    jsonb_build_object('previous_status', v_previous));
  return v_id;
end;
$$;

-- Queue an agent's text reply. Enforces the 24-hour customer service window
-- (free-form messages only; templates arrive in Phase 7).
create function public.send_text_message(p_conversation uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if v_uid is null or v_conv.id is null
     or not app.has_role(v_conv.tenant_id, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(v_conv.tenant_id) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  if char_length(v_body) not between 1 and 4096 then
    raise exception using errcode = '22023', message = 'Message must be 1–4096 characters.';
  end if;
  if not exists (select 1 from public.whatsapp_connections w
                 where w.id = v_conv.connection_id and w.status = 'connected') then
    raise exception using errcode = 'HX014', message = 'WhatsApp is not connected.';
  end if;
  if exists (select 1 from public.contacts ct
             where ct.id = v_conv.contact_id and ct.opted_out_at is not null) then
    raise exception using errcode = 'HX015', message = 'This contact has opted out.';
  end if;
  if v_conv.last_inbound_at is null or v_conv.last_inbound_at < now() - interval '24 hours' then
    raise exception using errcode = 'HX013', message = 'Outside the 24-hour reply window.';
  end if;

  insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, sent_by_user_id)
  values
    (v_conv.tenant_id, v_conv.id, 'outbound', 'agent', 'text', v_body, 'pending', v_uid)
  returning id into v_id;

  -- A human replied: the AI must not answer over them.
  update public.conversations
     set control_mode = 'human',
         version = version + case when control_mode = 'human' then 0 else 1 end,
         last_message_at = now(),
         last_message_preview = left(v_body, 200)
   where id = v_conv.id;
  return v_id;
end;
$$;

revoke all on function
  public.start_whatsapp_signup(uuid),
  public.begin_whatsapp_connection(uuid, text, text, text, text, boolean),
  public.disconnect_whatsapp(uuid),
  public.send_text_message(uuid, text)
from public, anon;
grant execute on function
  public.start_whatsapp_signup(uuid),
  public.begin_whatsapp_connection(uuid, text, text, text, text, boolean),
  public.disconnect_whatsapp(uuid),
  public.send_text_message(uuid, text)
to authenticated, service_role;
