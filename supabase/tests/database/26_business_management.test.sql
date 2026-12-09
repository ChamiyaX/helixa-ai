-- Centralized Business Management: platform admin management sessions,
-- tenant isolation for business admins, audit attribution and redaction.
-- Business A: owner …01, admin …02. Business B: owner …03.
-- Platform: admin …a1, support …a2.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('c6c6c6c6-2600-4000-8000-000000000001', 'a-owner@bm.test', now(), 'authenticated', 'authenticated'),
  ('c6c6c6c6-2600-4000-8000-000000000002', 'a-admin@bm.test', now(), 'authenticated', 'authenticated'),
  ('c6c6c6c6-2600-4000-8000-000000000003', 'b-owner@bm.test', now(), 'authenticated', 'authenticated'),
  ('c6c6c6c6-2600-4000-8000-0000000000a1', 'staff-admin@bm.test', now(), 'authenticated', 'authenticated'),
  ('c6c6c6c6-2600-4000-8000-0000000000a2', 'staff-support@bm.test', now(), 'authenticated', 'authenticated');
insert into public.platform_admins (user_id, role) values
  ('c6c6c6c6-2600-4000-8000-0000000000a1', 'platform_admin'),
  ('c6c6c6c6-2600-4000-8000-0000000000a2', 'platform_support');
insert into public.tenants (id, slug, name) values
  ('d6d6d6d6-2600-4000-8000-00000000000a', 'bm-business-a', 'Business A'),
  ('d6d6d6d6-2600-4000-8000-00000000000b', 'bm-business-b', 'Business B');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('d6d6d6d6-2600-4000-8000-00000000000a', 'c6c6c6c6-2600-4000-8000-000000000001', 'owner'),
  ('d6d6d6d6-2600-4000-8000-00000000000a', 'c6c6c6c6-2600-4000-8000-000000000002', 'admin'),
  ('d6d6d6d6-2600-4000-8000-00000000000b', 'c6c6c6c6-2600-4000-8000-000000000003', 'owner');

-- One product in each business (inserted directly as the test superuser).
insert into public.products (id, tenant_id, name, price, status) values
  ('e6e6e6e6-2600-4000-8000-00000000000a', 'd6d6d6d6-2600-4000-8000-00000000000a', 'A Tea', 100, 'active'),
  ('e6e6e6e6-2600-4000-8000-00000000000b', 'd6d6d6d6-2600-4000-8000-00000000000b', 'B Coffee', 200, 'active');
insert into public.inventory (id, tenant_id, product_id, on_hand) values
  ('f6f6f6f6-2600-4000-8000-00000000000a', 'd6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-00000000000a', 10),
  ('f6f6f6f6-2600-4000-8000-00000000000b', 'd6d6d6d6-2600-4000-8000-00000000000b', 'e6e6e6e6-2600-4000-8000-00000000000b', 5);
insert into public.customers (id, tenant_id, name, phone_e164) values
  ('a7a7a7a7-2600-4000-8000-00000000000a', 'd6d6d6d6-2600-4000-8000-00000000000a', 'Customer of A', '+94770000001'),
  ('a7a7a7a7-2600-4000-8000-00000000000b', 'd6d6d6d6-2600-4000-8000-00000000000b', 'Customer of B', '+94770000002');

