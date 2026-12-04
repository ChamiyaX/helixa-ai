-- Helixa AI — Phase 1 tenancy RPCs.
-- All functions: SECURITY DEFINER, empty search_path, explicit authorization,
-- audit log in the same transaction. Error codes (HXnnn) are mapped to safe
-- messages in packages/core/src/errors.ts.

-------------------------------------------------------------------------------
-- create_tenant: create a workspace and make the caller its owner (atomic)
-------------------------------------------------------------------------------
create function public.create_tenant(p_name text, p_slug text)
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

  if v_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$' or app.is_reserved_slug(v_slug) then
    raise exception using errcode = 'HX002', message = 'Workspace address not available.';
  end if;

  -- Abuse guard: a user may own at most 10 workspaces.
  if (select count(*) from public.tenant_memberships m where m.user_id = v_uid and m.role = 'owner') >= 10 then
    raise exception using errcode = 'HX003', message = 'Workspace limit reached.';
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

-------------------------------------------------------------------------------
-- create_invitation: owner/admin invites by email; returns the one-time token
-------------------------------------------------------------------------------
create function public.create_invitation(p_tenant uuid, p_email text, p_role public.tenant_role)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_role public.tenant_role := app.member_role(p_tenant);
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_token text;
  v_invitation_id uuid;
begin
  if v_uid is null or v_actor_role is null or v_actor_role not in ('owner', 'admin') then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  if p_role is null or p_role = 'owner' then
    raise exception using errcode = 'HX003', message = 'Invitations cannot grant the owner role.';
  end if;

  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_email) > 254 then
    raise exception using errcode = '22023', message = 'Invalid email address.';
  end if;

  if exists (
    select 1 from public.tenant_memberships m join public.profiles p on p.id = m.user_id
    where m.tenant_id = p_tenant and p.email = v_email
  ) then
    raise exception using errcode = 'HX009', message = 'Already a member.';
  end if;

  if (select count(*) from public.tenant_invitations i
      where i.tenant_id = p_tenant and i.accepted_at is null and i.revoked_at is null
        and i.expires_at > now()) >= 50 then
    raise exception using errcode = 'HX010', message = 'Too many pending invitations.';
  end if;

  -- Replace any pending invitation for the same email.
  update public.tenant_invitations
     set revoked_at = now()
   where tenant_id = p_tenant and email = v_email and accepted_at is null and revoked_at is null;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.tenant_invitations (tenant_id, email, role, token_hash, invited_by, expires_at)
  values (p_tenant, v_email, p_role, extensions.digest(v_token, 'sha256'), v_uid, now() + interval '7 days')
  returning id into v_invitation_id;

  update public.onboarding_progress
     set completed_at = now(), completed_by = v_uid
   where tenant_id = p_tenant and step = 'team_invited' and completed_at is null;

  -- Never log the token. Email is logged for the tenant's own audit trail.
  perform app.audit(p_tenant, 'invitation.created', 'invitation', v_invitation_id::text,
                    jsonb_build_object('email', v_email, 'role', p_role));

  return jsonb_build_object('id', v_invitation_id, 'token', v_token);
end;
$$;

-------------------------------------------------------------------------------
-- revoke_invitation
-------------------------------------------------------------------------------
create function public.revoke_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  select i.tenant_id into v_tenant from public.tenant_invitations i where i.id = p_invitation;

  if v_tenant is null or not app.has_role(v_tenant, array['owner', 'admin']::public.tenant_role[]) then
    -- Same error whether it does not exist or belongs to another tenant (no existence leak).
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  update public.tenant_invitations
     set revoked_at = now()
   where id = p_invitation and accepted_at is null and revoked_at is null;

  perform app.audit(v_tenant, 'invitation.revoked', 'invitation', p_invitation::text);
end;
$$;

-------------------------------------------------------------------------------
-- get_invitation: details for the accept page (token holder only)
-------------------------------------------------------------------------------
create function public.get_invitation(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inv record;
begin
  if auth.uid() is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    return null;
  end if;

  select i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at, t.name as tenant_name
    into v_inv
    from public.tenant_invitations i
    join public.tenants t on t.id = i.tenant_id
   where i.token_hash = extensions.digest(p_token, 'sha256');

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'tenant_name', v_inv.tenant_name,
    'email', v_inv.email,
    'role', v_inv.role,
    'expires_at', v_inv.expires_at,
    'status', case
      when v_inv.accepted_at is not null then 'accepted'
      when v_inv.revoked_at is not null then 'revoked'
      when v_inv.expires_at <= now() then 'expired'
      else 'pending'
    end
  );
end;
$$;

