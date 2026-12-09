-- Centralized Business Management, part 4: safe business deletion.
-- An immediate deletion is refused (HX073) while the business has open orders;
-- the 14-day scheduled deletion stays available (customers can still be served
-- and the owner can cancel). The audit entry records how many orders were open.
--
-- Rollback: supabase/rollbacks/20261230400000_business_management_safe_deletion.down.sql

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
  v_open integer;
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
  select count(*) into v_open from public.orders o
   where o.tenant_id = p_tenant and o.order_status not in ('delivered', 'cancelled');
  -- Customers are waiting on open orders: never erase them without the 14-day window.
  if p_immediate and v_open > 0 then
    raise exception using errcode = 'HX073',
      message = 'This business has open orders. Schedule the deletion (14 days) or close the orders first.';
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
    jsonb_build_object('reason', btrim(p_reason), 'scheduled_for', v_when, 'immediate', p_immediate,
                       'open_orders', v_open));
  return v_when;
end;
$$;
