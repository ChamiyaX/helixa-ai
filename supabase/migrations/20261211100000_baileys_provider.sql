-- Optional, experimental WhatsApp Web (Baileys) provider.
--
-- Baileys is NOT an official Meta API. It links a WhatsApp account the way
-- WhatsApp Web does. Meta may restrict or ban numbers that use unofficial
-- clients; nothing here makes that safe, and nothing here tries to avoid
-- detection. It is a pilot-only, opt-in provider:
--   * off unless an operator turns it on (app.baileys_settings, plus the
--     WHATSAPP_BAILEYS_ENABLED flag in the web app and the baileys service),
--   * started only by a tenant owner/admin who ticks two versioned
--     statements (whatsapp_connection_consents),
--   * automation (AI, welcome, keyword, out-of-hours, lead replies) off by
--     default; follow-ups and templates are never sent over it,
--   * session secrets encrypted with the same KEK as Cloud API tokens and
--     deleted as soon as the connection is disconnected.
-- QR codes never reach the database.
--
-- The Official Cloud API rows keep working exactly as before: provider
-- defaults to 'cloud_api', and every Cloud-only path is unchanged for them.

-------------------------------------------------------------------------------
-- Operator switch (not exposed through the API; set with SQL, see
-- docs/runbooks/baileys-pilot.md)
-------------------------------------------------------------------------------
create table app.baileys_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  pilot_limit integer not null default 3 check (pilot_limit between 0 and 100),
  updated_at timestamptz not null default now()
);
insert into app.baileys_settings (id) values (true);
revoke all on app.baileys_settings from public, anon, authenticated;
grant all on app.baileys_settings to service_role;

-------------------------------------------------------------------------------
-- whatsapp_connections: provider + Baileys state
-------------------------------------------------------------------------------
alter table public.whatsapp_connections
  add column provider text not null default 'cloud_api' check (provider in ('cloud_api', 'baileys')),
  -- Normalized Baileys lifecycle (null for Cloud API rows).
  add column baileys_state text check (baileys_state in (
    'disconnected', 'awaiting_consent', 'initializing', 'qr_ready', 'connecting', 'connected',
    'reconnecting', 'logged_out', 'connection_lost', 'failed', 'disconnecting'
  )),
  -- The linked account's own number (digits). Baileys only.
  add column baileys_phone text check (baileys_phone ~ '^[0-9]{5,20}$'),
  -- AI and automated replies over Baileys. Off by default; never applies to Cloud API rows.
  add column automation_enabled boolean not null default false,
  add column consent_id uuid,
  alter column messaging_account_id drop not null,
  alter column phone_number_id drop not null;

alter table public.whatsapp_connections
  add constraint whatsapp_connections_cloud_ids check (
    provider <> 'cloud_api' or (messaging_account_id is not null and phone_number_id is not null)
  ),
  -- A Baileys row never carries Meta IDs and is never subscribed to Meta
  -- webhooks, so app.route_whatsapp can never route Cloud traffic to it.
  add constraint whatsapp_connections_baileys_isolated check (
    provider <> 'baileys' or (
      messaging_account_id is null and phone_number_id is null and business_id is null
      and subscribed_at is null and baileys_state is not null and consent_id is not null
    )
  ),
  add constraint whatsapp_connections_state_provider check (provider = 'baileys' or baileys_state is null),
  add constraint whatsapp_connections_automation_provider check (provider = 'baileys' or not automation_enabled);

-- A number can be linked to only one workspace at a time.
create unique index whatsapp_connections_baileys_phone_connected
  on public.whatsapp_connections (baileys_phone) where provider = 'baileys' and status = 'connected';
create index whatsapp_connections_baileys_live
  on public.whatsapp_connections (tenant_id) where provider = 'baileys' and status <> 'disconnected';

-------------------------------------------------------------------------------
-- Versioned consent (append-only)
-------------------------------------------------------------------------------
create table public.whatsapp_connection_consents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  provider text not null check (provider in ('baileys')),
  disclosure_version text not null check (disclosure_version ~ '^[A-Za-z0-9._-]{1,32}$'),
  -- "I own this WhatsApp number or am authorised to connect it."
  ownership_confirmed boolean not null check (ownership_confirmed),
  -- "I understand this is unofficial, not Meta-approved, and the number may be restricted or banned."
  risk_acknowledged boolean not null check (risk_acknowledged),
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create index whatsapp_connection_consents_tenant on public.whatsapp_connection_consents (tenant_id, created_at desc);

