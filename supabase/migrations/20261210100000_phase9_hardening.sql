-- Phase 9: production hardening.
--   * Narrow bypass of append-only triggers for retention and purges only.
--   * Retention (message retention per workspace; platform defaults for logs).
--   * Workspace data export (owner; built by the worker into private storage).
--   * Workspace deletion: request → 14-day grace (cancelable) → purge.
--   * Customer erasure (owner/admin).
--   * System alerts evaluated by the worker, shown to platform staff.

-------------------------------------------------------------------------------
-- 0. Append-only tables may only lose rows inside a purge, run by the owner role
-------------------------------------------------------------------------------
create or replace function app.prevent_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Retention, workspace purge and customer erasure run as the table owner
  -- (SECURITY DEFINER) with app.purge set for that transaction only. Clients
  -- and the worker role can never be the owner, so they can never pass this.
  if tg_op in ('DELETE', 'UPDATE') and tg_level = 'ROW'
     and current_setting('app.purge', true) = 'on' and current_user = 'postgres' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception using errcode = '42501', message = tg_table_name || ' is append-only';
end;
$$;

-------------------------------------------------------------------------------
-- 1. Retention
-------------------------------------------------------------------------------
alter table public.tenant_settings
  add column message_retention_months integer
    check (message_retention_months is null or message_retention_months between 3 and 120);
comment on column public.tenant_settings.message_retention_months is
  'Delete conversations with no activity for this many months (null = keep).';

