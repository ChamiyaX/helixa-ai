-- Helixa AI — Phase 2: editable workspace settings, ownership transfer,
-- audit log filtering support.

-------------------------------------------------------------------------------
-- Helpers
-------------------------------------------------------------------------------
create function app.is_tenant_active(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.tenants t where t.id = p_tenant and t.status = 'active');
$$;
revoke all on function app.is_tenant_active(uuid) from public, anon, authenticated;

-- Audit log filtering by event type (Phase 2 audit UI).
create index audit_logs_tenant_action_created_idx
  on public.audit_logs (tenant_id, action, created_at desc);

-------------------------------------------------------------------------------
-- update_tenant_settings: owner/admin edit name + settings (audited diff)
-------------------------------------------------------------------------------
create function public.update_tenant_settings(
  p_tenant uuid,
  p_name text,
  p_timezone text,
  p_default_language text,
  p_echo_handover boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role public.tenant_role := app.member_role(p_tenant);
  v_name text := btrim(coalesce(p_name, ''));
  v_old_name text;
  v_old public.tenant_settings;
  v_changes jsonb := '{}'::jsonb;
begin
  if v_uid is null or v_role is null or v_role not in ('owner', 'admin') then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;

  if char_length(v_name) not between 2 and 80 then
    raise exception using errcode = '22023', message = 'Invalid workspace name.';
  end if;

  if p_timezone is null or not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_timezone) then
    raise exception using errcode = '22023', message = 'Invalid time zone.';
  end if;

  if p_default_language is null or p_default_language not in ('en', 'si', 'singlish') then
    raise exception using errcode = '22023', message = 'Invalid language.';
  end if;

  if p_echo_handover is null then
    raise exception using errcode = '22023', message = 'Invalid handover setting.';
  end if;

  select t.name into v_old_name from public.tenants t where t.id = p_tenant for update;
  select * into v_old from public.tenant_settings s where s.tenant_id = p_tenant for update;

  if v_old_name is distinct from v_name then
    v_changes := v_changes || jsonb_build_object('name', jsonb_build_object('from', v_old_name, 'to', v_name));
    update public.tenants set name = v_name where id = p_tenant;
  end if;

  if v_old.timezone is distinct from p_timezone then
    v_changes := v_changes || jsonb_build_object('timezone', jsonb_build_object('from', v_old.timezone, 'to', p_timezone));
  end if;
  if v_old.default_language is distinct from p_default_language then
    v_changes := v_changes || jsonb_build_object('default_language',
      jsonb_build_object('from', v_old.default_language, 'to', p_default_language));
  end if;
  if v_old.echo_handover_enabled is distinct from p_echo_handover then
    v_changes := v_changes || jsonb_build_object('echo_handover_enabled',
      jsonb_build_object('from', v_old.echo_handover_enabled, 'to', p_echo_handover));
  end if;

  if v_changes = '{}'::jsonb then
    return jsonb_build_object('changed', false);
  end if;

  update public.tenant_settings
     set timezone = p_timezone,
         default_language = p_default_language,
         echo_handover_enabled = p_echo_handover
   where tenant_id = p_tenant;

  perform app.audit(p_tenant, 'settings.updated', 'tenant', p_tenant::text,
                    jsonb_build_object('changes', v_changes));

  return jsonb_build_object('changed', true, 'fields', (select jsonb_agg(k) from jsonb_object_keys(v_changes) k));
end;
$$;

-------------------------------------------------------------------------------
-- transfer_ownership: owner hands ownership to another member and becomes admin
-------------------------------------------------------------------------------
create function public.transfer_ownership(p_tenant uuid, p_new_owner uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role public.tenant_role := app.member_role(p_tenant);
  v_target public.tenant_role;
begin
  if v_uid is null or v_role is distinct from 'owner' then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;

  if p_new_owner is null or p_new_owner = v_uid then
    raise exception using errcode = 'HX008', message = 'Choose another member.';
  end if;

  select m.role into v_target
    from public.tenant_memberships m
   where m.tenant_id = p_tenant and m.user_id = p_new_owner
   for update;

  if v_target is null then
    raise exception using errcode = 'HX007', message = 'Member not found.';
  end if;

  -- Promote first so the "at least one owner" trigger never fires on the demotion.
  update public.tenant_memberships set role = 'owner'
   where tenant_id = p_tenant and user_id = p_new_owner;
  update public.tenant_memberships set role = 'admin'
   where tenant_id = p_tenant and user_id = v_uid;

  perform app.audit(p_tenant, 'ownership.transferred', 'user', p_new_owner::text,
                    jsonb_build_object('from_user', v_uid, 'to_user', p_new_owner,
                                       'previous_role', v_target));
end;
$$;

-------------------------------------------------------------------------------
-- Grants
-------------------------------------------------------------------------------
revoke all on function
  public.update_tenant_settings(uuid, text, text, text, boolean),
  public.transfer_ownership(uuid, uuid)
from public, anon;

grant execute on function
  public.update_tenant_settings(uuid, text, text, text, boolean),
  public.transfer_ownership(uuid, uuid)
to authenticated, service_role;
