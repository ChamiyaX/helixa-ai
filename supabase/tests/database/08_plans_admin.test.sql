-- Phase 8: plans and limits (seats, knowledge sources, storage), subscription
-- and service states, billing RPCs and RLS, invoices and verified payments,
-- platform admin RPCs (MFA required, audited), support grants for content.
-- Tenant A: owner …01, admin …02, agent …04. Tenant B: owner …09.
-- Platform: admin …a1, support …a2. Plain user …99.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a8a8a8a8-0000-4000-8000-000000000001', 'a-owner@plans.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-0000-4000-8000-000000000002', 'a-admin@plans.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-0000-4000-8000-000000000004', 'a-agent@plans.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-0000-4000-8000-000000000005', 'a-extra@plans.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-0000-4000-8000-000000000009', 'b-owner@plans.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-0000-4000-8000-0000000000a1', 'staff-admin@plans.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-0000-4000-8000-0000000000a2', 'staff-support@plans.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-0000-4000-8000-000000000099', 'nobody@plans.test', now(), 'authenticated', 'authenticated');
insert into public.platform_admins (user_id, role) values
  ('a8a8a8a8-0000-4000-8000-0000000000a1', 'platform_admin'),
  ('a8a8a8a8-0000-4000-8000-0000000000a2', 'platform_support');

insert into public.tenants (id, slug, name) values
  ('b8b8b8b8-0000-4000-8000-000000000001', 'plans-tenant-a', 'Tenant A'),
  ('b8b8b8b8-0000-4000-8000-000000000002', 'plans-tenant-b', 'Tenant B');
insert into public.tenant_settings (tenant_id) values
  ('b8b8b8b8-0000-4000-8000-000000000001'), ('b8b8b8b8-0000-4000-8000-000000000002');

