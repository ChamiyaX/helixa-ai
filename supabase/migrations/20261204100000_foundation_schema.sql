-- Helixa AI — Phase 1 foundation: identity, tenancy, roles, audit.
-- Security model: see docs/database-schema.md. Every tenant-owned table has RLS.
-- Mutations that change membership/tenancy go through SECURITY DEFINER RPCs
-- (next migration) so authorization and audit logging happen atomically.

-------------------------------------------------------------------------------
-- Schemas, extensions, default privileges
-------------------------------------------------------------------------------
create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;
comment on schema app is 'Helixa AI internal helpers (RLS helpers, audit). Not exposed via the Data API.';

revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;

-- Functions are executable by PUBLIC by default in Postgres; we grant explicitly instead.
alter default privileges in schema app revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;

-- Dedicated, RLS-bound role for background workers (see docs/architecture.md §4).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'helixa_worker') then
    create role helixa_worker nologin noinherit;
  end if;
end
$$;
grant usage on schema public, app to helixa_worker;
-- Lets migrations/tests run `SET ROLE helixa_worker`. Production worker logins are
-- created per environment: CREATE ROLE ... LOGIN IN ROLE helixa_worker (see docs/deployment.md).
grant helixa_worker to postgres;

-------------------------------------------------------------------------------
-- Types
-------------------------------------------------------------------------------
create type public.tenant_role as enum ('owner', 'admin', 'supervisor', 'agent', 'viewer');
create type public.tenant_status as enum ('active', 'suspended', 'deleting');
create type public.platform_role as enum ('platform_admin', 'platform_support');

-------------------------------------------------------------------------------
-- Generic helpers
-------------------------------------------------------------------------------
create function app.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Mirrors RESERVED_SLUGS in packages/core/src/schemas.ts.
create function app.is_reserved_slug(p_slug text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_slug = any (array[
    'admin','api','app','auth','billing','dashboard','helixa','help','invite','login',
    'new','settings','signin','signup','support','system','t','www'
  ]);
$$;
grant execute on function app.is_reserved_slug(text) to authenticated, service_role;

-------------------------------------------------------------------------------
-- profiles (1:1 with auth.users)
-------------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  display_name text not null default '' check (char_length(display_name) <= 80),
  locale text not null default 'en' check (locale in ('en', 'si')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.profiles is 'Public profile for each auth user. Email mirrored from auth.users for member lists.';

create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function app.set_updated_at();

create function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    left(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 80)
  );
  return new;
end;
$$;

create function app.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set email = lower(coalesce(new.email, '')) where id = new.id;
  return new;
end;
$$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function app.handle_new_user();
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function app.handle_user_email_change();

-------------------------------------------------------------------------------
-- tenants
-------------------------------------------------------------------------------
create table public.tenants (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    check (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$')
    check (not app.is_reserved_slug(slug)),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  status public.tenant_status not null default 'active',
  data_region text not null default 'default',
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.tenants is 'A business workspace. Root of tenant isolation.';

create trigger tenants_set_updated_at before update on public.tenants
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- tenant_memberships
-------------------------------------------------------------------------------
create table public.tenant_memberships (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role public.tenant_role not null,
  invited_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, user_id),
  unique (tenant_id, id)
);
create index tenant_memberships_user_idx on public.tenant_memberships (user_id);

create trigger tenant_memberships_set_updated_at before update on public.tenant_memberships
  for each row execute function app.set_updated_at();

-- A workspace must always keep at least one owner (unless the tenant itself is being deleted).
create function app.ensure_tenant_has_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from public.tenants t where t.id = old.tenant_id)
     and not exists (
       select 1 from public.tenant_memberships m
       where m.tenant_id = old.tenant_id and m.role = 'owner' and m.id <> old.id
     ) then
    raise exception using errcode = 'HX006', message = 'A workspace must keep at least one owner.';
  end if;
  return coalesce(new, old);
end;
$$;

create trigger tenant_memberships_keep_owner
  after update of role or delete on public.tenant_memberships
  for each row execute function app.ensure_tenant_has_owner();

-------------------------------------------------------------------------------
-- tenant_invitations (token stored only as SHA-256 hash)
-------------------------------------------------------------------------------
create table public.tenant_invitations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254 and email like '%_@_%'),
  role public.tenant_role not null check (role <> 'owner'),
  token_hash bytea not null unique,
  invited_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index tenant_invitations_one_pending_idx
  on public.tenant_invitations (tenant_id, email)
  where accepted_at is null and revoked_at is null;
