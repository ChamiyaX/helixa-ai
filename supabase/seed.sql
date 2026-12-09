-- Helixa AI — LOCAL DEVELOPMENT SEED ONLY. Never run against staging/production.
-- Demo users all share the test-only password below. These are fake .test addresses.
--   Password for every seeded user: HelixaDev2026!
--
-- Tenant "Acme Lanka" (slug acme-lanka): owner/admin/supervisor/agent/viewer @acme.test
-- Tenant "Beta Stores" (slug beta-stores): owner@beta.test (on the free trial)
-- Platform admin: platform@helixa.test (must set up MFA before /admin opens)

do $$
declare
  v_password text := extensions.crypt('HelixaDev2026!', extensions.gen_salt('bf'));
  v_user record;
begin
  for v_user in
    select * from (values
      ('00000000-0000-4000-a000-00000000a001'::uuid, 'owner@acme.test',      'Amaya Owner'),
      ('00000000-0000-4000-a000-00000000a002'::uuid, 'admin@acme.test',      'Ashan Admin'),
      ('00000000-0000-4000-a000-00000000a003'::uuid, 'supervisor@acme.test', 'Sachini Supervisor'),
      ('00000000-0000-4000-a000-00000000a004'::uuid, 'agent@acme.test',      'Kasun Agent'),
      ('00000000-0000-4000-a000-00000000a005'::uuid, 'viewer@acme.test',     'Nimali Viewer'),
      ('00000000-0000-4000-a000-00000000b001'::uuid, 'owner@beta.test',      'Bimal Owner'),
      ('00000000-0000-4000-a000-00000000c001'::uuid, 'platform@helixa.test', 'Pasan Platform')
    ) as t(id, email, display_name)
  loop
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, reauthentication_token, phone_change, phone_change_token
    ) values (
      '00000000-0000-0000-0000-000000000000', v_user.id, 'authenticated', 'authenticated',
      v_user.email, v_password, now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      jsonb_build_object('display_name', v_user.display_name),
      now(), now(), '', '', '', '', '', '', '', ''
    );

    insert into auth.identities (
      id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
    ) values (
      gen_random_uuid(), v_user.id, v_user.id::text, 'email',
      jsonb_build_object('sub', v_user.id::text, 'email', v_user.email, 'email_verified', true),
      now(), now(), now()
    );
  end loop;
end
$$;

insert into public.tenants (id, slug, name, created_by) values
  ('00000000-0000-4000-b000-00000000000a', 'acme-lanka', 'Acme Lanka', '00000000-0000-4000-a000-00000000a001'),
  ('00000000-0000-4000-b000-00000000000b', 'beta-stores', 'Beta Stores', '00000000-0000-4000-a000-00000000b001');

-- Acme is a paying Growth customer (a manual, already-paid period); Beta keeps the trial.
-- Before the members: the trial allows one team member.
update public.subscriptions
   set plan_id = 'growth', status = 'active', trial_ends_at = null,
       current_period_start = now() - interval '5 days', current_period_end = now() + interval '25 days'
 where tenant_id = '00000000-0000-4000-b000-00000000000a';

insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-00000000a001', 'owner'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-00000000a002', 'admin'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-00000000a003', 'supervisor'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-00000000a004', 'agent'),
  ('00000000-0000-4000-b000-00000000000a', '00000000-0000-4000-a000-00000000a005', 'viewer'),
  ('00000000-0000-4000-b000-00000000000b', '00000000-0000-4000-a000-00000000b001', 'owner');

insert into public.tenant_settings (tenant_id) values
  ('00000000-0000-4000-b000-00000000000a'),
  ('00000000-0000-4000-b000-00000000000b');

insert into public.onboarding_progress (tenant_id, step, completed_at)
select t.id, s.step, case when s.step in ('workspace_created', 'team_invited') then now() end
from public.tenants t
cross join unnest(array[
  'workspace_created', 'team_invited', 'whatsapp_connected',
  'assistant_configured', 'knowledge_added', 'test_conversation'
]) as s(step);

insert into public.platform_admins (user_id, role) values
  ('00000000-0000-4000-a000-00000000c001', 'platform_admin');

-- LOCAL SEED ONLY: a verified TOTP factor for the platform admin, so the admin
-- area (which needs two-step verification) can be tested. The key is a public
-- test value (also in apps/web/tests/e2e/totp.ts); add it to an authenticator
-- app to sign in by hand. The local stack stores factor keys unencrypted.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
values ('00000000-0000-4000-a000-0000000f0001', '00000000-0000-4000-a000-00000000c001',
        'Seed authenticator', 'totp', 'verified', now(), now(), 'JBSWY3DPEHPK3PXPHELIXALOCALTEST2');

insert into public.audit_logs (tenant_id, actor_type, action, target_type, target_id, metadata)
select id, 'system', 'tenant.seeded', 'tenant', id::text, jsonb_build_object('source', 'seed.sql')
from public.tenants;

-- Local worker login (LOCAL ONLY). Staging/production create their own login with a
-- generated password: see docs/deployment.md ("Worker database role").
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'helixa_worker_local') then
    create role helixa_worker_local login password 'helixa-worker-local-dev' in role helixa_worker;
  end if;
end
$$;
