-- Centralized Business Management, part 1: platform admin management access,
-- tenant isolation helpers and the audit-log foundation.
--
-- Design (docs/business-management.md):
--   * A platform admin manages a business through a MANAGEMENT GRANT: a row in
--     the existing support_access_grants table with access_level = 'manage'.
--     The admin opens it themselves from Business Management with a reason; it
--     is time-boxed (1-12 hours), revocable and audited.
--   * While the grant is live, the RLS/authorization helpers treat the admin as
--     an ADMIN of that one business (never as owner: no billing, ownership
--     transfer, deletion request or data export). Every existing RPC, policy and
--     storage rule therefore works for the platform admin with no duplicate
--     "admin version" of each module, and every check still runs in Postgres.
--   * A management grant needs the platform_admin role AND two-step
--     verification (aal2) in the current session. Support staff never get one.
--   * Business owners/admins are unaffected: their access is their membership.
--
-- Rollback: supabase/rollbacks/20261230100000_business_management_access.down.sql

-------------------------------------------------------------------------------
-- Management grants
-------------------------------------------------------------------------------
alter table public.support_access_grants
  add column access_level text not null default 'read' check (access_level in ('read', 'manage'));
create index support_access_grants_manage_idx
  on public.support_access_grants (admin_user_id, tenant_id, expires_at)
  where access_level = 'manage' and revoked_at is null;

-- Is the caller a platform admin (aal2) with a live management grant here?
create function app.has_manage_grant(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_tenant is not null
     and coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
     and exists (
       select 1
         from public.support_access_grants g
         join public.platform_admins p on p.user_id = g.admin_user_id and p.role = 'platform_admin'
        where g.tenant_id = p_tenant
          and g.admin_user_id = (select auth.uid())
          and g.access_level = 'manage'
          and g.revoked_at is null
          and g.expires_at > now()
     );
$$;
revoke all on function app.has_manage_grant(uuid) from public, anon;
grant execute on function app.has_manage_grant(uuid) to authenticated, service_role;

-- Membership, or a platform admin managing this business.
create or replace function app.is_member(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.tenant_memberships m
    where m.tenant_id = p_tenant and m.user_id = (select auth.uid())
  ) or app.has_manage_grant(p_tenant);
$$;

-- A managing platform admin counts as 'admin' (never 'owner') of that business.
create or replace function app.has_role(p_tenant uuid, p_roles public.tenant_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.tenant_memberships m
    where m.tenant_id = p_tenant and m.user_id = (select auth.uid()) and m.role = any (p_roles)
  ) or ('admin'::public.tenant_role = any (p_roles) and app.has_manage_grant(p_tenant));
$$;

create or replace function app.member_role(p_tenant uuid)
returns public.tenant_role
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select m.role from public.tenant_memberships m
      where m.tenant_id = p_tenant and m.user_id = (select auth.uid())),
    case when app.has_manage_grant(p_tenant) then 'admin'::public.tenant_role end);
$$;

-- How the caller may access a business: their membership, or a management grant.
-- Used by the web app to resolve /t/<slug>; no rows = no access.
create function public.my_workspace_access(p_tenant uuid)
returns table (role public.tenant_role, via text, expires_at timestamptz, grant_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select m.role, 'member'::text, null::timestamptz, null::uuid
    from public.tenant_memberships m
   where m.tenant_id = p_tenant and m.user_id = (select auth.uid())
  union all
  select 'admin'::public.tenant_role, 'platform_admin'::text, g.expires_at, g.id
    from public.support_access_grants g
   where not exists (select 1 from public.tenant_memberships m
                      where m.tenant_id = p_tenant and m.user_id = (select auth.uid()))
     and app.has_manage_grant(p_tenant)
     and g.tenant_id = p_tenant and g.admin_user_id = (select auth.uid())
     and g.access_level = 'manage' and g.revoked_at is null and g.expires_at > now()
   order by 3 desc nulls first
   limit 1;
$$;
revoke all on function public.my_workspace_access(uuid) from public, anon;
grant execute on function public.my_workspace_access(uuid) to authenticated;

-- Open a management session for oneself (platform admin, aal2).
create function public.admin_start_management(p_tenant uuid, p_reason text, p_hours integer default 4)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform app.require_platform_admin();
  if char_length(v_reason) not between 10 and 300 then
    raise exception using errcode = '22023', message = 'Describe why you need to manage this business (10+ characters).';
  end if;
  if p_hours is null or p_hours not between 1 and 12 then
    raise exception using errcode = '22023', message = 'A management session lasts 1 to 12 hours.';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant) then
    raise exception using errcode = 'HX007', message = 'Workspace not found.';
  end if;
  -- One live session per admin and business: a new one replaces the old one.
  update public.support_access_grants
     set revoked_at = now()
   where tenant_id = p_tenant and admin_user_id = auth.uid() and access_level = 'manage'
     and revoked_at is null and expires_at > now();
  insert into public.support_access_grants
    (tenant_id, admin_user_id, reason, expires_at, created_by, access_level)
  values (p_tenant, auth.uid(), v_reason, now() + make_interval(hours => p_hours), auth.uid(), 'manage')
  returning id into v_id;
  perform app.admin_audit(p_tenant, 'support.manage_started', 'support_grant', v_id::text,
    jsonb_build_object('hours', p_hours, 'reason', v_reason));
  return v_id;
end;
$$;