create function pg_temp.as_user(p_sub text, p_aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

set local role authenticated;

-------------------------------------------------------------------------------
-- Business Admin isolation (spec §10, tests 4 and 5)
-------------------------------------------------------------------------------
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-000000000002');
select is((select count(*)::int from public.products), 1, 'business A admin sees only their own products');
select is((select count(*)::int from public.products where tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000b'), 0,
  'business A admin cannot read business B products, even by asking for B''s id');
select is((select count(*)::int from public.customers where tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000b'), 0,
  'business A admin cannot read business B customers');
select throws_ok($$ select public.save_product('d6d6d6d6-2600-4000-8000-00000000000b', 'e6e6e6e6-2600-4000-8000-00000000000b',
                    '{"name":"Hijack","price":1,"status":"active"}'::jsonb) $$,
  'HX003', null, 'business A admin cannot change business B products by sending B''s tenant id');
select throws_ok($$ select public.save_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-00000000000b',
                    '{"name":"Hijack","price":1,"status":"active"}'::jsonb) $$,
  'HX059', null, 'business A admin cannot reach a business B product through their own tenant id');
select throws_ok($$ select public.adjust_stock('d6d6d6d6-2600-4000-8000-00000000000b', 'f6f6f6f6-2600-4000-8000-00000000000b', 'stock_in', 5, 'x') $$,
  'HX003', null, 'business A admin cannot adjust business B stock');
select throws_ok($$ select public.save_customer('d6d6d6d6-2600-4000-8000-00000000000b', 'a7a7a7a7-2600-4000-8000-00000000000b',
                    '{"name":"x"}'::jsonb) $$,
  'HX003', null, 'business A admin cannot edit business B customers');
select is((select count(*)::int from public.my_workspace_access('d6d6d6d6-2600-4000-8000-00000000000b')), 0,
  'business A admin has no access row for business B');
select results_eq($$ select role::text, via from public.my_workspace_access('d6d6d6d6-2600-4000-8000-00000000000a') $$,
  $$ values ('admin', 'member') $$, 'business A admin accesses A through membership');
select throws_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-00000000000b', 'Let me in please', 4) $$,
  'HX031', null, 'a business admin cannot open a management session');
select throws_ok($$ select * from public.admin_audit_search() $$,
  'HX031', null, 'a business admin cannot search the platform audit log');
select throws_ok($$ update public.audit_logs set action = 'x.y' $$, '42501', null,
  'a business admin cannot edit audit logs');

-------------------------------------------------------------------------------
-- Platform admin: no access until a management session is opened
-------------------------------------------------------------------------------
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1');
select is((select count(*)::int from public.products), 0,
  'a platform admin sees no business data without a management session');
select throws_ok($$ select public.save_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-00000000000a',
                    '{"name":"A Tea","price":120,"status":"active"}'::jsonb) $$,
  'HX003', null, 'and cannot change products');

select throws_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-00000000000a', 'short', 4) $$,
  '22023', null, 'a reason is required');
select throws_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-00000000000a', 'Fixing product prices', 48) $$,
  '22023', null, 'a session lasts at most 12 hours');
select throws_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-0000000000ff', 'Fixing product prices', 4) $$,
  'HX007', null, 'an unknown business is not found');

select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1', 'aal1');
select throws_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-00000000000a', 'Fixing product prices', 4) $$,
  'HX031', null, 'a platform admin without two-step verification cannot open a session');
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a2');
select throws_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-00000000000a', 'Fixing product prices', 4) $$,
  'HX031', null, 'support staff cannot open a management session');

-- Spec §10.1: Platform Admin can access Business A.
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1');
select lives_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-00000000000a', 'Fixing product prices', 4) $$,
  'the platform admin opens a session for business A');
select results_eq($$ select role::text, via from public.my_workspace_access('d6d6d6d6-2600-4000-8000-00000000000a') $$,
  $$ values ('admin', 'platform_admin') $$, 'access to A is through the management session, as admin');
select is((select count(*)::int from public.products), 1, 'the admin now sees business A''s products only');
select is((select name from public.customers), 'Customer of A', 'and business A''s customers only');

-- Spec §10.3: Platform Admin can update Business A's products.
select lives_ok($$ select public.save_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-00000000000a',
                    '{"name":"A Tea","price":120,"status":"active"}'::jsonb) $$,
  'the platform admin updates a business A product');
select lives_ok($$ select public.adjust_stock('d6d6d6d6-2600-4000-8000-00000000000a', 'f6f6f6f6-2600-4000-8000-00000000000a', 'stock_in', 5, 'Delivery') $$,
  'and adjusts its stock');
select throws_ok($$ select public.save_product('d6d6d6d6-2600-4000-8000-00000000000b', 'e6e6e6e6-2600-4000-8000-00000000000b',
                    '{"name":"B Coffee","price":1,"status":"active"}'::jsonb) $$,
  'HX003', null, 'a session for A gives nothing in B');

-- Owner-only powers are never granted by a management session.
select throws_ok($$ select public.request_data_export('d6d6d6d6-2600-4000-8000-00000000000a') $$,
  'HX003', null, 'a managing admin cannot export the business data (owner only)');
select throws_ok($$ select public.transfer_ownership('d6d6d6d6-2600-4000-8000-00000000000a', 'c6c6c6c6-2600-4000-8000-000000000002') $$,
  'HX003', null, 'or transfer ownership');

-- Spec §10.2: Platform Admin can access Business B (a second session).
select lives_ok($$ select public.admin_start_management('d6d6d6d6-2600-4000-8000-00000000000b', 'Checking the catalog', 1) $$,
  'the platform admin opens a session for business B');
select is((select count(*)::int from public.products), 2, 'both managed businesses are now visible');
select lives_ok($$ select public.admin_end_management('d6d6d6d6-2600-4000-8000-00000000000b') $$,
  'the admin ends the B session');
select is((select array_agg(name) from public.products), array['A Tea'], 'only A remains visible');

