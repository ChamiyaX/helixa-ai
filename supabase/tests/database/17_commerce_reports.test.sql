-- Customers list and sales report: figures come from the workspace's own
-- orders, cancelled orders are left out of the money, members of another
-- workspace get nothing, and only staff who manage orders can edit a customer.
-- Tenant A: owner …01, viewer …02. Tenant B: owner …03.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a7a7a7a7-1700-4000-8000-000000000001', 'a-owner@rep.test', now(), 'authenticated', 'authenticated'),
  ('a7a7a7a7-1700-4000-8000-000000000002', 'a-viewer@rep.test', now(), 'authenticated', 'authenticated'),
  ('a7a7a7a7-1700-4000-8000-000000000003', 'b-owner@rep.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b7b7b7b7-1700-4000-8000-00000000000a', 'rep-tenant-a', 'Rep A'),
  ('b7b7b7b7-1700-4000-8000-00000000000b', 'rep-tenant-b', 'Rep B');
insert into public.tenant_settings (tenant_id) values
  ('b7b7b7b7-1700-4000-8000-00000000000a'), ('b7b7b7b7-1700-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b7b7b7b7-1700-4000-8000-00000000000a', 'a7a7a7a7-1700-4000-8000-000000000001', 'owner'),
  ('b7b7b7b7-1700-4000-8000-00000000000a', 'a7a7a7a7-1700-4000-8000-000000000002', 'viewer'),
  ('b7b7b7b7-1700-4000-8000-00000000000b', 'a7a7a7a7-1700-4000-8000-000000000003', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
create function pg_temp.today() returns date language sql as $$
  select (now() at time zone 'Asia/Colombo')::date;
$$;
grant execute on function pg_temp.today() to authenticated;
create function pg_temp.report() returns jsonb language sql as $$
  select public.sales_report('b7b7b7b7-1700-4000-8000-00000000000a', pg_temp.today(), pg_temp.today());
$$;
grant execute on function pg_temp.report() to authenticated;
create function pg_temp.order_a(p_name text, p_phone text, p_product text, p_qty integer, p_discount numeric, p_key text)
returns uuid language sql as $$
  select public.create_manual_order('b7b7b7b7-1700-4000-8000-00000000000a',
    jsonb_build_object('name', p_name, 'phone', p_phone),
    jsonb_build_array(jsonb_build_object('product_id', current_setting(p_product), 'quantity', p_qty)),
    null, '{"line1": "12 Galle Road", "city": "Colombo"}'::jsonb, 'cod', null, p_discount, p_key);
$$;
grant execute on function pg_temp.order_a(text, text, text, integer, numeric, text) to authenticated;

set local role authenticated;
select pg_temp.as_user('a7a7a7a7-1700-4000-8000-000000000001');
select set_config('test.mug', public.save_product('b7b7b7b7-1700-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select set_config('test.shirt', public.save_product('b7b7b7b7-1700-4000-8000-00000000000a', null,
  '{"name": "Shirt", "price": 1500, "status": "active"}')::text, true);
select public.adjust_stock('b7b7b7b7-1700-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.mug')::uuid), 'stock_in', 20, null);
select public.adjust_stock('b7b7b7b7-1700-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.shirt')::uuid), 'stock_in', 20, null);
select public.save_delivery_zone('b7b7b7b7-1700-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 350, "is_default": true}');

-- Nothing yet.
select is((pg_temp.report() ->> 'orders')::int, 0, 'an empty report has no orders');
select is((pg_temp.report() ->> 'sales')::numeric, 0::numeric, 'and no sales');
select is(jsonb_array_length(pg_temp.report() -> 'by_day'), 1, 'one row per day in the range');

select set_config('test.o1', pg_temp.order_a('Nimal Perera', '+94771112233', 'test.mug', 2, 0, 'rep-key-0001')::text, true);
select set_config('test.o2', pg_temp.order_a('Nimal Perera', '+94771112233', 'test.shirt', 1, 0, 'rep-key-0002')::text, true);
select set_config('test.o3', pg_temp.order_a('Kamal Silva', '+94771112244', 'test.mug', 1, 0, 'rep-key-0003')::text, true);
select set_config('test.o4', pg_temp.order_a('Kamal Silva', '+94771112244', 'test.mug', 1, 100, 'rep-key-0004')::text, true);
select public.record_order_payment('b7b7b7b7-1700-4000-8000-00000000000a', current_setting('test.o2')::uuid, 1850, 'cod');
select public.set_order_status('b7b7b7b7-1700-4000-8000-00000000000a', current_setting('test.o3')::uuid, 'cancelled', 'Changed mind');