alter table public.whatsapp_connections
  add constraint whatsapp_connections_consent_fk foreign key (tenant_id, consent_id)
    references public.whatsapp_connection_consents (tenant_id, id);

-------------------------------------------------------------------------------
-- Connection lifecycle events (metadata only: never QR data, keys or message text)
-------------------------------------------------------------------------------
create table public.whatsapp_connection_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  connection_id uuid not null,
  kind text not null check (kind in ('state_change', 'automation_changed', 'auto_paused')),
  from_state text check (char_length(from_state) <= 32),
  to_state text check (char_length(to_state) <= 32),
  reason text check (char_length(reason) <= 64),
  actor_user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, connection_id) references public.whatsapp_connections (tenant_id, id) on delete cascade
);
create index whatsapp_connection_events_conn on public.whatsapp_connection_events (tenant_id, connection_id, created_at desc);

-------------------------------------------------------------------------------
-- Baileys signal keys (pre-keys, sessions, sender keys, …), each encrypted
-- like a Cloud API token. Worker-only; deleted on disconnect.
-------------------------------------------------------------------------------
create table public.baileys_auth_keys (
  tenant_id uuid not null,
  connection_id uuid not null,
  category text not null check (category ~ '^[a-z][a-z-]{0,31}$'),
  key_id text not null check (char_length(key_id) between 1 and 256),
  ciphertext text not null check (ciphertext like 'hx1.%'),
  key_version integer not null check (key_version > 0),
  updated_at timestamptz not null default now(),
  primary key (connection_id, category, key_id),
  foreign key (tenant_id, connection_id) references public.whatsapp_connections (tenant_id, id) on delete cascade
);

-------------------------------------------------------------------------------
-- encrypted_credentials: the Baileys session ("creds") is one more kind
-------------------------------------------------------------------------------
alter table public.encrypted_credentials drop constraint encrypted_credentials_kind_check;
alter table public.encrypted_credentials
  add constraint encrypted_credentials_kind_check check (kind in ('meta_business_token', 'baileys_session'));

-------------------------------------------------------------------------------
-- contacts: WhatsApp LID identity (Baileys reports some users only by LID)
-------------------------------------------------------------------------------
alter table public.contacts
  add column wa_lid text check (wa_lid ~ '^[0-9]{5,24}$');
alter table public.contacts drop constraint contacts_check;
alter table public.contacts
  add constraint contacts_identity_check check (bsuid is not null or wa_id is not null or wa_lid is not null);
create unique index contacts_tenant_wa_lid on public.contacts (tenant_id, wa_lid) where wa_lid is not null;

-------------------------------------------------------------------------------
-- RLS and grants
-------------------------------------------------------------------------------
alter table public.whatsapp_connection_consents enable row level security;
alter table public.whatsapp_connection_events enable row level security;
alter table public.baileys_auth_keys enable row level security;
revoke all on public.whatsapp_connection_consents, public.whatsapp_connection_events,
  public.baileys_auth_keys from anon, authenticated;

-- Owners/admins can see who consented to what, and the lifecycle history.
grant select on public.whatsapp_connection_consents, public.whatsapp_connection_events to authenticated;
create policy whatsapp_connection_consents_select on public.whatsapp_connection_consents
  for select to authenticated
  using (app.has_role(tenant_id, array['owner', 'admin']::public.tenant_role[]) or app.is_platform_admin());
create policy whatsapp_connection_events_select on public.whatsapp_connection_events
  for select to authenticated
  using (app.has_role(tenant_id, array['owner', 'admin']::public.tenant_role[]) or app.is_platform_admin());

-- Worker (the Baileys service runs as helixa_worker too), bound to app.tenant_id.
grant select on public.whatsapp_connection_consents to helixa_worker;
grant select, insert on public.whatsapp_connection_events to helixa_worker;
grant select, insert, update, delete on public.baileys_auth_keys to helixa_worker;
grant delete on public.encrypted_credentials to helixa_worker;
create policy whatsapp_connection_consents_worker on public.whatsapp_connection_consents for select to helixa_worker
  using (tenant_id = app.worker_tenant());