-- A session stops working when MFA is not in the session.
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1', 'aal1');
select is((select count(*)::int from public.products), 0, 'without aal2 the management session gives nothing');
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1');

-------------------------------------------------------------------------------
-- Spec §10.8: audit attribution
-------------------------------------------------------------------------------
reset role;
select ok(exists (select 1 from public.audit_logs
                   where tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000a' and action = 'product.updated'
                     and actor_type = 'platform_admin' and actor_role = 'platform_admin'
                     and actor_user_id = 'c6c6c6c6-2600-4000-8000-0000000000a1'),
  'the product change is audited as a platform admin action');
select ok(exists (select 1 from public.audit_logs
                   where tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000a' and action = 'support.manage_started'
                     and actor_role = 'platform_admin' and metadata ->> 'reason' = 'Fixing product prices'),
  'opening the session is audited with its reason');
select ok(exists (select 1 from public.audit_logs
                   where tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000b' and action = 'support.manage_ended'),
  'ending the session is audited');

-- Secrets never reach the audit log, whatever the caller passes.
select app.audit('d6d6d6d6-2600-4000-8000-00000000000a', 'test.redaction', 'x', 'y',
  '{"password":"hunter2","nested":{"access_token":"abc","api_key":"k"},"note":"kept","max_ai_tokens_month":5}'::jsonb);
select results_eq($$ select metadata ->> 'password', metadata -> 'nested' ->> 'access_token',
                            metadata -> 'nested' ->> 'api_key', metadata ->> 'note', metadata ->> 'max_ai_tokens_month'
                       from public.audit_logs where action = 'test.redaction' $$,
  $$ values ('[redacted]', '[redacted]', '[redacted]', 'kept', '5') $$,
  'passwords, tokens and keys are redacted; ordinary fields are kept');

-- Members' own actions record their role.
set local role authenticated;
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-000000000002');
select lives_ok($$ select public.save_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-00000000000a',
                    '{"name":"A Tea","price":125,"status":"active"}'::jsonb) $$, 'the business admin edits their product');
reset role;
select is((select actor_role from public.audit_logs where action = 'product.updated'
             and actor_user_id = 'c6c6c6c6-2600-4000-8000-000000000002' limit 1), 'admin',
  'a member''s audit entry records their role');

-- The platform audit search finds both, for staff.
set local role authenticated;
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a2');
select ok((select count(*) from public.admin_audit_search(p_tenant => 'd6d6d6d6-2600-4000-8000-00000000000a',
                                                           p_module => 'product')) >= 2,
  'staff can search the audit log by business and module');
select is((select count(*)::int from public.admin_audit_search(p_actor_type => 'platform_admin', p_query => 'Fixing product')), 1,
  'and by actor type and text');


-------------------------------------------------------------------------------
-- Business Management list and overview (spec §2)
-------------------------------------------------------------------------------
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-000000000001');
select throws_ok($$ select * from public.admin_businesses() $$, 'HX031', null,
  'a business owner cannot list businesses');
select throws_ok($$ select public.admin_business_overview('d6d6d6d6-2600-4000-8000-00000000000b') $$, 'HX031', null,
  'or read another business''s overview');
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a2');
select results_eq($$ select name, owner_email, products, customers, total_count
                       from public.admin_businesses('bm-business-a') $$,
  $$ values ('Business A', 'a-owner@bm.test', 1::bigint, 1::bigint, 1::bigint) $$,
  'staff search by address returns the business with its owner and counts');
select is((select count(*)::int from public.admin_businesses('a-owner@bm.test')), 1, 'search by owner email');
select is((select count(*)::int from public.admin_businesses('d6d6d6d6-2600-4000-8000-00000000000b')), 1, 'search by business ID');
select is((select count(*)::int from public.admin_businesses('bm-business', 'suspended')), 0, 'status filter');
select is((select count(*)::int from public.admin_businesses('bm-business', null, 'not_connected')), 2, 'WhatsApp filter');
select is((select count(*)::int from public.admin_businesses('bm-business', null, null, 1, 0)), 1, 'page size');
select is((select max(total_count)::int from public.admin_businesses('bm-business', null, null, 1, 1)), 2,
  'the total is reported on every page');
select throws_ok($$ select * from public.admin_businesses(null, 'bogus') $$, '22023', null, 'bad filters are refused');
select is((public.admin_business_overview('d6d6d6d6-2600-4000-8000-00000000000a') -> 'counts' ->> 'products')::int, 1,
  'the overview counts the business''s products');
select is(public.admin_business_overview('d6d6d6d6-2600-4000-8000-0000000000ff'), null, 'an unknown business has no overview');

select * from finish();
rollback;
