-- Sales invoices: issued once per order by staff who manage orders, numbered
-- in sequence per workspace, never for a cancelled order, seller details
-- copied at issue, and invisible to other workspaces.
-- Tenant A: owner …01, agent …02, viewer …03. Tenant B: owner …04.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a8a8a8a8-1800-4000-8000-000000000001', 'a-owner@inv.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-1800-4000-8000-000000000002', 'a-agent@inv.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-1800-4000-8000-000000000003', 'a-viewer@inv.test', now(), 'authenticated', 'authenticated'),
  ('a8a8a8a8-1800-4000-8000-000000000004', 'b-owner@inv.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b8b8b8b8-1800-4000-8000-00000000000a', 'inv-tenant-a', 'Inv A'),
  ('b8b8b8b8-1800-4000-8000-00000000000b', 'inv-tenant-b', 'Inv B');
insert into public.tenant_settings (tenant_id) values
  ('b8b8b8b8-1800-4000-8000-00000000000a'), ('b8b8b8b8-1800-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b8b8b8b8-1800-4000-8000-00000000000a', 'a8a8a8a8-1800-4000-8000-000000000001', 'owner'),
  ('b8b8b8b8-1800-4000-8000-00000000000a', 'a8a8a8a8-1800-4000-8000-000000000002', 'agent'),
  ('b8b8b8b8-1800-4000-8000-00000000000a', 'a8a8a8a8-1800-4000-8000-000000000003', 'viewer'),
  ('b8b8b8b8-1800-4000-8000-00000000000b', 'a8a8a8a8-1800-4000-8000-000000000004', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
create function pg_temp.order_a(p_key text) returns uuid language sql as $$
  select public.create_manual_order('b8b8b8b8-1800-4000-8000-00000000000a',
    '{"name": "Nimal Perera", "phone": "+94771112233"}'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', current_setting('test.mug'), 'quantity', 1)),
    null, '{"line1": "12 Galle Road", "city": "Colombo"}'::jsonb, 'cod', null, 0, p_key);
$$;
grant execute on function pg_temp.order_a(text) to authenticated;

set local role authenticated;
select pg_temp.as_user('a8a8a8a8-1800-4000-8000-000000000001');
select public.save_store_settings('b8b8b8b8-1800-4000-8000-00000000000a',
  '{"name": "Inv Traders", "contact_phone": "+94770000001", "contact_email": "shop@inv.test"}');
select set_config('test.mug', public.save_product('b8b8b8b8-1800-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select public.adjust_stock('b8b8b8b8-1800-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.mug')::uuid), 'stock_in', 20, null);
select public.save_delivery_zone('b8b8b8b8-1800-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 350, "is_default": true}');
select set_config('test.o1', pg_temp.order_a('inv-key-0001')::text, true);
select set_config('test.o2', pg_temp.order_a('inv-key-0002')::text, true);
select set_config('test.o3', pg_temp.order_a('inv-key-0003')::text, true);
select public.set_order_status('b8b8b8b8-1800-4000-8000-00000000000a', current_setting('test.o3')::uuid, 'cancelled', 'Changed mind');

-- Who may issue
select pg_temp.as_user('a8a8a8a8-1800-4000-8000-000000000003');
select throws_ok(format($$ select public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000a', '%s') $$,
  current_setting('test.o1')), 'HX003', null, 'a viewer cannot create an invoice');
select pg_temp.as_user('a8a8a8a8-1800-4000-8000-000000000004');
select throws_ok(format($$ select public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000a', '%s') $$,
  current_setting('test.o1')), 'HX003', null, 'another workspace cannot create an invoice');
select throws_ok(format($$ select public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000b', '%s') $$,
  current_setting('test.o1')), 'HX059', null, 'nor through their own workspace');

select pg_temp.as_user('a8a8a8a8-1800-4000-8000-000000000002');
select is(public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000a', current_setting('test.o1')::uuid),
  'INV-00001', 'an agent creates the first invoice');
select is(public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000a', current_setting('test.o1')::uuid),
  'INV-00001', 'asking again returns the same invoice');
select is(public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000a', current_setting('test.o2')::uuid),
  'INV-00002', 'the next order gets the next number');
select throws_ok(format($$ select public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000a', '%s') $$,
  current_setting('test.o3')), 'HX052', null, 'a cancelled order cannot be invoiced');
select throws_ok($$ select public.issue_order_invoice('b8b8b8b8-1800-4000-8000-00000000000a',
  '99999999-9999-4999-8999-999999999999') $$, 'HX059', null, 'an unknown order is not found');
select is((select count(*) from public.sales_invoices where tenant_id = 'b8b8b8b8-1800-4000-8000-00000000000a'),
  2::bigint, 'two invoices exist');
select is((select next_invoice_no from public.stores where tenant_id = 'b8b8b8b8-1800-4000-8000-00000000000a'),
  3, 'a refused request does not use up a number');
select results_eq(
  format($$ select seller_snapshot ->> 'name', seller_snapshot ->> 'phone', seller_snapshot ->> 'email', issued_by
            from public.sales_invoices where order_id = '%s' $$, current_setting('test.o1')),
  $$ values ('Inv Traders', '+94770000001', 'shop@inv.test', 'a8a8a8a8-1800-4000-8000-000000000002'::uuid) $$,
  'seller details and who issued it are recorded');

-- The seller changing their details later does not change an issued invoice.
select pg_temp.as_user('a8a8a8a8-1800-4000-8000-000000000001');
select public.save_store_settings('b8b8b8b8-1800-4000-8000-00000000000a', '{"name": "Renamed Shop"}');
select is((select seller_snapshot ->> 'name' from public.sales_invoices where order_id = current_setting('test.o1')::uuid),
  'Inv Traders', 'an issued invoice keeps the seller name it had');

-- An invoice stays when the order is cancelled afterwards (the PDF marks it).
select public.set_order_status('b8b8b8b8-1800-4000-8000-00000000000a', current_setting('test.o2')::uuid, 'cancelled', 'Out of area');
select is((select count(*) from public.sales_invoices where order_id = current_setting('test.o2')::uuid), 1::bigint,
  'cancelling the order afterwards keeps the invoice');

-- No direct writes; reading is for members only.
select throws_ok($$ insert into public.sales_invoices (tenant_id, order_id, invoice_number)
  values ('b8b8b8b8-1800-4000-8000-00000000000a', gen_random_uuid(), 'INV-99999') $$, '42501', null,
  'invoices cannot be inserted directly');
select throws_ok($$ update public.sales_invoices set invoice_number = 'INV-00009' $$, '42501', null,
  'or changed');
select throws_ok($$ delete from public.sales_invoices $$, '42501', null, 'or deleted');
select pg_temp.as_user('a8a8a8a8-1800-4000-8000-000000000003');
select is((select count(*) from public.sales_invoices), 2::bigint, 'a viewer of the workspace can read its invoices');
select pg_temp.as_user('a8a8a8a8-1800-4000-8000-000000000004');
select is((select count(*) from public.sales_invoices), 0::bigint, 'another workspace sees none');
reset role;
set local role anon;
select throws_ok($$ select count(*) from public.sales_invoices $$, '42501', null, 'anon cannot read invoices');
reset role;

select is((select count(*) from public.audit_logs where tenant_id = 'b8b8b8b8-1800-4000-8000-00000000000a'
           and action = 'order.invoice_issued'), 2::bigint, 'each invoice is audited once');
-- Deleting the workspace removes its invoices.
delete from public.tenants where id = 'b8b8b8b8-1800-4000-8000-00000000000a';
select is((select count(*) from public.sales_invoices), 0::bigint, 'invoices go with the workspace');

select * from finish();
rollback;