create index tenant_invitations_tenant_idx on public.tenant_invitations (tenant_id, created_at desc);

-------------------------------------------------------------------------------
-- tenant_settings
-------------------------------------------------------------------------------
create table public.tenant_settings (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  timezone text not null default 'Asia/Colombo',
  default_language text not null default 'en' check (default_language in ('en', 'si', 'singlish')),
  -- When the business replies from the WhatsApp Business App (smb_message_echoes),
  -- hand the conversation to a human (Phase 3/4).
  echo_handover_enabled boolean not null default true,
  -- Tech Provider model: tenants pay Meta directly. operator_credit_line needs Solution Partner status.
  meta_billing_mode text not null default 'tenant_direct'
    check (meta_billing_mode in ('tenant_direct', 'operator_credit_line')),
  updated_at timestamptz not null default now()
);
create trigger tenant_settings_set_updated_at before update on public.tenant_settings
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- onboarding_progress
-------------------------------------------------------------------------------
create table public.onboarding_progress (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  step text not null check (step in (
    'workspace_created', 'team_invited', 'whatsapp_connected',
    'assistant_configured', 'knowledge_added', 'test_conversation'
  )),
  completed_at timestamptz,
  completed_by uuid references auth.users (id) on delete set null,
  primary key (tenant_id, step)
);

-------------------------------------------------------------------------------
-- platform administration
-------------------------------------------------------------------------------
create table public.platform_admins (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  role public.platform_role not null,
  created_at timestamptz not null default now()
);
comment on table public.platform_admins is 'Helixa operator staff. Managed by migration/service role only.';

create table public.support_access_grants (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  admin_user_id uuid not null references public.profiles (id) on delete cascade,
  reason text not null check (char_length(btrim(reason)) >= 10),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);
create index support_access_grants_lookup_idx
  on public.support_access_grants (tenant_id, admin_user_id, expires_at);

-------------------------------------------------------------------------------
-- audit_logs (append-only)
-------------------------------------------------------------------------------
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  -- No FK: audit history is retained after a tenant is deleted.
  tenant_id uuid,
  actor_user_id uuid,
  actor_type text not null check (actor_type in ('user', 'system', 'platform_admin', 'worker')),
  action text not null check (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  target_type text,
  target_id text,
  metadata jsonb not null default '{}'::jsonb,
  ip_hash text,
  created_at timestamptz not null default now()
);
create index audit_logs_tenant_created_idx on public.audit_logs (tenant_id, created_at desc);
comment on table public.audit_logs is 'Append-only audit trail. Never store message bodies, tokens or secrets in metadata.';

create function app.prevent_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'audit_logs is append-only';
end;
$$;
create trigger audit_logs_no_update before update or delete on public.audit_logs
  for each row execute function app.prevent_audit_mutation();
create trigger audit_logs_no_truncate before truncate on public.audit_logs
  for each statement execute function app.prevent_audit_mutation();

