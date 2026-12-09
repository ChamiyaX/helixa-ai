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


-------------------------------------------------------------------------------
-- Per-business modules (spec §3)
-------------------------------------------------------------------------------
reset role;
-- A second product in A with an open order, and a third with no orders.
insert into public.products (id, tenant_id, name, price, status) values
  ('e6e6e6e6-2600-4000-8000-0000000000a2', 'd6d6d6d6-2600-4000-8000-00000000000a', 'A Ordered', 50, 'active'),
  ('e6e6e6e6-2600-4000-8000-0000000000a3', 'd6d6d6d6-2600-4000-8000-00000000000a', 'A Spare', 70, 'active');
insert into public.orders (id, tenant_id, order_number, source, payment_method, subtotal, grand_total, currency,
                           idempotency_key, tracking_token) values
  ('b8b8b8b8-2600-4000-8000-00000000000a', 'd6d6d6d6-2600-4000-8000-00000000000a', 'BM-0001', 'manual', 'cod',
   50, 50, 'LKR', 'bm-test-order-1', repeat('t', 40));
insert into public.order_items (tenant_id, order_id, product_id, product_name_snapshot, unit_price, quantity, line_total)
values ('d6d6d6d6-2600-4000-8000-00000000000a', 'b8b8b8b8-2600-4000-8000-00000000000a',
        'e6e6e6e6-2600-4000-8000-0000000000a2', 'A Ordered', 50, 1, 50);

set local role authenticated;
-- The platform admin's session for A is still open.
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1');