---------------------------------------------------------------------------
-- Sales report
---------------------------------------------------------------------------
select is((pg_temp.report() ->> 'orders')::int, 3, 'three orders count');
select is((pg_temp.report() ->> 'cancelled')::int, 1, 'one was cancelled');
select is((pg_temp.report() ->> 'sales')::numeric, 4850::numeric, 'sales are the totals of orders not cancelled');
select is((pg_temp.report() ->> 'collected')::numeric, 1850::numeric, 'collected is what was recorded as paid');
select is((pg_temp.report() ->> 'outstanding')::numeric, 3000::numeric, 'the rest is still to collect');
select is((pg_temp.report() ->> 'delivery_fees')::numeric, 1050::numeric, 'delivery fees of counted orders');
select is((pg_temp.report() ->> 'discounts')::numeric, 100::numeric, 'discounts of counted orders');
select is((pg_temp.report() ->> 'average')::numeric, 1616.67::numeric, 'average order');
select is(pg_temp.report() ->> 'currency', 'LKR', 'in the store currency');
select is(pg_temp.report() ->> 'timezone', 'Asia/Colombo', 'in the workspace time zone');
select is(pg_temp.report() #>> '{by_day,0,orders}', '3', 'the day has three orders');
select is((pg_temp.report() #>> '{by_day,0,sales}')::numeric, 4850::numeric, 'and the day''s sales');
select is(pg_temp.report() #>> '{by_source,0,source}', 'manual', 'all came from the team');
select is((select (s ->> 'orders')::int from jsonb_array_elements(pg_temp.report() -> 'by_status') s
           where s ->> 'status' = 'cancelled'), 1, 'statuses include the cancelled order');
select is(pg_temp.report() #>> '{top_products,0,name}', 'Mug', 'the mug sold the most');
select is(pg_temp.report() #>> '{top_products,0,quantity}', '3', 'three mugs (the cancelled one is not counted)');
select is((pg_temp.report() #>> '{top_products,0,sales}')::numeric, 2400::numeric, 'mug sales');
select is(pg_temp.report() #>> '{top_products,1,name}', 'Shirt', 'then the shirt');

select throws_ok($$ select public.sales_report('b7b7b7b7-1700-4000-8000-00000000000a', pg_temp.today(), pg_temp.today() - 1) $$,
  '22023', null, 'the end cannot be before the start');
select throws_ok($$ select public.sales_report('b7b7b7b7-1700-4000-8000-00000000000a', pg_temp.today() - 400, pg_temp.today()) $$,
  '22023', null, 'a range over a year is refused');
select is(jsonb_array_length(public.sales_report('b7b7b7b7-1700-4000-8000-00000000000a',
    pg_temp.today() - 6, pg_temp.today()) -> 'by_day'), 7, 'seven days give seven rows');

---------------------------------------------------------------------------
-- Customers
---------------------------------------------------------------------------
select results_eq(
  $$ select name, phone_e164, orders, spent, from_whatsapp
     from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', '', 50) order by name $$,
  $$ values ('Kamal Silva', '+94771112244', 1::bigint, 1050.00::numeric, false),
            ('Nimal Perera', '+94771112233', 2::bigint, 3800.00::numeric, false) $$,
  'customers with their orders and totals, without cancelled orders');
select is((select count(*) from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', 'kam', 50)), 1::bigint,
  'search by part of the name');
select is((select name from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', '2244', 50)), 'Kamal Silva',
  'search by part of the phone number');
select is((select count(*) from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', '%', 50)), 0::bigint,
  'a wildcard is searched for literally');
select is((select count(*) from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', '', 1)), 1::bigint,
  'the limit is applied');

select set_config('test.kamal', (select id::text from public.customers
  where tenant_id = 'b7b7b7b7-1700-4000-8000-00000000000a' and phone_e164 = '+94771112244'), true);
select lives_ok(format($$ select public.save_customer('b7b7b7b7-1700-4000-8000-00000000000a', '%s',
    '{"name": "Kamal de Silva", "email": "kamal@rep.test", "notes": "Prefers evening delivery"}') $$,
  current_setting('test.kamal')), 'the owner corrects a customer');
select results_eq(
  format($$ select name, email, notes, phone_e164 from public.customers where id = '%s' $$, current_setting('test.kamal')),
  $$ values ('Kamal de Silva', 'kamal@rep.test', 'Prefers evening delivery', '+94771112244') $$,
  'name, email and notes are saved; the phone number is untouched');
select is((select customer_snapshot ->> 'name' from public.orders where id = current_setting('test.o4')::uuid),
  'Kamal Silva', 'an order already placed keeps the name it had');
select throws_ok(format($$ select public.save_customer('b7b7b7b7-1700-4000-8000-00000000000a', '%s', '{"name": ""}') $$,
  current_setting('test.kamal')), '22023', null, 'an empty name is refused');
select throws_ok($$ select public.save_customer('b7b7b7b7-1700-4000-8000-00000000000a',
    '99999999-9999-4999-8999-999999999999', '{"name": "Nobody"}') $$, 'HX059', null, 'an unknown customer is not found');

-- A viewer reads, but does not edit.
select pg_temp.as_user('a7a7a7a7-1700-4000-8000-000000000002');
select is((pg_temp.report() ->> 'orders')::int, 3, 'a viewer can read the report');
select is((select count(*) from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', '', 50)), 2::bigint,
  'a viewer can read the customers');
select throws_ok(format($$ select public.save_customer('b7b7b7b7-1700-4000-8000-00000000000a', '%s', '{"name": "X"}') $$,
  current_setting('test.kamal')), 'HX003', null, 'a viewer cannot edit a customer');

-- Another workspace gets nothing.
select pg_temp.as_user('a7a7a7a7-1700-4000-8000-000000000003');
select throws_ok($$ select pg_temp.report() $$, 'HX003', null, 'another workspace cannot read the report');
select throws_ok($$ select * from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', '', 50) $$,
  'HX003', null, 'another workspace cannot list the customers');
select throws_ok(format($$ select public.save_customer('b7b7b7b7-1700-4000-8000-00000000000a', '%s', '{"name": "X"}') $$,
  current_setting('test.kamal')), 'HX003', null, 'another workspace cannot edit the customer');
select throws_ok(format($$ select public.save_customer('b7b7b7b7-1700-4000-8000-00000000000b', '%s', '{"name": "X"}') $$,
  current_setting('test.kamal')), 'HX059', null, 'nor reach it through their own workspace');
select is((public.sales_report('b7b7b7b7-1700-4000-8000-00000000000b', pg_temp.today(), pg_temp.today()) ->> 'orders')::int,
  0, 'their own report does not include other workspaces'' orders');
select is((select count(*) from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000b', '', 50)), 0::bigint,
  'their own customer list is empty');
reset role;

set local role anon;
select throws_ok($$ select public.sales_report('b7b7b7b7-1700-4000-8000-00000000000a', current_date, current_date) $$,
  '42501', null, 'anon cannot run the report');
select throws_ok($$ select * from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', '', 50) $$,
  '42501', null, 'anon cannot list customers');
reset role;

-- An order from an earlier day, and one in another currency.
update public.orders set created_at = now() - interval '3 days' where id = current_setting('test.o1')::uuid;
update public.orders set currency = 'USD' where id = current_setting('test.o4')::uuid;
set local role authenticated;
select pg_temp.as_user('a7a7a7a7-1700-4000-8000-000000000001');
select is((pg_temp.report() ->> 'orders')::int, 1, 'today now has one order in the store currency');
select is((pg_temp.report() ->> 'sales')::numeric, 1850::numeric, 'and its total');
select is((pg_temp.report() ->> 'other_currency_orders')::int, 1, 'the other-currency order is reported, not added');
select is((public.sales_report('b7b7b7b7-1700-4000-8000-00000000000a', pg_temp.today() - 6, pg_temp.today())
           ->> 'sales')::numeric, 3800::numeric, 'a week includes the earlier order');
select is((select spent from public.customer_list('b7b7b7b7-1700-4000-8000-00000000000a', 'kamal', 5)), 0::numeric,
  'a customer''s total leaves out another currency');
reset role;

select is((select count(*) from public.audit_logs where tenant_id = 'b7b7b7b7-1700-4000-8000-00000000000a'
           and action = 'customer.updated'), 1::bigint, 'the customer edit is audited');

select * from finish();
rollback;