-- End one's own management session(s) for a business.
create function public.admin_end_management(p_tenant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform app.require_platform_staff();
  update public.support_access_grants
     set revoked_at = now()
   where tenant_id = p_tenant and admin_user_id = auth.uid() and access_level = 'manage'
     and revoked_at is null and expires_at > now();
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform app.admin_audit(p_tenant, 'support.manage_ended', 'tenant', p_tenant::text, '{}'::jsonb);
  end if;
end;
$$;
revoke all on function
  public.admin_start_management(uuid, text, integer),
  public.admin_end_management(uuid)
from public, anon;
grant execute on function
  public.admin_start_management(uuid, text, integer),
  public.admin_end_management(uuid)
to authenticated;

-------------------------------------------------------------------------------
-- Audit log foundation
-------------------------------------------------------------------------------
-- The actor's role at the time: owner/admin/supervisor/agent/viewer for a
-- member, platform_admin/platform_support for staff, worker or system.
alter table public.audit_logs add column actor_role text check (char_length(actor_role) <= 32);
create index audit_logs_created_idx on public.audit_logs (created_at desc, id desc);
create index audit_logs_actor_created_idx on public.audit_logs (actor_user_id, created_at desc);

-- Defence in depth: whatever a caller passes, secrets never reach the audit log.
create function app.audit_redact(p jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_out jsonb;
  k text;
  v jsonb;
begin
  if p is null then return '{}'::jsonb; end if;
  if jsonb_typeof(p) = 'array' then
    select coalesce(jsonb_agg(app.audit_redact(e)), '[]'::jsonb) into v_out from jsonb_array_elements(p) e;
    return v_out;
  end if;
  if jsonb_typeof(p) <> 'object' then return p; end if;
  v_out := '{}'::jsonb;
  for k, v in select * from jsonb_each(p) loop
    if lower(k) ~ '^(password|passwd|pass|secret|client_secret|app_secret|token|access_token|refresh_token|id_token|api_key|apikey|authorization|auth|credential|credentials|private_key|verify_code|code_hash|otp|totp|cookie|session)$'
       or lower(k) ~ '(_password|_secret|_token|_api_key|_apikey|_private_key)$' then
      v_out := v_out || jsonb_build_object(k, '[redacted]');
    else
      v_out := v_out || jsonb_build_object(k, app.audit_redact(v));
    end if;
  end loop;
  return v_out;
end;
$$;

create function app.audit_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.metadata := app.audit_redact(new.metadata);
  return new;
end;
$$;
create trigger audit_logs_redact before insert on public.audit_logs
  for each row execute function app.audit_before_insert();

-- Tenant-side audit: records the actor's role, and marks actions taken by a
-- platform admin in a management session as platform_admin actions.
create or replace function app.audit(
  p_tenant uuid,
  p_action text,
  p_target_type text default null,
  p_target_id text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_type text := 'user';
begin
  if v_actor is null then
    v_type := 'system';
  else
    select m.role::text into v_role from public.tenant_memberships m
     where m.tenant_id = p_tenant and m.user_id = v_actor;
    if v_role is null and app.has_manage_grant(p_tenant) then
      v_type := 'platform_admin';
      v_role := 'platform_admin';
    end if;
  end if;
  insert into public.audit_logs
    (tenant_id, actor_user_id, actor_type, actor_role, action, target_type, target_id, metadata)
  values (p_tenant, v_actor, v_type, v_role, p_action, p_target_type, p_target_id,
          coalesce(p_metadata, '{}'::jsonb));
end;
$$;

create or replace function app.admin_audit(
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
  insert into public.audit_logs
    (tenant_id, actor_user_id, actor_type, actor_role, action, target_type, target_id, metadata)
  values (p_tenant, auth.uid(), 'platform_admin',
          (select p.role from public.platform_admins p where p.user_id = auth.uid()),
          p_action, p_target_type, p_target_id, coalesce(p_metadata, '{}'::jsonb));
$$;

-- Platform audit log page: every entry (staff only), searchable and filterable,
-- keyset-paged by (created_at, id). Metadata never holds secrets (redacted above).
create function public.admin_audit_search(
  p_tenant uuid default null,
  p_actor_type text default null,
  p_module text default null,
  p_query text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_before_at timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 50
)
returns table (
  id uuid,
  created_at timestamptz,
  tenant_id uuid,
  tenant_name text,
  actor_user_id uuid,
  actor_email text,
  actor_type text,
  actor_role text,
  action text,
  target_type text,
  target_id text,
  metadata jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
begin
  perform app.require_platform_staff();
  if v_q is not null then
    v_q := '%' || replace(replace(replace(left(v_q, 100), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
  select a.id, a.created_at, a.tenant_id, t.name, a.actor_user_id, pr.email, a.actor_type, a.actor_role,
         a.action, a.target_type, a.target_id, a.metadata
    from public.audit_logs a
    left join public.tenants t on t.id = a.tenant_id
    left join public.profiles pr on pr.id = a.actor_user_id
   where (p_tenant is null or a.tenant_id = p_tenant)
     and (p_actor_type is null or a.actor_type = p_actor_type)
     and (p_module is null or split_part(a.action, '.', 1) = p_module)
     and (p_from is null or a.created_at >= p_from)
     and (p_to is null or a.created_at < p_to)
     and (v_q is null or a.action ilike v_q or a.target_id ilike v_q or pr.email ilike v_q
          or t.name ilike v_q or a.metadata::text ilike v_q)
     and (p_before_at is null or (a.created_at, a.id) < (p_before_at, p_before_id))
   order by a.created_at desc, a.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;
revoke all on function public.admin_audit_search(uuid, text, text, text, timestamptz, timestamptz, timestamptz, uuid, integer)
  from public, anon;
grant execute on function public.admin_audit_search(uuid, text, text, text, timestamptz, timestamptz, timestamptz, uuid, integer)
  to authenticated;