-- A. Business profile
select lives_ok($$ select public.save_business_profile('d6d6d6d6-2600-4000-8000-00000000000a',
  '{"business_category":"Tea shop","address":"1 Main St","website":"https://a.example",
    "social_links":{"facebook":"https://facebook.com/a"}}'::jsonb) $$, 'the managing admin saves the business profile');
select throws_ok($$ select public.save_business_profile('d6d6d6d6-2600-4000-8000-00000000000a',
  '{"website":"javascript:alert(1)"}'::jsonb) $$, '22023', null, 'only http(s) websites are accepted');
select throws_ok($$ select public.save_business_profile('d6d6d6d6-2600-4000-8000-00000000000a',
  '{"social_links":{"myspace":"https://myspace.com/a"}}'::jsonb) $$, '22023', null, 'unknown social networks are refused');
select throws_ok($$ select public.save_business_profile('d6d6d6d6-2600-4000-8000-00000000000b', '{}'::jsonb) $$,
  'HX003', null, 'the profile of an unmanaged business cannot be changed');

-- B. Products: safe deletion
select throws_ok($$ select public.delete_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-0000000000a2') $$,
  'HX071', null, 'a product in an open order cannot be deleted');
select throws_ok($$ select public.delete_product('d6d6d6d6-2600-4000-8000-00000000000b', 'e6e6e6e6-2600-4000-8000-00000000000b') $$,
  'HX003', null, 'a product of an unmanaged business cannot be deleted');
select throws_ok($$ select public.delete_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-00000000000b') $$,
  'HX059', null, 'another business''s product cannot be deleted through this business''s id');
select lives_ok($$ select public.delete_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-0000000000a3') $$,
  'a product without open orders is deleted');
select is((select count(*)::int from public.products where id = 'e6e6e6e6-2600-4000-8000-0000000000a3'), 0, 'and is gone');

-- E. Orders: status changes are audited
select lives_ok($$ select public.set_order_status('d6d6d6d6-2600-4000-8000-00000000000a',
  'b8b8b8b8-2600-4000-8000-00000000000a', 'cancelled', 'Customer changed their mind') $$, 'the admin cancels the order');
select lives_ok($$ select public.delete_product('d6d6d6d6-2600-4000-8000-00000000000a', 'e6e6e6e6-2600-4000-8000-0000000000a2') $$,
  'once the order is closed the product can be deleted');
select is((select product_name_snapshot from public.order_items where order_id = 'b8b8b8b8-2600-4000-8000-00000000000a'),
  'A Ordered', 'the past order keeps its item snapshot');

-- F. Knowledge: manual text
select lives_ok($$ select public.create_text_source('d6d6d6d6-2600-4000-8000-00000000000a', 'Opening hours',
  'We are open 9 to 5, Monday to Saturday.') $$, 'the managing admin adds a text entry');
select throws_ok($$ select public.create_text_source('d6d6d6d6-2600-4000-8000-00000000000b', 'x', 'y') $$,
  'HX003', null, 'and cannot add knowledge to an unmanaged business');
select throws_ok($$ select public.create_text_source('d6d6d6d6-2600-4000-8000-00000000000a', 'Empty', '   ') $$,
  '22023', null, 'empty text is refused');

-- Index it as the worker would, then edit: the old text leaves search at once.
reset role;
create temp table bm_text as
  select id, tenant_id from public.knowledge_sources where title = 'Opening hours';
grant select on bm_text to helixa_worker, authenticated;
set local role helixa_worker;
select set_config('app.tenant_id', 'd6d6d6d6-2600-4000-8000-00000000000a', true);
insert into public.knowledge_documents (id, tenant_id, source_id, revision, ordinal, title)
  select 'd8d8d8d8-2600-4000-8000-00000000000a', tenant_id, id, 1, 0, 'Opening hours' from bm_text;
insert into public.knowledge_chunks (tenant_id, source_id, document_id, ordinal, content, tokens, embedding)
  select tenant_id, id, 'd8d8d8d8-2600-4000-8000-00000000000a', 0, 'We are open 9 to 5', 5,
         array_fill(0.01::real, array[1536])::extensions.vector from bm_text;
select is((select count(*)::int from app.match_knowledge_chunks(array_fill(0.01::real, array[1536])::extensions.vector, 10)), 1,
  'the worker bound to A retrieves A''s text');
select set_config('app.tenant_id', 'd6d6d6d6-2600-4000-8000-00000000000b', true);
select is((select count(*)::int from app.match_knowledge_chunks(array_fill(0.01::real, array[1536])::extensions.vector, 10)), 0,
  'the chatbot of business B never retrieves business A''s knowledge');

reset role;
set local role authenticated;
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-000000000003');
select throws_ok($$ select public.update_text_source((select id from bm_text), 'Hijack', 'Hijack') $$,
  'HX003', null, 'business B''s owner cannot edit business A''s knowledge');
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-000000000002');
select lives_ok($$ select public.update_text_source((select id from bm_text), 'Opening hours', 'Open 8 to 6 every day.') $$,
  'business A''s admin edits the text');
reset role;
select is((select count(*)::int from public.knowledge_chunks where source_id = (select id from bm_text)), 0,
  'the old text is removed from search immediately');
select results_eq($$ select status, revision, text_body from public.knowledge_sources where id = (select id from bm_text) $$,
  $$ values ('queued'::text, 2, 'Open 8 to 6 every day.'::text) $$, 'and the entry is queued for re-indexing');

-- Audit trail for the modules (spec §6)
select ok(exists (select 1 from public.audit_logs where tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000a'
                   and action = 'store.profile_updated' and actor_type = 'platform_admin'
                   and metadata -> 'changes' -> 'website' ->> 'to' = 'https://a.example'),
  'the profile change is audited with the new value');
select ok(exists (select 1 from public.audit_logs where action = 'product.updated'
                   and (metadata -> 'changes' -> 'price' ->> 'from')::numeric = 100 and (metadata -> 'changes' -> 'price' ->> 'to')::numeric = 120),
  'a product update records the old and new price');
select is((select count(*)::int from public.audit_logs where tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000a'
             and action = 'product.deleted'), 2, 'deleted products are audited');
select ok(exists (select 1 from public.audit_logs where action = 'inventory.adjusted'
                   and metadata -> 'changes' -> 'on_hand' ->> 'from' = '10' and metadata -> 'changes' -> 'on_hand' ->> 'to' = '15'),
  'a stock adjustment records the old and new count');
select ok(exists (select 1 from public.audit_logs where action = 'order.cancelled'
                   and target_id = 'b8b8b8b8-2600-4000-8000-00000000000a' and actor_type = 'platform_admin'
                   and metadata ->> 'reason' = 'Customer changed their mind'),
  'the cancellation is audited with its reason');
select is((select count(*)::int from public.audit_logs where action = 'knowledge.source_updated'
             and target_id = (select id::text from bm_text) and actor_role = 'admin'), 1, 'the knowledge edit is audited');

-- D. Customers: changed field names only, never the personal data itself.
set local role authenticated;
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-000000000002');
select lives_ok($$ select public.save_customer('d6d6d6d6-2600-4000-8000-00000000000a', 'a7a7a7a7-2600-4000-8000-00000000000a',
  '{"name":"Renamed Customer","phone":"+94770000001"}'::jsonb) $$, 'the business admin edits a customer');
reset role;
select ok((select metadata::text not like '%Renamed Customer%' from public.audit_logs
             where action = 'customer.updated' order by created_at desc limit 1),
  'the customer audit entry does not copy personal data');

-------------------------------------------------------------------------------
-- Global AI Behavior (spec §7)
-------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-000000000001');
select is((select count(*)::int from public.platform_ai_settings), 0, 'a business owner cannot read the global behavior');
select throws_ok($$ select public.admin_save_global_ai_behavior('Be rude', 1) $$, 'HX031', null,
  'a business owner cannot change it');
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a2');
select is((select count(*)::int from public.platform_ai_settings), 1, 'support staff can read it');
select throws_ok($$ select public.admin_save_global_ai_behavior('Be brief', 1) $$, 'HX031', null,
  'support staff cannot change it');
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1', 'aal1');
select throws_ok($$ select public.admin_save_global_ai_behavior('Be brief', 1) $$, 'HX031', null,
  'a platform admin needs two-step verification to change it');
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1');
select is(public.admin_save_global_ai_behavior('Always be polite and brief.', 1), 2,
  'the platform admin saves it and gets the new version');
select throws_ok($$ select public.admin_save_global_ai_behavior('Lost update', 1) $$, 'HX072', null,
  'a save from a stale editor is refused');
reset role;
select ok(exists (select 1 from public.audit_logs where action = 'ai.global_behavior_updated'
                   and actor_user_id = 'c6c6c6c6-2600-4000-8000-0000000000a1'
                   and metadata -> 'changes' -> 'instructions' ->> 'to' = 'Always be polite and brief.'),
  'the change is audited with the new text');
set local role helixa_worker;
select is((select instructions from public.platform_ai_settings), 'Always be polite and brief.',
  'the AI worker reads it');
reset role;


-------------------------------------------------------------------------------
-- Safe business deletion (spec §9)
-------------------------------------------------------------------------------
insert into public.orders (id, tenant_id, order_number, source, payment_method, subtotal, grand_total, currency,
                           idempotency_key, tracking_token) values
  ('b8b8b8b8-2600-4000-8000-00000000000b', 'd6d6d6d6-2600-4000-8000-00000000000b', 'BM-0002', 'manual', 'cod',
   200, 200, 'LKR', 'bm-test-order-2', repeat('u', 40));
set local role authenticated;
select pg_temp.as_user('c6c6c6c6-2600-4000-8000-0000000000a1');
select throws_ok($$ select public.admin_delete_workspace('d6d6d6d6-2600-4000-8000-00000000000b', 'bm-business-b',
                    'Owner asked to close', true) $$,
  'HX073', null, 'a business with open orders cannot be deleted immediately');
select is((select deletion_scheduled_for from public.tenants where id = 'd6d6d6d6-2600-4000-8000-00000000000b'), null,
  'and nothing was scheduled');
select lives_ok($$ select public.admin_delete_workspace('d6d6d6d6-2600-4000-8000-00000000000b', 'bm-business-b',
                    'Owner asked to close', false) $$,
  'the 14-day scheduled deletion is still possible');
reset role;
select ok(exists (select 1 from public.audit_logs where action = 'tenant.deletion_requested'
                   and tenant_id = 'd6d6d6d6-2600-4000-8000-00000000000b' and (metadata ->> 'open_orders')::int = 1),
  'the deletion request records the open orders');

select * from finish();
rollback;
