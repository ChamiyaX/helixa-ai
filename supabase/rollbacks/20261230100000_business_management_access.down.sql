-- Rollback for 20261230100000_business_management_access.sql.
-- Run manually (psql) against the target database, then delete the migration
-- row: delete from supabase_migrations.schema_migrations where version = '20261230100000';
-- Audit rows written meanwhile are kept (only the actor_role column is dropped).
begin;

drop function if exists public.admin_audit_search(uuid, text, text, text, timestamptz, timestamptz, timestamptz, uuid, integer);
drop function if exists public.admin_start_management(uuid, text, integer);
drop function if exists public.admin_end_management(uuid);
drop function if exists public.my_workspace_access(uuid);

-- Helpers back to the definitions in 20261204100000_foundation_schema.sql.
create or replace function app.is_member(p_tenant uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenant_memberships m
                  where m.tenant_id = p_tenant and m.user_id = (select auth.uid()));
$$;
create or replace function app.has_role(p_tenant uuid, p_roles public.tenant_role[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tenant_memberships m
                  where m.tenant_id = p_tenant and m.user_id = (select auth.uid()) and m.role = any (p_roles));
$$;
create or replace function app.member_role(p_tenant uuid)
returns public.tenant_role language sql stable security definer set search_path = '' as $$
  select m.role from public.tenant_memberships m
   where m.tenant_id = p_tenant and m.user_id = (select auth.uid());
$$;
create or replace function app.audit(
  p_tenant uuid, p_action text, p_target_type text default null, p_target_id text default null,
  p_metadata jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := auth.uid();
begin
  insert into public.audit_logs (tenant_id, actor_user_id, actor_type, action, target_type, target_id, metadata)
  values (p_tenant, v_actor, case when v_actor is null then 'system' else 'user' end,
          p_action, p_target_type, p_target_id, coalesce(p_metadata, '{}'::jsonb));
end;
$$;
create or replace function app.admin_audit(
  p_tenant uuid, p_action text, p_target_type text default null, p_target_id text default null,
  p_metadata jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_logs (tenant_id, actor_user_id, actor_type, action, target_type, target_id, metadata)
  values (p_tenant, auth.uid(), 'platform_admin', p_action, p_target_type, p_target_id,
          coalesce(p_metadata, '{}'::jsonb));
$$;
drop function if exists app.has_manage_grant(uuid);

drop trigger if exists audit_logs_redact on public.audit_logs;
drop function if exists app.audit_before_insert();
drop function if exists app.audit_redact(jsonb);
drop index if exists public.audit_logs_created_idx;
drop index if exists public.audit_logs_actor_created_idx;
alter table public.audit_logs drop column if exists actor_role;

-- Management grants become plain (read) support grants before the column goes.
update public.support_access_grants set revoked_at = coalesce(revoked_at, now()) where access_level = 'manage';
drop index if exists public.support_access_grants_manage_idx;
alter table public.support_access_grants drop column if exists access_level;

commit;