-------------------------------------------------------------------------------
-- accept_invitation
-------------------------------------------------------------------------------
create function public.accept_invitation(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_user_email text;
  v_inv public.tenant_invitations;
  v_slug text;
begin
  if v_uid is null then
    raise exception using errcode = 'HX003', message = 'Not authenticated.';
  end if;

  select lower(u.email) into v_user_email
    from auth.users u where u.id = v_uid and u.email_confirmed_at is not null;
  if v_user_email is null then
    raise exception using errcode = 'HX001', message = 'Email address not verified.';
  end if;

  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'HX004', message = 'Invalid invitation.';
  end if;

  select * into v_inv
    from public.tenant_invitations i
   where i.token_hash = extensions.digest(p_token, 'sha256')
   for update;

  if not found or v_inv.revoked_at is not null or v_inv.accepted_at is not null
     or v_inv.expires_at <= now() then
    raise exception using errcode = 'HX004', message = 'Invalid invitation.';
  end if;

  if v_inv.email <> v_user_email then
    raise exception using errcode = 'HX005', message = 'Invitation is for a different email.';
  end if;

  insert into public.tenant_memberships (tenant_id, user_id, role, invited_by)
  values (v_inv.tenant_id, v_uid, v_inv.role, v_inv.invited_by)
  on conflict (tenant_id, user_id) do nothing;

  update public.tenant_invitations
     set accepted_at = now(), accepted_by = v_uid
   where id = v_inv.id;

  perform app.audit(v_inv.tenant_id, 'invitation.accepted', 'invitation', v_inv.id::text,
                    jsonb_build_object('role', v_inv.role));

  select t.slug into v_slug from public.tenants t where t.id = v_inv.tenant_id;
  return jsonb_build_object('tenant_id', v_inv.tenant_id, 'slug', v_slug);
end;
$$;

-------------------------------------------------------------------------------
-- update_member_role (mirrors assignableRoles() in packages/core/src/rbac.ts)
-------------------------------------------------------------------------------
create function public.update_member_role(p_tenant uuid, p_user uuid, p_role public.tenant_role)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_role public.tenant_role := app.member_role(p_tenant);
  v_current public.tenant_role;
begin
  if v_uid is null or v_actor_role is null or v_actor_role not in ('owner', 'admin') then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  if p_user = v_uid then
    raise exception using errcode = 'HX008', message = 'Cannot change your own role.';
  end if;

  select m.role into v_current
    from public.tenant_memberships m
   where m.tenant_id = p_tenant and m.user_id = p_user
   for update;

  if v_current is null then
    raise exception using errcode = 'HX007', message = 'Member not found.';
  end if;

  -- Only owners can grant or take away the owner role.
  if v_actor_role <> 'owner' and (v_current = 'owner' or p_role = 'owner') then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  if v_current = p_role then
    return;
  end if;

  update public.tenant_memberships set role = p_role
   where tenant_id = p_tenant and user_id = p_user;

  perform app.audit(p_tenant, 'member.role_changed', 'user', p_user::text,
                    jsonb_build_object('from', v_current, 'to', p_role));
end;
$$;

-------------------------------------------------------------------------------
-- remove_member (also used to leave a workspace)
-------------------------------------------------------------------------------
create function public.remove_member(p_tenant uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_role public.tenant_role := app.member_role(p_tenant);
  v_target public.tenant_role;
  v_leaving boolean := (p_user = v_uid);
begin
  if v_uid is null or v_actor_role is null
     or (not v_leaving and v_actor_role not in ('owner', 'admin')) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  select m.role into v_target
    from public.tenant_memberships m
   where m.tenant_id = p_tenant and m.user_id = p_user
   for update;

  if v_target is null then
    raise exception using errcode = 'HX007', message = 'Member not found.';
  end if;

  if not v_leaving and v_actor_role <> 'owner' and v_target = 'owner' then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;

  -- Last-owner protection is enforced by trigger app.ensure_tenant_has_owner (HX006).
  delete from public.tenant_memberships where tenant_id = p_tenant and user_id = p_user;

  perform app.audit(p_tenant, case when v_leaving then 'member.left' else 'member.removed' end,
                    'user', p_user::text, jsonb_build_object('role', v_target));
end;
$$;

-------------------------------------------------------------------------------
-- Grants: authenticated users only (never anon)
-------------------------------------------------------------------------------
revoke all on function
  public.create_tenant(text, text),
  public.create_invitation(uuid, text, public.tenant_role),
  public.revoke_invitation(uuid),
  public.get_invitation(text),
  public.accept_invitation(text),
  public.update_member_role(uuid, uuid, public.tenant_role),
  public.remove_member(uuid, uuid)
from public, anon;

grant execute on function
  public.create_tenant(text, text),
  public.create_invitation(uuid, text, public.tenant_role),
  public.revoke_invitation(uuid),
  public.get_invitation(text),
  public.accept_invitation(text),
  public.update_member_role(uuid, uuid, public.tenant_role),
  public.remove_member(uuid, uuid)
to authenticated, service_role;

-- Internal helpers stay private.
revoke all on function app.audit(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function app.handle_new_user(), app.handle_user_email_change(),
  app.ensure_tenant_has_owner(), app.prevent_audit_mutation(), app.set_updated_at()
from public, anon, authenticated;
