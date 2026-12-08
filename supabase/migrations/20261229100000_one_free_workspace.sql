-- One workspace on the free plan.
--
-- A new workspace always starts on the default (free or trial) plan. A person
-- may own only ONE workspace that is not on a paid plan, so a second workspace
-- can be created only once every workspace they already own is paid for.
-- "Paid" = a subscription that is active (or past due, still in service) on a
-- plan with a price above zero. The limit of 10 owned workspaces stays.
--
-- Existing workspaces are not touched: someone who already owns several free
-- ones keeps them and simply cannot add another.
--
-- Rollback: restore public.create_tenant from 20261204100100_tenancy_rpcs.sql;
--           drop function public.workspace_allowance(); drop function app.workspace_block(uuid);

-- Why this user cannot create a workspace now: 'limit', 'free_plan', or null.
create function app.workspace_block(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when count(*) >= 10 then 'limit'
    when count(*) filter (where not coalesce(
           s.status in ('active', 'past_due') and p.price_minor > 0, false)) >= 1 then 'free_plan'
  end
    from public.tenant_memberships m
    left join public.subscriptions s on s.tenant_id = m.tenant_id
    left join public.plans p on p.id = s.plan_id
   where m.user_id = p_user and m.role = 'owner';
$$;
revoke all on function app.workspace_block(uuid) from public, anon, authenticated;

-- For the workspaces page: 'ok', 'free_plan' or 'limit' for the signed-in user.
create function public.workspace_allowance()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when auth.uid() is null then 'limit'
              else coalesce(app.workspace_block(auth.uid()), 'ok') end;
$$;
revoke all on function public.workspace_allowance() from public, anon;
grant execute on function public.workspace_allowance() to authenticated;

create or replace function public.create_tenant(p_name text, p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_tenant_id uuid;
  v_block text;
begin
  if v_uid is null then
    raise exception using errcode = 'HX003', message = 'Not authenticated.';
  end if;

  if not exists (select 1 from auth.users u where u.id = v_uid and u.email_confirmed_at is not null) then
    raise exception using errcode = 'HX001', message = 'Email address not verified.';
  end if;

  if char_length(v_name) not between 2 and 80 then
    raise exception using errcode = '22023', message = 'Invalid workspace name.';
  end if;

  if v_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$' or app.is_reserved_slug(v_slug)
     or exists (select 1 from public.tenants t where t.slug = v_slug) then
    raise exception using errcode = 'HX002', message = 'Workspace address not available.';
  end if;

  -- Serialise this user's workspace creation, so two requests at once cannot both pass the check.
  perform pg_advisory_xact_lock(hashtextextended('create_tenant:' || v_uid::text, 0));
  v_block := app.workspace_block(v_uid);
  if v_block = 'limit' then
    raise exception using errcode = 'HX003', message = 'Workspace limit reached.';
  elsif v_block = 'free_plan' then
    raise exception using errcode = 'HX070', message = 'One workspace on the free plan.';
  end if;

  begin
    insert into public.tenants (slug, name, created_by)
    values (v_slug, v_name, v_uid)
    returning id into v_tenant_id;
  exception when unique_violation then
    raise exception using errcode = 'HX002', message = 'Workspace address not available.';
  end;

  insert into public.tenant_memberships (tenant_id, user_id, role) values (v_tenant_id, v_uid, 'owner');
  insert into public.tenant_settings (tenant_id) values (v_tenant_id);
  insert into public.onboarding_progress (tenant_id, step, completed_at, completed_by)
  select v_tenant_id, s.step,
         case when s.step = 'workspace_created' then now() end,
         case when s.step = 'workspace_created' then v_uid end
  from unnest(array[
    'workspace_created', 'team_invited', 'whatsapp_connected',
    'assistant_configured', 'knowledge_added', 'test_conversation'
  ]) as s(step);

  perform app.audit(v_tenant_id, 'tenant.created', 'tenant', v_tenant_id::text,
                    jsonb_build_object('slug', v_slug));

  return jsonb_build_object('id', v_tenant_id, 'slug', v_slug);
end;
$$;