---------------------------------------------------------------------------
-- New workspaces start on the default plan's trial
---------------------------------------------------------------------------
select is((select plan_id || '/' || status from public.subscriptions
            where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001'),
  'trial/trialing', 'a new workspace starts on the trial');
select ok((select trial_ends_at between now() + interval '2 days' and now() + interval '4 days'
             from public.subscriptions where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001'),
  'the trial lasts 3 days');
select is((select max_seats || '/' || max_ai_replies_month from public.plans where id = 'trial'), '1/100',
  'the trial allows one team member and 100 AI replies a month');
select is((select max_ai_replies_month from public.plans where id = 'starter'), 2500, 'Starter: 2,500 AI replies');
select is((select max_ai_replies_month from public.plans where id = 'growth'), 10000, 'Growth: 10,000 AI replies');
select is((select column_default from information_schema.columns
            where table_schema = 'public' and table_name = 'assistant_configurations'
              and column_name = 'monthly_reply_limit'), '1000000',
  'the assistant''s own reply limit is only a high safety cap: the plan decides');
select is(app.subscription_state('b8b8b8b8-0000-4000-8000-000000000001'), 'trialing', 'state: trialing');
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000001'), 'active', 'a trial is in service');
select is((select count(*)::int from public.plans where is_default), 1, 'exactly one default plan');
select throws_ok($$ insert into public.plans (id, name, is_default) values ('test_default2', 'Second default', true) $$,
  '23505', null, 'a second default plan is refused');

---------------------------------------------------------------------------
-- Seat limit (members + pending invitations)
---------------------------------------------------------------------------
-- A test plan with 3 seats.
insert into public.plans (id, name, max_seats, max_knowledge_sources, max_storage_mb, is_public)
values ('test_small', 'Test small', 3, 1, 1, false);
update public.subscriptions set plan_id = 'test_small', status = 'active', trial_ends_at = null,
       current_period_end = now() + interval '20 days'
 where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001';

insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b8b8b8b8-0000-4000-8000-000000000001', 'a8a8a8a8-0000-4000-8000-000000000001', 'owner'),
  ('b8b8b8b8-0000-4000-8000-000000000001', 'a8a8a8a8-0000-4000-8000-000000000002', 'admin');
insert into public.tenant_invitations (tenant_id, email, role, token_hash, expires_at)
values ('b8b8b8b8-0000-4000-8000-000000000001', 'pending@plans.test', 'agent', '\x01', now() + interval '7 days');
select throws_ok(
  $$ insert into public.tenant_invitations (tenant_id, email, role, token_hash, expires_at)
     values ('b8b8b8b8-0000-4000-8000-000000000001', 'more@plans.test', 'agent', '\x02', now() + interval '7 days') $$,
  'HX027', null, 'an invitation beyond the seat limit is refused (2 members + 1 pending = 3)');
-- The pending invitation's seat is used when it is accepted.
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b8b8b8b8-0000-4000-8000-000000000001', 'a8a8a8a8-0000-4000-8000-000000000004', 'agent');
select throws_ok(
  $$ insert into public.tenant_memberships (tenant_id, user_id, role) values
     ('b8b8b8b8-0000-4000-8000-000000000001', 'a8a8a8a8-0000-4000-8000-000000000005', 'viewer') $$,
  'HX027', null, 'a fourth member is refused on a 3-seat plan');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b8b8b8b8-0000-4000-8000-000000000002', 'a8a8a8a8-0000-4000-8000-000000000009', 'owner');

---------------------------------------------------------------------------
-- Knowledge sources and storage
---------------------------------------------------------------------------
insert into public.knowledge_sources (tenant_id, type, title, faq_question, faq_answer)
values ('b8b8b8b8-0000-4000-8000-000000000001', 'faq', 'Q1', 'Hours?', '9 to 6');
select throws_ok($$ select app.check_knowledge_quota('b8b8b8b8-0000-4000-8000-000000000001') $$,
  'HX020', null, 'the plan''s knowledge source limit applies');
select lives_ok($$ select app.check_knowledge_quota('b8b8b8b8-0000-4000-8000-000000000002') $$,
  'another workspace on the trial has room');
insert into public.knowledge_sources (tenant_id, type, title, file_path, file_name, file_kind, file_size, file_sha256, scan_status)
values ('b8b8b8b8-0000-4000-8000-000000000001', 'file', 'F1', 'b8/f1.pdf', 'f1.pdf', 'pdf', 600000, repeat('a', 64), 'pending');
select throws_ok(
  $$ insert into public.knowledge_sources (tenant_id, type, title, file_path, file_name, file_kind, file_size, file_sha256, scan_status)
     values ('b8b8b8b8-0000-4000-8000-000000000001', 'file', 'F2', 'b8/f2.pdf', 'f2.pdf', 'pdf', 600000, repeat('b', 64), 'pending') $$,
  'HX029', null, 'a file beyond the 1 MB storage limit is refused');

---------------------------------------------------------------------------
-- Subscription and service states
---------------------------------------------------------------------------
select is(app.subscription_state('b8b8b8b8-0000-4000-8000-000000000001'), 'active', 'state: active');
update public.subscriptions set current_period_start = now() - interval '60 days', current_period_end = now() - interval '3 days'
 where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001';
select is(app.subscription_state('b8b8b8b8-0000-4000-8000-000000000001'), 'past_due', 'just after the period: past due');
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000001'), 'active', 'past due keeps service (grace)');
update public.subscriptions set current_period_start = now() - interval '60 days', current_period_end = now() - interval '20 days'
 where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001';
select is(app.subscription_state('b8b8b8b8-0000-4000-8000-000000000001'), 'overdue', 'after 14 days: overdue');
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000001'), 'paused', 'overdue pauses service');
update public.subscriptions set status = 'trialing', trial_ends_at = now() - interval '1 minute', current_period_end = null
 where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001';
select is(app.subscription_state('b8b8b8b8-0000-4000-8000-000000000001'), 'trial_ended', 'state: trial ended');
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000001'), 'paused', 'an ended trial pauses service');
update public.subscriptions set status = 'canceled', current_period_end = now() + interval '5 days'
 where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001';
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000001'), 'active', 'canceled keeps service until the period ends');
update public.subscriptions set status = 'expired' where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001';
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000001'), 'paused', 'expired pauses service');
update public.subscriptions set status = 'active', current_period_end = now() + interval '20 days', trial_ends_at = null
 where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001';
update public.tenants set status = 'suspended' where id = 'b8b8b8b8-0000-4000-8000-000000000002';
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000002'), 'suspended', 'a suspended workspace is suspended');
update public.tenants set status = 'active' where id = 'b8b8b8b8-0000-4000-8000-000000000002';

-- Test-only (rolled back): JWT helper.
create function pg_temp.as_user(p_sub text, p_aal text default 'aal1') returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

-- An invoice for the RLS checks below.
insert into public.billing_invoices (id, tenant_id, number, plan_id, amount_minor, currency, description,
                                     period_start, period_end, due_at)
values ('c8c8c8c8-0000-4000-8000-000000000001', 'b8b8b8b8-0000-4000-8000-000000000001', 'HX-2026-900001',
        'test_small', 500000, 'LKR', 'Test month', now(), now() + interval '1 month', now() + interval '7 days');

---------------------------------------------------------------------------
-- RLS and workspace RPCs
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000001');
select is((select count(*)::int from public.subscriptions where tenant_id in
            ('b8b8b8b8-0000-4000-8000-000000000001', 'b8b8b8b8-0000-4000-8000-000000000002')),
  1, 'an owner sees only their own subscription');
select is((select count(*)::int from public.billing_invoices where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001'),
  1, 'the owner sees invoices');
select is((select count(*)::int from public.plans where id = 'test_small'), 1,
  'members see their own (private) plan');
select is((billing_overview('b8b8b8b8-0000-4000-8000-000000000001') -> 'plan' ->> 'id'), 'test_small',
  'billing overview returns the plan');
select is((billing_overview('b8b8b8b8-0000-4000-8000-000000000001') ->> 'meta_billing_mode'), 'tenant_direct',
  'billing overview explains the Meta billing arrangement');
select ok((billing_overview('b8b8b8b8-0000-4000-8000-000000000001') -> 'usage' -> 'ai') is not null,
  'billing overview has AI usage separately');
select throws_ok($$ select public.billing_overview('b8b8b8b8-0000-4000-8000-000000000002') $$,
  'HX003', null, 'no billing overview for another workspace');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000004');
select is((select count(*)::int from public.billing_invoices), 0, 'agents do not see invoices');
select throws_ok($$ select public.billing_overview('b8b8b8b8-0000-4000-8000-000000000001') $$,
  'HX003', null, 'agents get no billing overview');
select throws_ok($$ select public.set_subscription_cancellation('b8b8b8b8-0000-4000-8000-000000000001', true) $$,
  'HX003', null, 'agents cannot cancel');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000002');
select is((select count(*)::int from public.billing_invoices), 0, 'admins do not see invoices (owner only)');
select throws_ok($$ select public.set_subscription_cancellation('b8b8b8b8-0000-4000-8000-000000000001', true) $$,
  'HX003', null, 'admins cannot cancel (owner only)');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000099');
select is((select count(*)::int from public.plans where id = 'test_small'), 0, 'private plans are hidden from others');
select is((select count(*)::int from public.plans where id in ('starter', 'growth', 'business')), 3,
  'public plans are listed');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000001');
select lives_ok($$ select public.set_subscription_cancellation('b8b8b8b8-0000-4000-8000-000000000001', true) $$,
  'the owner can cancel at the end of the period');
select is(app.subscription_state('b8b8b8b8-0000-4000-8000-000000000001'), 'canceling', 'state: canceling');
select lives_ok($$ select public.set_subscription_cancellation('b8b8b8b8-0000-4000-8000-000000000001', false) $$,
  'and undo it');
select is(app.subscription_state('b8b8b8b8-0000-4000-8000-000000000001'), 'active', 'state: active again');
reset role;
select is((select count(*)::int from public.audit_logs where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001'
            and action in ('billing.cancel_requested', 'billing.cancel_undone')), 2, 'cancellation is audited');

-- Not callable by users: applying payments.
set local role authenticated;
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000001');
select throws_ok(
  $$ select app.apply_payment_event('manual', 'x', 'c8c8c8c8-0000-4000-8000-000000000001', 'payment_succeeded',
       500000, 'LKR', 'staff_attestation', 'ref', null) $$,
  '42501', null, 'users cannot apply payment events');

---------------------------------------------------------------------------
-- Platform admin RPCs need platform staff with MFA
---------------------------------------------------------------------------
select throws_ok($$ select * from public.admin_tenants() $$, 'HX031', null, 'workspace owners are not platform staff');
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a1', 'aal1');
select throws_ok($$ select * from public.admin_tenants() $$, 'HX031', null, 'platform admin without MFA is refused');
select throws_ok($$ select public.admin_set_tenant_status('b8b8b8b8-0000-4000-8000-000000000002', 'suspended', 'abuse report') $$,
  'HX031', null, 'no suspension without MFA');
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a2', 'aal2');
select ok((select count(*) from public.admin_tenants() where slug like 'plans-tenant-%') = 2,
  'support staff with MFA can list workspaces');
select throws_ok($$ select public.admin_set_tenant_status('b8b8b8b8-0000-4000-8000-000000000002', 'suspended', 'abuse report') $$,
  'HX031', null, 'support staff cannot suspend');
select throws_ok($$ select public.admin_create_invoice('b8b8b8b8-0000-4000-8000-000000000002', 'starter', 100, 'LKR', 'x month',
                       now(), now() + interval '1 month', now()) $$,
  'HX031', null, 'support staff cannot create invoices');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a1', 'aal2');
select ok((select count(*) from public.admin_tenants() where slug like 'plans-tenant-%') = 2,
  'platform admin with MFA lists workspaces');
select ok(public.admin_overview() ? 'tenants', 'overview returns counts');
select is((public.admin_tenant_detail('b8b8b8b8-0000-4000-8000-000000000001') -> 'tenant' ->> 'slug'),
  'plans-tenant-a', 'workspace detail');

-- Suspend / reactivate (reason required; audited as platform admin).
select throws_ok($$ select public.admin_set_tenant_status('b8b8b8b8-0000-4000-8000-000000000002', 'suspended', '') $$,
  '22023', null, 'a reason is required to suspend');
select lives_ok($$ select public.admin_set_tenant_status('b8b8b8b8-0000-4000-8000-000000000002', 'suspended', 'Unpaid for 60 days') $$,
  'platform admin suspends a workspace');
select is((select status::text from public.tenants where id = 'b8b8b8b8-0000-4000-8000-000000000002'), 'suspended',
  'the workspace is suspended');
select lives_ok($$ select public.admin_set_tenant_status('b8b8b8b8-0000-4000-8000-000000000002', 'active', 'Paid in full now') $$,
  'and reactivates it');
reset role;
select is((select count(*)::int from public.audit_logs where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000002'
            and actor_type = 'platform_admin' and action in ('tenant.suspended', 'tenant.reactivated')
            and metadata ? 'reason'), 2, 'suspension and reactivation are audited with the reason');

-- Plans.
set local role authenticated;
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a1', 'aal2');
select lives_ok($$ select public.admin_save_plan('test_custom', 'Custom', '', 900000, 'lkr', 'month', 0, false, true, 9,
                       50, null, null, 100, 5000) $$, 'platform admin creates a plan');
select is((select currency || '/' || max_seats from public.plans where id = 'test_custom'), 'LKR/50', 'the plan is saved');
select throws_ok($$ select public.admin_save_plan('trial', 'Free trial', '', 0, 'LKR', 'month', 14, true, false, 0,
                       5, 200, 1000000, 20, 100) $$, '22023', null, 'the default plan cannot be deactivated');

-- Subscription changes (audited).
select lives_ok($$ select public.admin_update_subscription('b8b8b8b8-0000-4000-8000-000000000002', 'starter', 'active',
                       null, now() + interval '30 days', false, 'Moved to Starter after call') $$,
  'platform admin changes a subscription');
select is((select plan_id || '/' || status from public.subscriptions where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000002'),
  'starter/active', 'the subscription changed');
select throws_ok($$ select public.admin_update_subscription('b8b8b8b8-0000-4000-8000-000000000002', 'nope', 'active',
                       null, null, false, 'Bad plan name') $$, '22023', null, 'unknown plans are refused');

---------------------------------------------------------------------------
-- Invoices and payments: paid only through a verified payment event
---------------------------------------------------------------------------
select lives_ok($$ select set_config('test.inv', public.admin_create_invoice('b8b8b8b8-0000-4000-8000-000000000002', 'starter',
                       500000, 'lkr', 'Starter, January', now(), now() + interval '60 days', now() + interval '7 days')::text, true) $$,
  'platform admin issues an invoice');
select matches((select number from public.billing_invoices where id = current_setting('test.inv')::uuid),
  '^HX-[0-9]{4}-[0-9]{6}$', 'invoices are numbered');
select throws_ok($$ select public.admin_record_manual_payment(current_setting('test.inv')::uuid, 500000, 'LKR', '', null, 'request-key-1') $$,
  '22023', null, 'a manual payment needs a reference');
select is(public.admin_record_manual_payment(current_setting('test.inv')::uuid, 400000, 'LKR', 'BOC-778812', null, 'request-key-1'),
  'amount_mismatch', 'a payment of the wrong amount does not pay the invoice');
select is((select status from public.billing_invoices where id = current_setting('test.inv')::uuid), 'open',
  'the invoice stays open');
select is(public.admin_record_manual_payment(current_setting('test.inv')::uuid, 500000, 'LKR', 'BOC-778813', 'Bank transfer', 'request-key-2'),
  'applied', 'the right amount pays it');
select is(public.admin_record_manual_payment(current_setting('test.inv')::uuid, 500000, 'LKR', 'BOC-778813', 'Bank transfer', 'request-key-2'),
  'duplicate', 'recording the same payment twice is a no-op');
select is((select status || '/' || paid_verification from public.billing_invoices where id = current_setting('test.inv')::uuid),
  'paid/staff_attestation', 'paid, marked as recorded by staff (not a gateway)');
select ok((select current_period_end > now() + interval '59 days' from public.subscriptions
            where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000002'), 'payment extends the subscription to the invoiced period');
select is(public.admin_record_manual_payment(current_setting('test.inv')::uuid, 500000, 'LKR', 'BOC-1', null, 'request-key-3'),
  'invoice_not_open', 'a paid invoice is not paid again');
select throws_ok($$ select public.admin_void_invoice(current_setting('test.inv')::uuid, 'Wrong invoice') $$,
  'HX032', null, 'paid invoices cannot be voided');
reset role;
select throws_ok($$ update public.payment_events set amount_minor = 1 $$, '42501', null, 'payment events are append-only');
select throws_ok(
  $$ select app.apply_payment_event('manual', 'unverified-1', 'c8c8c8c8-0000-4000-8000-000000000001', 'payment_succeeded',
       500000, 'LKR', 'none', 'ref', null) $$,
  '22023', null, 'unverified payment events are refused');
select is((select count(*)::int from public.audit_logs where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000002'
            and action like 'billing.%' and actor_type = 'platform_admin'), 4,
  'invoice and every payment attempt are audited');

-- The owner sees invoices and payment events of their own workspace only.
set local role authenticated;
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000009');
select is((select count(*)::int from public.billing_invoices), 1, 'tenant B owner sees their invoice');
select is((select count(*)::int from public.payment_events), 3, 'and its payment events');
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000001');
select is((select count(*)::int from public.payment_events), 0, 'tenant A owner sees no payment events of B');

---------------------------------------------------------------------------
-- Webhook inspection and support grants
---------------------------------------------------------------------------
reset role;
insert into public.webhook_events (id, body_sha256, item_index, field, payload, tenant_id, status)
values ('d8d8d8d8-0000-4000-8000-000000000001', repeat('c', 64), 0, 'messages',
        '{"messages":[{"text":{"body":"private customer text"}}]}', 'b8b8b8b8-0000-4000-8000-000000000001', 'processed');
set local role authenticated;
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a2', 'aal2');
select is((select field from public.admin_webhook_events('b8b8b8b8-0000-4000-8000-000000000001', null, 10)
            where id = 'd8d8d8d8-0000-4000-8000-000000000001'), 'messages', 'staff see event metadata');
select throws_ok($$ select public.admin_webhook_event_payload('d8d8d8d8-0000-4000-8000-000000000001') $$,
  'HX033', null, 'the payload (customer content) needs a support grant');
select throws_ok($$ select public.admin_grant_support_access('b8b8b8b8-0000-4000-8000-000000000001',
                       'a8a8a8a8-0000-4000-8000-0000000000a2', 'Customer asked us to look', 2) $$,
  'HX031', null, 'support staff cannot grant themselves access');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a1', 'aal2');
select throws_ok($$ select public.admin_grant_support_access('b8b8b8b8-0000-4000-8000-000000000001',
                       'a8a8a8a8-0000-4000-8000-0000000000a2', 'short', 2) $$,
  '22023', null, 'a grant needs a real reason');
select throws_ok($$ select public.admin_grant_support_access('b8b8b8b8-0000-4000-8000-000000000001',
                       'a8a8a8a8-0000-4000-8000-000000000001', 'Customer asked us to look', 2) $$,
  '22023', null, 'grants only go to platform staff');
select lives_ok($$ select set_config('test.grant', public.admin_grant_support_access('b8b8b8b8-0000-4000-8000-000000000001',
                       'a8a8a8a8-0000-4000-8000-0000000000a2', 'Ticket 123: messages not arriving', 2)::text, true) $$,
  'platform admin grants time-boxed support access');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a2', 'aal1');
select ok(not app.has_support_grant('b8b8b8b8-0000-4000-8000-000000000001'),
  'a grant without MFA gives nothing');
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a2', 'aal2');
select is(public.admin_webhook_event_payload('d8d8d8d8-0000-4000-8000-000000000001') -> 'messages' -> 0 -> 'text' ->> 'body',
  'private customer text', 'with the grant, the payload can be viewed');

select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a1', 'aal2');
select lives_ok($$ select public.admin_revoke_support_access(current_setting('test.grant')::uuid) $$, 'the grant is revoked');
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a2', 'aal2');
select throws_ok($$ select public.admin_webhook_event_payload('d8d8d8d8-0000-4000-8000-000000000001') $$,
  'HX033', null, 'after revocation the payload is closed again');
reset role;
select is((select array_agg(action order by action)::text from public.audit_logs
            where tenant_id = 'b8b8b8b8-0000-4000-8000-000000000001' and action like 'support.%'),
  '{support.access_granted,support.access_revoked,support.webhook_payload_viewed}',
  'grants, payload views and revocations are audited');

---------------------------------------------------------------------------
-- Usage report and the worker
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-0000000000a2', 'aal2');
select ok((select (usage ->> 'knowledge_sources')::int from public.admin_usage_report(null)
            where slug = 'plans-tenant-a') = 2, 'the usage report counts knowledge sources');
select ok((select (usage ->> 'storage_bytes')::bigint from public.admin_usage_report(null)
            where slug = 'plans-tenant-a') = 600000, 'and storage');
select pg_temp.as_user('a8a8a8a8-0000-4000-8000-000000000001');
select throws_ok($$ select * from public.admin_usage_report(null) $$, 'HX031', null, 'not for workspace users');

reset role;
-- Test-only (rolled back): let the worker role call pgTAP's assertion functions.
grant usage on schema extensions to helixa_worker;
grant execute on all functions in schema extensions to helixa_worker;
set local role helixa_worker;
select set_config('app.tenant_id', 'b8b8b8b8-0000-4000-8000-000000000001', true);
select is((select count(*)::int from public.subscriptions), 1, 'the worker sees only its tenant''s subscription');
select is((select max_seats from app.tenant_limits('b8b8b8b8-0000-4000-8000-000000000001')), 3,
  'the worker reads its plan limits');
select is(app.service_state('b8b8b8b8-0000-4000-8000-000000000001'), 'active', 'and the service state');

select * from finish();
rollback;