-- Internal writer used by SECURITY DEFINER RPCs. Not callable by clients.
create function app.audit(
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
begin
  insert into public.audit_logs (tenant_id, actor_user_id, actor_type, action, target_type, target_id, metadata)
  values (
    p_tenant,
    v_actor,
    case when v_actor is null then 'system' else 'user' end,
    p_action,
    p_target_type,
    p_target_id,
    coalesce(p_metadata, '{}'::jsonb)
  );
end;
$$;

-------------------------------------------------------------------------------
-- RLS helper functions (SECURITY DEFINER to avoid policy recursion)
-------------------------------------------------------------------------------
create function app.is_member(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.tenant_memberships m
    where m.tenant_id = p_tenant and m.user_id = (select auth.uid())
  );
$$;

create function app.has_role(p_tenant uuid, p_roles public.tenant_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.tenant_memberships m
    where m.tenant_id = p_tenant and m.user_id = (select auth.uid()) and m.role = any (p_roles)
  );
$$;

create function app.member_role(p_tenant uuid)
returns public.tenant_role
language sql
stable
security definer
set search_path = ''
as $$
  select m.role from public.tenant_memberships m
  where m.tenant_id = p_tenant and m.user_id = (select auth.uid());
$$;

-- Platform admin access requires MFA (aal2) in the current session.
create function app.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
     and exists (
       select 1 from public.platform_admins p
       where p.user_id = (select auth.uid()) and p.role = 'platform_admin'
     );
$$;

-- Time-boxed, audited support access to a tenant's content (also requires aal2).
create function app.has_support_grant(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2'
     and exists (
       select 1
       from public.support_access_grants g
       join public.platform_admins p on p.user_id = g.admin_user_id
       where g.tenant_id = p_tenant
         and g.admin_user_id = (select auth.uid())
         and g.revoked_at is null
         and g.expires_at > now()
     );
$$;

create function app.shares_tenant_with(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.tenant_memberships mine
    join public.tenant_memberships theirs on theirs.tenant_id = mine.tenant_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = p_user
  );
$$;

-- Tenant context for helixa_worker connections: SET LOCAL app.tenant_id = '<uuid>' per job.
create function app.worker_tenant()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid;
$$;

grant execute on function
  app.is_member(uuid),
  app.has_role(uuid, public.tenant_role[]),
  app.member_role(uuid),
  app.is_platform_admin(),
  app.has_support_grant(uuid),
  app.shares_tenant_with(uuid)
to authenticated, service_role;
grant execute on function app.worker_tenant() to helixa_worker, service_role;

-------------------------------------------------------------------------------
-- Row Level Security
-------------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.tenants enable row level security;
alter table public.tenant_memberships enable row level security;
alter table public.tenant_invitations enable row level security;
alter table public.tenant_settings enable row level security;
alter table public.onboarding_progress enable row level security;
alter table public.platform_admins enable row level security;
alter table public.support_access_grants enable row level security;
alter table public.audit_logs enable row level security;

-- Clients get no implicit privileges; everything below is explicit.
revoke all on all tables in schema public from anon, authenticated;

-- profiles: self + co-members can read; users can edit only their own name/locale.
grant select on public.profiles to authenticated;
grant update (display_name, locale) on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or app.shares_tenant_with(id) or app.is_platform_admin());
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- tenants: members (and platform admins with MFA) can read. Writes via RPC only.
grant select on public.tenants to authenticated;
create policy tenants_select on public.tenants for select to authenticated
  using (app.is_member(id) or app.has_support_grant(id) or app.is_platform_admin());

-- memberships: members of the tenant can see the member list. Writes via RPC only.
grant select on public.tenant_memberships to authenticated;
create policy tenant_memberships_select on public.tenant_memberships for select to authenticated
  using (app.is_member(tenant_id) or app.is_platform_admin());

-- invitations: owner/admin only; token_hash is never selectable by clients.
grant select (id, tenant_id, email, role, invited_by, expires_at, accepted_at, revoked_at, created_at)
  on public.tenant_invitations to authenticated;
create policy tenant_invitations_select on public.tenant_invitations for select to authenticated
  using (app.has_role(tenant_id, array['owner', 'admin']::public.tenant_role[]));

-- settings & onboarding: readable by members. Edits arrive with Phase 2 RPCs.
grant select on public.tenant_settings to authenticated;
create policy tenant_settings_select on public.tenant_settings for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));

grant select on public.onboarding_progress to authenticated;
create policy onboarding_progress_select on public.onboarding_progress for select to authenticated
  using (app.is_member(tenant_id));

-- platform tables: a user can see only their own platform role; grants visible to platform admins.
grant select on public.platform_admins to authenticated;
create policy platform_admins_select_self on public.platform_admins for select to authenticated
  using (user_id = (select auth.uid()));

grant select on public.support_access_grants to authenticated;
create policy support_access_grants_select on public.support_access_grants for select to authenticated
  using (app.is_platform_admin());

-- audit logs: owner/admin of the tenant, or platform admins (MFA).
grant select on public.audit_logs to authenticated;
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (
    (tenant_id is not null and app.has_role(tenant_id, array['owner', 'admin']::public.tenant_role[]))
    or app.is_platform_admin()
  );

-- Worker role: strictly bound to the tenant set in app.tenant_id.
grant select on public.tenants, public.tenant_settings to helixa_worker;
grant insert on public.audit_logs to helixa_worker;
create policy tenants_worker on public.tenants for select to helixa_worker
  using (id = app.worker_tenant());
create policy tenant_settings_worker on public.tenant_settings for select to helixa_worker
  using (tenant_id = app.worker_tenant());
create policy audit_logs_worker_insert on public.audit_logs for insert to helixa_worker
  with check (tenant_id = app.worker_tenant() and actor_type = 'worker');

-- Service role (server-only, restricted modules) keeps full table access; it bypasses RLS.
grant all on all tables in schema public to service_role;