create function public.set_message_retention(p_tenant uuid, p_months integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not app.has_role(p_tenant, array['owner']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if (select t.status from public.tenants t where t.id = p_tenant) <> 'active' then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  if p_months is not null and p_months not between 3 and 120 then
    raise exception using errcode = '22023', message = 'Retention must be 3 to 120 months.';
  end if;
  update public.tenant_settings set message_retention_months = p_months where tenant_id = p_tenant;
  perform app.audit(p_tenant, 'settings.retention_changed', 'tenant', p_tenant::text,
                    jsonb_build_object('months', p_months));
end;
$$;
revoke all on function public.set_message_retention(uuid, integer) from public, anon;
grant execute on function public.set_message_retention(uuid, integer) to authenticated;

-- Daily. Each step deletes at most p_batch rows so one run never holds long locks;
-- a backlog drains over the following runs.
-- Retention deletes webhook payloads by age.
create index webhook_events_received_idx on public.webhook_events (received_at);

create function app.apply_retention(p_batch integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v jsonb := '{}'::jsonb;
  n bigint;
begin
  perform set_config('app.purge', 'on', true);

  delete from public.conversations c
   where c.id in (
     select c2.id from public.conversations c2
     join public.tenant_settings s on s.tenant_id = c2.tenant_id
     where s.message_retention_months is not null
       and coalesce(c2.last_message_at, c2.created_at)
           < now() - make_interval(months => s.message_retention_months)
     limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('conversations', n);

  delete from public.audit_logs where id in (
    select id from public.audit_logs where created_at < now() - interval '2 years' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('audit_logs', n);

  delete from public.ai_usage_records where id in (
    select id from public.ai_usage_records where created_at < now() - interval '2 years' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('ai_usage_records', n);

  delete from public.tenant_invitations where id in (
    select id from public.tenant_invitations
     where (accepted_at is not null or revoked_at is not null or expires_at < now())
       and created_at < now() - interval '90 days' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('invitations', n);

  delete from public.meta_signup_sessions where id in (
    select id from public.meta_signup_sessions where expires_at < now() - interval '7 days' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('signup_sessions', n);

  delete from public.automation_runs where id in (
    select id from public.automation_runs where created_at < now() - interval '180 days' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('automation_runs', n);

  delete from public.scheduled_messages where id in (
    select id from public.scheduled_messages
     where status <> 'scheduled' and updated_at < now() - interval '180 days' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('scheduled_messages', n);

  delete from public.support_access_grants where id in (
    select id from public.support_access_grants where expires_at < now() - interval '2 years' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('support_grants', n);

  -- Export rows (their files are deleted by the worker when they expire).
  delete from public.data_exports where id in (
    select id from public.data_exports
     where status in ('expired', 'failed') and created_at < now() - interval '90 days' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('data_exports', n);

  delete from public.system_alerts where id in (
    select id from public.system_alerts where resolved_at < now() - interval '90 days' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('system_alerts', n);

  -- Raw Meta payloads hold customer names, numbers and message text. Meta retries
  -- for at most 7 days, so 30 days covers deduplication and investigation.
  delete from public.webhook_events where id in (
    select id from public.webhook_events where received_at < now() - interval '30 days' limit p_batch);
  get diagnostics n = row_count; v := v || jsonb_build_object('webhook_events', n);

  perform set_config('app.purge', 'off', true);
  return v;
end;
$$;

-------------------------------------------------------------------------------
-- 2. Billing records survive a workspace purge
-------------------------------------------------------------------------------
alter table public.billing_invoices
  add column bill_to_name text check (char_length(bill_to_name) <= 120);
update public.billing_invoices i set bill_to_name = t.name from public.tenants t where t.id = i.tenant_id;

create function app.set_bill_to_name()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.bill_to_name is null then
    new.bill_to_name := (select t.name from public.tenants t where t.id = new.tenant_id);
  end if;
  return new;
end;
$$;
create trigger billing_invoices_bill_to before insert on public.billing_invoices
  for each row execute function app.set_bill_to_name();

alter table public.billing_invoices alter column tenant_id drop not null;
alter table public.billing_invoices drop constraint billing_invoices_tenant_id_fkey;
alter table public.billing_invoices add constraint billing_invoices_tenant_id_fkey
  foreign key (tenant_id) references public.tenants (id) on delete set null;
alter table public.payment_events drop constraint payment_events_tenant_id_fkey;
alter table public.payment_events add constraint payment_events_tenant_id_fkey
  foreign key (tenant_id) references public.tenants (id) on delete set null;

-------------------------------------------------------------------------------
-- 3. Data exports
-------------------------------------------------------------------------------
create table public.data_exports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  requested_by uuid references auth.users (id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'running', 'ready', 'failed', 'expired')),
  file_path text check (file_path ~ '^tenant/[0-9a-f-]{36}/exports/[0-9a-f-]{36}\.json\.gz$'),
  file_size bigint check (file_size >= 0),
  row_counts jsonb not null default '{}'::jsonb,
  error text check (char_length(error) <= 300),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  expires_at timestamptz,
  check ((status = 'ready') = (file_path is not null))
);
create index data_exports_tenant_created on public.data_exports (tenant_id, created_at desc);
create index data_exports_due on public.data_exports (status, created_at)
  where status in ('pending', 'running', 'ready');

alter table public.data_exports enable row level security;
create policy data_exports_select_owner on public.data_exports for select to authenticated
  using (app.has_role(tenant_id, array['owner']::public.tenant_role[]));
grant select on public.data_exports to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('exports', 'exports', false, 2147483648, array['application/gzip'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Owners may read (download via signed URL) their workspace's export files.
-- Nobody but the service role writes or deletes them.
create policy exports_owner_read on storage.objects for select to authenticated
  using (
    bucket_id = 'exports'
    and name ~ '^tenant/[0-9a-f-]{36}/exports/'
    and app.has_role(split_part(name, '/', 2)::uuid, array['owner']::public.tenant_role[])
  );

create function public.request_data_export(p_tenant uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  -- Allowed in any workspace state: owners must be able to take their data
  -- out of a suspended workspace or one scheduled for deletion.
  if not app.has_role(p_tenant, array['owner']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  perform 1 from public.tenants t where t.id = p_tenant for update;
  if exists (select 1 from public.data_exports e
              where e.tenant_id = p_tenant and e.status in ('pending', 'running'))
     or (select count(*) from public.data_exports e
          where e.tenant_id = p_tenant and e.created_at > now() - interval '24 hours') >= 3 then
    raise exception using errcode = 'HX035', message = 'Export already running or daily limit reached.';
  end if;
  insert into public.data_exports (tenant_id, requested_by) values (p_tenant, auth.uid())
  returning id into v_id;
  perform app.audit(p_tenant, 'data_export.requested', 'data_export', v_id::text);
  return v_id;
end;
$$;
revoke all on function public.request_data_export(uuid) from public, anon;
grant execute on function public.request_data_export(uuid) to authenticated;

create function public.record_export_download(p_export uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.data_exports;
begin
  select * into v from public.data_exports e where e.id = p_export;
  if v.id is null or not app.has_role(v.tenant_id, array['owner']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if v.status <> 'ready' or v.expires_at <= now() then
    raise exception using errcode = 'HX035', message = 'This export is no longer available.';
  end if;
  perform app.audit(v.tenant_id, 'data_export.downloaded', 'data_export', v.id::text);
  return v.file_path;
end;
$$;
revoke all on function public.record_export_download(uuid) from public, anon;
grant execute on function public.record_export_download(uuid) to authenticated;

-- Worker: claim an export (pending, or running but stale after a crash).
create function app.start_export(p_export uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  update public.data_exports e
     set status = 'running', started_at = now(), attempts = e.attempts + 1
   where e.id = p_export
     and (e.status = 'pending' or (e.status = 'running' and e.started_at < now() - interval '30 minutes'))
     and e.attempts < 3
  returning e.tenant_id into v_tenant;
  if v_tenant is null then
    update public.data_exports e
       set status = 'failed', error = 'The export failed after several attempts.', completed_at = now()
     where e.id = p_export and e.status in ('pending', 'running') and e.attempts >= 3;
  end if;
  return v_tenant;
end;
$$;

-- Worker: one page of a section, keyset-paginated by id. Sections and their
-- columns are fixed here; secrets and internal paths are never exported.
create function app.export_page(p_export uuid, p_section text, p_after uuid, p_limit integer)
returns table (key uuid, data jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_table text;
  v_drop text[] := '{}';
begin
  select e.tenant_id into v_tenant from public.data_exports e
   where e.id = p_export and e.status = 'running';
  if v_tenant is null then
    raise exception using errcode = '42501', message = 'Export is not running.';
  end if;
  p_limit := least(greatest(coalesce(p_limit, 500), 1), 2000);

  if p_section = 'workspace' then
    return query select null::uuid, jsonb_build_object(
      'workspace', (select jsonb_build_object('id', t.id, 'slug', t.slug, 'name', t.name,
                           'status', t.status, 'created_at', t.created_at)
                      from public.tenants t where t.id = v_tenant),
      'settings', (select to_jsonb(s) - 'tenant_id' from public.tenant_settings s where s.tenant_id = v_tenant),
      'subscription', (select to_jsonb(s) - array['tenant_id', 'provider_customer_ref', 'provider_subscription_ref']
                         from public.subscriptions s where s.tenant_id = v_tenant),
      'assistant', (select to_jsonb(a) - 'tenant_id' from public.assistant_configurations a where a.tenant_id = v_tenant),
      'automation', (select to_jsonb(a) - 'tenant_id' from public.automation_settings a where a.tenant_id = v_tenant)
    ) where p_after is null;
    return;
  elsif p_section = 'members' then
    return query
      select m.id, jsonb_build_object('role', m.role, 'joined_at', m.created_at,
                                      'email', p.email, 'display_name', p.display_name)
        from public.tenant_memberships m left join public.profiles p on p.id = m.user_id
       where m.tenant_id = v_tenant and (p_after is null or m.id > p_after)
       order by m.id limit p_limit;
    return;
  end if;

  v_table := case p_section
    when 'invitations' then 'tenant_invitations'
    when 'contacts' then 'contacts'
    when 'contact_consents' then 'contact_consents'
    when 'conversations' then 'conversations'
    when 'messages' then 'messages'
    when 'conversation_events' then 'conversation_events'
    when 'internal_notes' then 'internal_notes'
    when 'leads' then 'leads'
    when 'scheduled_messages' then 'scheduled_messages'
    when 'keyword_rules' then 'keyword_rules'
    when 'whatsapp_templates' then 'whatsapp_templates'
    when 'whatsapp_connections' then 'whatsapp_connections'
    when 'knowledge_sources' then 'knowledge_sources'
    when 'ai_usage_records' then 'ai_usage_records'
    when 'invoices' then 'billing_invoices'
    when 'audit_logs' then 'audit_logs'
  end;
  if v_table is null then
    raise exception using errcode = '22023', message = 'Unknown export section.';
  end if;
  v_drop := case v_table
    when 'tenant_invitations' then array['tenant_id', 'token_hash']
    when 'knowledge_sources' then array['tenant_id', 'file_path']
    when 'audit_logs' then array['tenant_id', 'ip_hash']
    else array['tenant_id']
  end;
  return query execute format(
    'select t.id, to_jsonb(t) - $4 from public.%I t
      where t.tenant_id = $1 and ($2::uuid is null or t.id > $2)
      order by t.id limit $3', v_table)
    using v_tenant, p_after, p_limit, v_drop;
end;
$$;

create function app.finish_export(
  p_export uuid, p_path text, p_size bigint, p_counts jsonb, p_error text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.data_exports;
begin
  select * into v from public.data_exports e where e.id = p_export and e.status = 'running' for update;
  if v.id is null then return; end if;
  if p_error is null then
    if p_path is null or p_path not like 'tenant/' || v.tenant_id || '/exports/' || v.id || '.json.gz' then
      raise exception using errcode = '22023', message = 'Unexpected export path.';
    end if;
    update public.data_exports
       set status = 'ready', file_path = p_path, file_size = p_size,
           row_counts = coalesce(p_counts, '{}'::jsonb),
           completed_at = now(), expires_at = now() + interval '7 days', error = null
     where id = v.id;
  else
    update public.data_exports
       set status = case when v.attempts >= 3 then 'failed' else 'pending' end,
           error = left(p_error, 300),
           completed_at = case when v.attempts >= 3 then now() end
     where id = v.id;
  end if;
  perform app.audit(v.tenant_id,
    case when p_error is null then 'data_export.ready' when v.attempts >= 3 then 'data_export.failed'
         else 'data_export.retrying' end,
    'data_export', v.id::text, jsonb_build_object('size', p_size));
end;
$$;

-- Worker: exports to (re)build and ready exports past their expiry.
create function app.exports_due()
returns table (kind text, export_id uuid, tenant_id uuid, file_path text, attempts integer)
language sql
stable
security definer
set search_path = ''
as $$
  select 'build', e.id, e.tenant_id, null::text, e.attempts from public.data_exports e
   where (e.status = 'pending' and e.created_at < now() - interval '1 minute')
      or (e.status = 'running' and e.started_at < now() - interval '30 minutes')
  union all
  select 'expire', e.id, e.tenant_id, e.file_path, e.attempts from public.data_exports e
   where e.status = 'ready' and e.expires_at <= now()
  limit 100;
$$;

create function app.expire_export(p_export uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.data_exports set status = 'expired', file_path = null
   where id = p_export and status = 'ready' and expires_at <= now();
$$;

-------------------------------------------------------------------------------
-- 4. Workspace deletion: request → 14-day grace → purge
-------------------------------------------------------------------------------
alter table public.tenants
  add column deletion_requested_at timestamptz,
  add column deletion_scheduled_for timestamptz,
  add column deletion_requested_by uuid references auth.users (id) on delete set null,
  add column status_before_deletion public.tenant_status,
  add constraint tenants_deletion_consistent
    check ((deletion_requested_at is null) = (deletion_scheduled_for is null));

-- While a deletion is scheduled the workspace stays suspended (nothing is sent);
-- reactivating it means canceling the deletion first.
create function app.guard_tenant_reactivation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'active' and new.deletion_scheduled_for is not null then
    raise exception using errcode = 'HX034', message = 'Workspace deletion is scheduled.';
  end if;
  return new;
end;
$$;
create trigger tenants_guard_reactivation before update of status, deletion_scheduled_for
  on public.tenants for each row execute function app.guard_tenant_reactivation();

-- Platform staff (two-step verified) see workspace rows, e.g. scheduled deletions.
create policy tenants_select_staff on public.tenants for select to authenticated
  using (app.is_platform_staff());

create function public.request_workspace_deletion(p_tenant uuid, p_confirm text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.tenants;
  v_when timestamptz := now() + interval '14 days';
begin
  if not app.has_role(p_tenant, array['owner']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  select * into v from public.tenants t where t.id = p_tenant for update;
  if v.deletion_scheduled_for is not null then
    raise exception using errcode = 'HX034', message = 'Workspace deletion is already scheduled.';
  end if;
  if coalesce(p_confirm, '') <> v.slug then
    raise exception using errcode = 'HX036', message = 'Confirmation does not match.';
  end if;
  update public.tenants
     set status_before_deletion = v.status, status = 'suspended',
         deletion_requested_at = now(), deletion_scheduled_for = v_when,
         deletion_requested_by = auth.uid()
   where id = p_tenant;
  update public.scheduled_messages set status = 'cancelled', reason = 'WORKSPACE_DELETION',
         processed_at = now()
   where tenant_id = p_tenant and status = 'scheduled';
  perform app.audit(p_tenant, 'tenant.deletion_requested', 'tenant', p_tenant::text,
                    jsonb_build_object('scheduled_for', v_when));
  return v_when;
end;
$$;
revoke all on function public.request_workspace_deletion(uuid, text) from public, anon;
grant execute on function public.request_workspace_deletion(uuid, text) to authenticated;

create function public.cancel_workspace_deletion(p_tenant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.tenants;
  v_admin boolean := app.is_platform_staff()
    and exists (select 1 from public.platform_admins a where a.user_id = auth.uid() and a.role = 'platform_admin');
begin
  if not (app.has_role(p_tenant, array['owner']::public.tenant_role[]) or v_admin) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  select * into v from public.tenants t where t.id = p_tenant for update;
  if v.deletion_scheduled_for is null then
    raise exception using errcode = 'HX037', message = 'No deletion is scheduled.';
  end if;
  update public.tenants
     set deletion_requested_at = null, deletion_scheduled_for = null, deletion_requested_by = null,
         status = coalesce(v.status_before_deletion, 'active'), status_before_deletion = null
   where id = p_tenant;
  if v_admin and not app.has_role(p_tenant, array['owner']::public.tenant_role[]) then
    perform app.admin_audit(p_tenant, 'tenant.deletion_canceled', 'tenant', p_tenant::text, '{}'::jsonb);
  else
    perform app.audit(p_tenant, 'tenant.deletion_canceled', 'tenant', p_tenant::text);
  end if;
end;
$$;
revoke all on function public.cancel_workspace_deletion(uuid) from public, anon;
grant execute on function public.cancel_workspace_deletion(uuid) to authenticated;

create function app.tenant_deletions_due()
returns table (tenant_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.tenants t where t.deletion_scheduled_for <= now() limit 20;
$$;

-- Storage objects of a workspace whose deletion is due (so the worker can remove them).
create function app.tenant_storage_objects(p_tenant uuid)
returns table (bucket text, name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.tenants t where t.id = p_tenant and t.deletion_scheduled_for <= now()) then
    raise exception using errcode = '42501', message = 'Workspace is not due for deletion.';
  end if;
  return query
    select o.bucket_id::text, o.name::text from storage.objects o
     where o.bucket_id in ('knowledge', 'exports')
       and o.name like 'tenant/' || p_tenant::text || '/%';
end;
$$;

-- Irreversible. Everything owned by the workspace is deleted (cascade);
-- invoices and payment records are kept (needed for accounting) without the
-- workspace link, and audit logs are kept until their own retention ends.
create function app.purge_tenant(p_tenant uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.tenants;
begin
  select * into v from public.tenants t where t.id = p_tenant and t.deletion_scheduled_for <= now() for update;
  if v.id is null then return false; end if;
  perform set_config('app.purge', 'on', true);
  -- Raw webhook payloads would otherwise survive, unlinked (tenant_id set null).
  delete from public.webhook_events where tenant_id = p_tenant;
  delete from public.tenants where id = p_tenant;
  perform set_config('app.purge', 'off', true);
  insert into public.audit_logs (tenant_id, actor_user_id, actor_type, action, target_type, target_id, metadata)
  values (p_tenant, null, 'system', 'tenant.purged', 'tenant', p_tenant::text,
          jsonb_build_object('slug', v.slug, 'requested_at', v.deletion_requested_at));
  return true;
end;
$$;

-------------------------------------------------------------------------------
-- 5. Customer erasure (a customer asks for their data to be deleted)
-------------------------------------------------------------------------------
create function public.erase_contact(p_tenant uuid, p_contact uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_contact public.contacts;
begin
  -- Allowed in any workspace state: erasure requests must still be honoured.
  if not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  select * into v_contact from public.contacts c where c.tenant_id = p_tenant and c.id = p_contact;
  if v_contact.id is null then
    raise exception using errcode = 'HX007', message = 'Not found.';
  end if;
  perform set_config('app.purge', 'on', true);
  -- Raw webhook payloads that name this customer (kept at most 30 days anyway).
  delete from public.webhook_events w
   where w.tenant_id = p_tenant
     and ((v_contact.bsuid is not null and strpos(w.payload::text, '"' || v_contact.bsuid || '"') > 0)
       or (v_contact.wa_id is not null and strpos(w.payload::text, '"' || v_contact.wa_id || '"') > 0));
  delete from public.contacts where tenant_id = p_tenant and id = p_contact;
  perform set_config('app.purge', 'off', true);
  -- No personal data in the audit row: only that an erasure happened.
  perform app.audit(p_tenant, 'contact.erased', 'contact', p_contact::text);
end;
$$;
revoke all on function public.erase_contact(uuid, uuid) from public, anon;
grant execute on function public.erase_contact(uuid, uuid) to authenticated;

-------------------------------------------------------------------------------
-- 6. System alerts
-------------------------------------------------------------------------------
create table public.system_alerts (
  id uuid primary key default gen_random_uuid(),
  key text not null check (key ~ '^[a-z0-9_.:-]{1,100}$'),
  severity text not null check (severity in ('warning', 'critical')),
  message text not null check (char_length(message) between 1 and 300),
  details jsonb not null default '{}'::jsonb check (pg_column_size(details) <= 4096),
  opened_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index system_alerts_one_open on public.system_alerts (key) where resolved_at is null;
create index system_alerts_recent on public.system_alerts (opened_at desc);
alter table public.system_alerts enable row level security;
create policy system_alerts_select_staff on public.system_alerts for select to authenticated
  using (app.is_platform_staff());
grant select on public.system_alerts to authenticated;

-- Database signals for alerting (counts only; no customer content).
create function app.ops_signals()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'outbound_stuck', (select count(*) from public.messages m
                        where m.status in ('pending', 'sending') and m.created_at < now() - interval '5 minutes'
                          and m.created_at > now() - interval '2 days'),
    'webhooks_failed_1h', (select count(*) from public.webhook_events w
                            where w.status = 'failed' and w.received_at > now() - interval '1 hour'),
    'webhooks_backlog', (select count(*) from public.webhook_events w
                          where w.status = 'pending' and w.received_at < now() - interval '10 minutes'),
    'connections_permission_issue', (select count(*) from public.whatsapp_connections c
                                      where c.status = 'permission_issue'),
    'sync_deadline_at_risk', (select count(*) from public.whatsapp_connections c
                               where c.status = 'action_required' and c.status_reason = 'SYNC_PENDING'
                                 and c.sync_deadline_at between now() and now() + interval '2 hours'),
    'ai_replies_1h', (select count(*) from public.ai_usage_records a
                       where a.kind = 'reply' and a.created_at > now() - interval '1 hour'),
    'ai_errors_1h', (select count(*) from public.ai_usage_records a
                      where a.error_code is not null and a.created_at > now() - interval '1 hour'),
    'exports_stuck', (select count(*) from public.data_exports e
                       where e.status in ('pending', 'running') and e.created_at < now() - interval '1 hour'),
    'deletions_overdue', (select count(*) from public.tenants t
                           where t.deletion_scheduled_for < now() - interval '1 day')
  );
$$;

-- Replace the set of open alerts: opens new keys, refreshes existing ones and
-- resolves those no longer reported. Returns what changed (for notifications).
create function app.sync_alerts(p_alerts jsonb)
returns table (change text, key text, severity text, message text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  a jsonb;
begin
  if jsonb_typeof(p_alerts) <> 'array' then
    raise exception using errcode = '22023', message = 'Alerts must be an array.';
  end if;
  for a in select * from jsonb_array_elements(p_alerts) loop
    update public.system_alerts s
       set last_seen_at = now(), message = a->>'message', severity = a->>'severity',
           details = coalesce(a->'details', '{}'::jsonb)
     where s.key = a->>'key' and s.resolved_at is null;
    if not found then
      insert into public.system_alerts (key, severity, message, details)
      values (a->>'key', a->>'severity', a->>'message', coalesce(a->'details', '{}'::jsonb));
      change := 'opened'; key := a->>'key'; severity := a->>'severity'; message := a->>'message';
      return next;
    end if;
  end loop;
  return query
    update public.system_alerts s set resolved_at = now()
     where s.resolved_at is null
       and not exists (select 1 from jsonb_array_elements(p_alerts) x where x->>'key' = s.key)
    returning 'resolved'::text, s.key, s.severity, s.message;
end;
$$;

-------------------------------------------------------------------------------
-- Key rotation: credentials still encrypted under an older KEK version
-- (the worker's `reencrypt` command re-encrypts them; docs/runbooks/secret-rotation.md)
-------------------------------------------------------------------------------
create function app.credentials_to_reencrypt(p_active_version integer, p_limit integer default 100)
returns table (tenant_id uuid, credential_id uuid, connection_id uuid, key_version integer)
language sql
stable
security definer
set search_path = ''
as $$
  select k.tenant_id, k.id, k.connection_id, k.key_version from public.encrypted_credentials k
   where k.revoked_at is null and k.ciphertext is not null and k.key_version <> p_active_version
   order by k.created_at
   limit least(greatest(p_limit, 1), 1000);
$$;

-------------------------------------------------------------------------------
-- Grants: worker-only functions
-------------------------------------------------------------------------------
revoke all on function
  app.apply_retention(integer), app.start_export(uuid), app.export_page(uuid, text, uuid, integer),
  app.finish_export(uuid, text, bigint, jsonb, text), app.exports_due(), app.expire_export(uuid),
  app.tenant_deletions_due(), app.tenant_storage_objects(uuid), app.purge_tenant(uuid),
  app.ops_signals(), app.sync_alerts(jsonb), app.credentials_to_reencrypt(integer, integer)
  from public, anon, authenticated;
grant execute on function
  app.apply_retention(integer), app.start_export(uuid), app.export_page(uuid, text, uuid, integer),
  app.finish_export(uuid, text, bigint, jsonb, text), app.exports_due(), app.expire_export(uuid),
  app.tenant_deletions_due(), app.tenant_storage_objects(uuid), app.purge_tenant(uuid),
  app.ops_signals(), app.sync_alerts(jsonb), app.credentials_to_reencrypt(integer, integer)
  to helixa_worker;