create policy whatsapp_connection_events_worker on public.whatsapp_connection_events for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy baileys_auth_keys_worker on public.baileys_auth_keys for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());

grant all on public.whatsapp_connection_consents, public.whatsapp_connection_events,
  public.baileys_auth_keys to service_role;

-------------------------------------------------------------------------------
-- State mapping: Baileys lifecycle → the existing connection status
-------------------------------------------------------------------------------
create function app.baileys_status_for(p_state text)
returns public.whatsapp_connection_status
language sql
immutable
set search_path = ''
as $$
  select case p_state
    when 'initializing' then 'onboarding'
    when 'awaiting_consent' then 'onboarding'
    when 'qr_ready' then 'onboarding'
    when 'connecting' then 'onboarding'
    when 'connected' then 'connected'
    when 'reconnecting' then 'connected'
    when 'connection_lost' then 'action_required'
    when 'failed' then 'action_required'
    when 'disconnecting' then 'disconnected'
    when 'logged_out' then 'disconnected'
    else 'disconnected'
  end::public.whatsapp_connection_status;
$$;

-- When a Baileys row stops being live — by any path, including the Cloud
-- signup superseding it — its session secrets are destroyed at once.
create function app.baileys_destroy_secrets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.baileys_auth_keys k where k.connection_id = new.id;
  update public.encrypted_credentials k
     set ciphertext = null, revoked_at = coalesce(k.revoked_at, now())
   where k.connection_id = new.id and k.kind = 'baileys_session';
  return new;
end;
$$;
create trigger whatsapp_connections_baileys_destroy_secrets
  after update of status on public.whatsapp_connections
  for each row
  when (new.provider = 'baileys' and new.status = 'disconnected' and old.status <> 'disconnected')
  execute function app.baileys_destroy_secrets();

