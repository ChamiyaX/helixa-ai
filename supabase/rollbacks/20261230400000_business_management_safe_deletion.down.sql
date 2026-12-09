-- Rollback for 20261230400000_business_management_safe_deletion.sql (run manually,
-- then: delete from supabase_migrations.schema_migrations where version = '20261230400000';).
-- Restores admin_delete_workspace without the open-orders guard.
begin;
create or replace function public.admin_delete_workspace(
  p_tenant uuid,
  p_confirm text,
  p_reason text,
  p_immediate boolean default false
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.tenants;
  v_when timestamptz := case when p_immediate then now() else now() + interval '14 days' end;
begin
  perform app.require_platform_admin();
  if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 300 then
    raise exception using errcode = '22023', message = 'A reason is required.';
  end if;
  select * into v from public.tenants t where t.id = p_tenant for update;
  if v.id is null then
    raise exception using errcode = 'HX007', message = 'Workspace not found.';
  end if;
  if coalesce(p_confirm, '') <> v.slug then
    raise exception using errcode = 'HX036', message = 'Confirmation does not match.';
  end if;

  if v.deletion_scheduled_for is not null then
    -- Already scheduled (by the owner or an admin): only bringing it forward is allowed.
    if not p_immediate then
      raise exception using errcode = 'HX034', message = 'Workspace deletion is already scheduled.';
    end if;
    update public.tenants set deletion_scheduled_for = least(deletion_scheduled_for, v_when)
     where id = p_tenant;
  else
    update public.tenants
       set status_before_deletion = v.status, status = 'suspended',
           deletion_requested_at = now(), deletion_scheduled_for = v_when,
           deletion_requested_by = auth.uid()
     where id = p_tenant;
    update public.scheduled_messages set status = 'cancelled', reason = 'WORKSPACE_DELETION',
           processed_at = now()
     where tenant_id = p_tenant and status = 'scheduled';
  end if;

  perform app.admin_audit(p_tenant, 'tenant.deletion_requested', 'tenant', p_tenant::text,
    jsonb_build_object('reason', btrim(p_reason), 'scheduled_for', v_when, 'immediate', p_immediate));
  return v_when;
end;
$$;
commit;