-------------------------------------------------------------------------------
-- User RPCs (owner/admin only)
-------------------------------------------------------------------------------
create function public.start_baileys_connection(
  p_tenant uuid,
  p_disclosure_version text,
  p_ownership_confirmed boolean,
  p_risk_acknowledged boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_settings app.baileys_settings;
  v_live public.whatsapp_connections;
  v_consent uuid;
  v_id uuid;
begin
  if v_uid is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  select * into v_settings from app.baileys_settings where id;
  if not coalesce(v_settings.enabled, false) then
    raise exception using errcode = 'HX038', message = 'The unofficial connection is not enabled.';
  end if;
  if not coalesce(p_ownership_confirmed, false) or not coalesce(p_risk_acknowledged, false)
     or coalesce(p_disclosure_version, '') !~ '^[A-Za-z0-9._-]{1,32}$' then
    raise exception using errcode = 'HX039', message = 'Both statements must be confirmed.';
  end if;

  -- Serialize starts per tenant, and across tenants for the pilot cap.
  perform pg_advisory_xact_lock(hashtextextended('baileys_start', 0));

  select * into v_live from public.whatsapp_connections c
   where c.tenant_id = p_tenant and c.status <> 'disconnected'
   for update;
  if v_live.id is not null then
    -- Only an unfinished or failed Baileys attempt may be replaced. A Cloud API
    -- connection (in any state) or a working Baileys link is never switched silently.
    if v_live.provider <> 'baileys' or v_live.status = 'connected' then
      raise exception using errcode = 'HX040', message = 'Another WhatsApp connection is active.';
    end if;
    update public.whatsapp_connections
       set status = 'disconnected', baileys_state = 'disconnected',
           status_reason = 'SUPERSEDED', disconnected_at = now()
     where id = v_live.id;
  end if;

  if (select count(*) from public.whatsapp_connections c
       where c.provider = 'baileys' and c.status <> 'disconnected') >= v_settings.pilot_limit then
    raise exception using errcode = 'HX041', message = 'The pilot is full.';
  end if;

  insert into public.whatsapp_connection_consents
    (tenant_id, user_id, provider, disclosure_version, ownership_confirmed, risk_acknowledged)
  values (p_tenant, v_uid, 'baileys', p_disclosure_version, true, true)
  returning id into v_consent;

  insert into public.whatsapp_connections
    (tenant_id, provider, status, baileys_state, consent_id, created_by)
  values (p_tenant, 'baileys', 'onboarding', 'initializing', v_consent, v_uid)
  returning id into v_id;

  insert into public.whatsapp_connection_events (tenant_id, connection_id, kind, from_state, to_state, reason, actor_user_id)
  values (p_tenant, v_id, 'state_change', 'awaiting_consent', 'initializing', 'STARTED', v_uid);
  perform app.audit(p_tenant, 'whatsapp.baileys_started', 'whatsapp_connection', v_id::text,
                    jsonb_build_object('disclosure_version', p_disclosure_version, 'consent_id', v_consent));
  return v_id;
end;
$$;

-- Cancel a pending link or disconnect a linked one. Secrets are destroyed by
-- the trigger in this transaction; the service then logs the device out.
create function public.disconnect_baileys(p_tenant uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v public.whatsapp_connections;
begin
  if v_uid is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  select * into v from public.whatsapp_connections c
   where c.tenant_id = p_tenant and c.provider = 'baileys' and c.status <> 'disconnected'
   for update;
  if v.id is null then
    raise exception using errcode = 'HX014', message = 'WhatsApp is not connected.';
  end if;
  update public.whatsapp_connections
     set status = 'disconnected', baileys_state = 'disconnecting', automation_enabled = false,
         status_reason = 'DISCONNECTED_BY_USER', disconnected_at = now()
   where id = v.id;
  insert into public.whatsapp_connection_events (tenant_id, connection_id, kind, from_state, to_state, reason, actor_user_id)
  values (p_tenant, v.id, 'state_change', v.baileys_state, 'disconnecting', 'DISCONNECTED_BY_USER', v_uid);
  perform app.audit(p_tenant, 'whatsapp.baileys_disconnected', 'whatsapp_connection', v.id::text,
                    jsonb_build_object('previous_state', v.baileys_state));
  return v.id;
end;
$$;

create function public.set_baileys_automation(p_tenant uuid, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v public.whatsapp_connections;
begin
  if v_uid is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  select * into v from public.whatsapp_connections c
   where c.tenant_id = p_tenant and c.provider = 'baileys' and c.status <> 'disconnected'
   for update;
  if v.id is null then
    raise exception using errcode = 'HX014', message = 'WhatsApp is not connected.';
  end if;
  if v.automation_enabled = coalesce(p_enabled, false) then return v.automation_enabled; end if;
  update public.whatsapp_connections set automation_enabled = coalesce(p_enabled, false) where id = v.id;
  insert into public.whatsapp_connection_events (tenant_id, connection_id, kind, reason, actor_user_id)
  values (p_tenant, v.id, 'automation_changed',
          case when coalesce(p_enabled, false) then 'ENABLED' else 'DISABLED' end, v_uid);
  perform app.audit(p_tenant, 'whatsapp.baileys_automation', 'whatsapp_connection', v.id::text,
                    jsonb_build_object('enabled', coalesce(p_enabled, false)));
  return coalesce(p_enabled, false);
end;
$$;

revoke all on function
  public.start_baileys_connection(uuid, text, boolean, boolean),
  public.disconnect_baileys(uuid),
  public.set_baileys_automation(uuid, boolean)
from public, anon;
grant execute on function
  public.start_baileys_connection(uuid, text, boolean, boolean),
  public.disconnect_baileys(uuid),
  public.set_baileys_automation(uuid, boolean)
to authenticated, service_role;

-------------------------------------------------------------------------------
-- Worker (Baileys service) helpers
-------------------------------------------------------------------------------
-- Record a lifecycle change. Never revives a row the user (or a Cloud signup)
-- already disconnected. Returns false when nothing changed.
create function app.baileys_set_state(p_connection uuid, p_state text, p_reason text default null,
                                      p_phone text default null)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.whatsapp_connections;
  v_status public.whatsapp_connection_status := app.baileys_status_for(p_state);
begin
  if p_state not in ('initializing', 'qr_ready', 'connecting', 'connected', 'reconnecting',
                     'logged_out', 'connection_lost', 'failed', 'disconnected') then
    raise exception using errcode = '22023', message = 'Unknown state.';
  end if;
  select * into v from public.whatsapp_connections c
   where c.id = p_connection and c.provider = 'baileys' for update;
  if v.id is null then return false; end if;
  if v.status = 'disconnected' then
    -- Only the final confirmation of a requested logout is recorded.
    if v.baileys_state = 'disconnecting' and p_state in ('disconnected', 'logged_out') then
      update public.whatsapp_connections set baileys_state = 'disconnected' where id = v.id;
      insert into public.whatsapp_connection_events (tenant_id, connection_id, kind, from_state, to_state, reason)
      values (v.tenant_id, v.id, 'state_change', v.baileys_state, 'disconnected', left(p_reason, 64));
      return true;
    end if;
    return false;
  end if;
  if v.baileys_state = p_state and p_phone is null then return false; end if;

  update public.whatsapp_connections
     set baileys_state = p_state,
         status = v_status,
         status_reason = left(p_reason, 64),
         baileys_phone = coalesce(p_phone, baileys_phone),
         connected_at = case when p_state = 'connected' and v.status <> 'connected' then now() else connected_at end,
         disconnected_at = case when v_status = 'disconnected' then now() else disconnected_at end,
         automation_enabled = case when v_status = 'disconnected' then false else automation_enabled end
   where id = v.id;
  insert into public.whatsapp_connection_events (tenant_id, connection_id, kind, from_state, to_state, reason)
  values (v.tenant_id, v.id, 'state_change', v.baileys_state, p_state, left(p_reason, 64));
  return true;
end;
$$;

-- Error spike or quota breach: switch automation off and record why.
create function app.baileys_pause_automation(p_connection uuid, p_reason text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v public.whatsapp_connections;
begin
  select * into v from public.whatsapp_connections c
   where c.id = p_connection and c.provider = 'baileys' for update;
  if v.id is null or not v.automation_enabled then return false; end if;
  update public.whatsapp_connections set automation_enabled = false where id = v.id;
  insert into public.whatsapp_connection_events (tenant_id, connection_id, kind, reason)
  values (v.tenant_id, v.id, 'auto_paused', left(p_reason, 64));
  return true;
end;
$$;

-- Live Baileys connections (identifiers only), for the service's reconcile loop.
create function app.baileys_live_connections()
returns table (tenant_id uuid, connection_id uuid, baileys_state text, status public.whatsapp_connection_status,
               created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select c.tenant_id, c.id, c.baileys_state, c.status, c.created_at
    from public.whatsapp_connections c
   where c.provider = 'baileys' and (c.status <> 'disconnected' or c.baileys_state = 'disconnecting')
   order by c.created_at
   limit 500;
$$;

revoke all on function app.baileys_set_state(uuid, text, text, text), app.baileys_pause_automation(uuid, text),
  app.baileys_live_connections(), app.baileys_status_for(text), app.baileys_destroy_secrets()
  from public, anon, authenticated;
grant execute on function app.baileys_set_state(uuid, text, text, text), app.baileys_pause_automation(uuid, text),
  app.baileys_live_connections(), app.baileys_status_for(text) to helixa_worker, service_role;

-------------------------------------------------------------------------------
-- Keep the Cloud API sweeper on Cloud rows: an unscanned Baileys QR is not a
-- stale Embedded Signup. (Body unchanged apart from the provider filters.)
-------------------------------------------------------------------------------
create or replace function app.worker_due_work()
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
     and c.provider = 'cloud_api'
  union all
  select 'sync_retry', c.tenant_id, c.id from public.whatsapp_connections c
   where c.status = 'action_required' and c.status_reason = 'SYNC_PENDING'
     and c.sync_deadline_at > now() and c.provider = 'cloud_api'
  union all
  select 'sync_deadline_missed', c.tenant_id, c.id from public.whatsapp_connections c
   where c.status in ('action_required', 'onboarding') and c.sync_deadline_at <= now()
     and coalesce(c.status_reason, '') <> 'SYNC_DEADLINE_MISSED' and c.provider = 'cloud_api'
  union all
  select 'purge_credential', k.tenant_id, k.id from public.encrypted_credentials k
   where k.revoked_at is not null and k.ciphertext is not null and k.revoked_at < now() - interval '1 hour'
  limit 500;
$$;

-- Key rotation for Cloud tokens only (Baileys secrets use their own context;
-- see app.baileys_secrets_to_reencrypt).
create or replace function app.credentials_to_reencrypt(p_active_version integer, p_limit integer default 100)
returns table (tenant_id uuid, credential_id uuid, connection_id uuid, key_version integer)
language sql
stable
security definer
set search_path = ''
as $$
  select k.tenant_id, k.id, k.connection_id, k.key_version from public.encrypted_credentials k
   where k.revoked_at is null and k.ciphertext is not null and k.key_version <> p_active_version
     and k.kind = 'meta_business_token'
   order by k.created_at
   limit least(greatest(p_limit, 1), 1000);
$$;

-- Live Baileys connections holding any secret on an older KEK version.
create function app.baileys_secrets_to_reencrypt(p_active_version integer)
returns table (tenant_id uuid, connection_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct c.tenant_id, c.id from public.whatsapp_connections c
   where c.provider = 'baileys'
     and (exists (select 1 from public.encrypted_credentials k
                   where k.connection_id = c.id and k.kind = 'baileys_session' and k.revoked_at is null
                     and k.ciphertext is not null and k.key_version <> p_active_version)
       or exists (select 1 from public.baileys_auth_keys a
                   where a.connection_id = c.id and a.key_version <> p_active_version))
   limit 500;
$$;
revoke all on function app.baileys_secrets_to_reencrypt(integer) from public, anon, authenticated;
grant execute on function app.baileys_secrets_to_reencrypt(integer) to helixa_worker;

-------------------------------------------------------------------------------
-- Automated texts: over Baileys only when the owner switched automation on.
-- Opt-out/opt-in confirmations still go out (they answer the customer's own
-- STOP/START). Cloud API connections: unchanged.
-------------------------------------------------------------------------------
create or replace function app.automation_message(p_conversation uuid, p_body text, p_purpose text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conv public.conversations;
  v_opted_out timestamptz;
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  if p_purpose not in ('opt_out_confirmation', 'opt_in_confirmation', 'welcome', 'out_of_hours', 'keyword', 'lead') then
    raise exception using errcode = '22023', message = 'Unknown purpose.';
  end if;
  if char_length(v_body) not between 1 and 4096 then return null; end if;
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if v_conv.id is null
     or v_conv.last_inbound_at is null or v_conv.last_inbound_at < now() - interval '24 hours' then
    return null;
  end if;
  select ct.opted_out_at into v_opted_out from public.contacts ct where ct.id = v_conv.contact_id;
  if v_opted_out is not null and p_purpose <> 'opt_out_confirmation' then return null; end if;
  if p_purpose not in ('opt_out_confirmation', 'opt_in_confirmation')
     and exists (select 1 from public.whatsapp_connections w
                  where w.id = v_conv.connection_id and w.provider = 'baileys' and not w.automation_enabled) then
    return null;
  end if;

  insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status, purpose)
  values (v_conv.tenant_id, v_conv.id, 'outbound', 'system', 'text', v_body, 'pending', p_purpose)
  returning id into v_id;
  update public.conversations
     set last_message_at = now(), last_message_preview = left(v_body, 200)
   where id = v_conv.id;
  return v_id;
end;
$$;

-------------------------------------------------------------------------------
-- No follow-ups (scheduled or template messages) over Baileys. The only
-- writer is the schedule_follow_up RPC, so refusing here is a clear error.
-------------------------------------------------------------------------------
create function app.refuse_baileys_follow_up()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.conversations c
               join public.whatsapp_connections w on w.id = c.connection_id
              where c.id = new.conversation_id and w.provider = 'baileys') then
    raise exception using errcode = 'HX042', message = 'Follow-ups are not available on this connection.';
  end if;
  return new;
end;
$$;
revoke all on function app.refuse_baileys_follow_up() from public, anon, authenticated;
create trigger scheduled_messages_refuse_baileys before insert on public.scheduled_messages
  for each row execute function app.refuse_baileys_follow_up();
