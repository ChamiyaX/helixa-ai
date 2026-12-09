-- Returns and refunds: only a sent order can have items returned, never more
-- than was sent; restocking is optional and recorded; refunds are for owners
-- and admins, never more than was received; other workspaces see nothing.
-- Tenant A: owner …01, agent …03. Tenant B: owner …02.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a3a3a3a3-3000-4000-8000-000000000001', 'a-owner@ret.test', now(), 'authenticated', 'authenticated'),
  ('a3a3a3a3-3000-4000-8000-000000000002', 'b-owner@ret.test', now(), 'authenticated', 'authenticated'),
  ('a3a3a3a3-3000-4000-8000-000000000003', 'a-agent@ret.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b3b3b3b3-3000-4000-8000-00000000000a', 'ret-tenant-a', 'Ret A'),
  ('b3b3b3b3-3000-4000-8000-00000000000b', 'ret-tenant-b', 'Ret B');
insert into public.tenant_settings (tenant_id) values
  ('b3b3b3b3-3000-4000-8000-00000000000a'), ('b3b3b3b3-3000-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b3b3b3b3-3000-4000-8000-00000000000a', 'a3a3a3a3-3000-4000-8000-000000000001', 'owner'),
  ('b3b3b3b3-3000-4000-8000-00000000000a', 'a3a3a3a3-3000-4000-8000-000000000003', 'agent'),
  ('b3b3b3b3-3000-4000-8000-00000000000b', 'a3a3a3a3-3000-4000-8000-000000000002', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
create function pg_temp.back(p_item text, p_qty integer) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('order_item_id', current_setting(p_item), 'quantity', p_qty));
$$;
grant execute on function pg_temp.back(text, integer) to authenticated;

set local role authenticated;
select pg_temp.as_user('a3a3a3a3-3000-4000-8000-000000000001');
select set_config('test.mug', public.save_product('b3b3b3b3-3000-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select set_config('test.sticker', public.save_product('b3b3b3b3-3000-4000-8000-00000000000a', null,
  '{"name": "Sticker", "price": 50, "status": "active", "track_inventory": false}')::text, true);
select public.adjust_stock('b3b3b3b3-3000-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.mug')::uuid), 'stock_in', 10, null);
select set_config('test.order', public.create_manual_order('b3b3b3b3-3000-4000-8000-00000000000a',
  '{"name": "Buyer", "phone": "+94771110001"}'::jsonb,
  jsonb_build_array(
    jsonb_build_object('product_id', current_setting('test.mug'), 'variant_id', null, 'quantity', 4),
    jsonb_build_object('product_id', current_setting('test.sticker'), 'variant_id', null, 'quantity', 2)),
  null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'ret-order-0001')::text, true);
select set_config('test.mug_item', (select id::text from public.order_items
  where order_id = current_setting('test.order')::uuid and product_name_snapshot = 'Mug'), true);
select set_config('test.sticker_item', (select id::text from public.order_items
  where order_id = current_setting('test.order')::uuid and product_name_snapshot = 'Sticker'), true);

---------------------------------------------------------------------------
-- Returns
---------------------------------------------------------------------------
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 1), true, 'Changed mind') $$,
  'HX052', null, 'an order that was not sent cannot have returns');
select public.set_order_status('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'confirmed');
select public.set_order_status('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'ready_to_ship');
select public.set_order_status('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'shipped');
select is((select on_hand from public.inventory where product_id = current_setting('test.mug')::uuid), 6, 'shipped: 6 left');

select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 1), true, ' ') $$,
  'HX055', null, 'a reason is required');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 5), true, 'Broken') $$,
  'HX060', null, 'not more than was sent');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, '[]'::jsonb, true, 'Broken') $$, '22023', null, 'something must be returned');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 0), true, 'Broken') $$, '22023', null, 'not zero');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 1) || pg_temp.back('test.mug_item', 1), true, 'Broken') $$,
  '22023', null, 'an item is listed once');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid,
    '[{"order_item_id": "00000000-0000-4000-8000-000000000000", "quantity": 1}]'::jsonb, true, 'Broken') $$,
  'HX059', null, 'the item must be on this order');

-- An agent can record a return. Restocked.
select pg_temp.as_user('a3a3a3a3-3000-4000-8000-000000000003');
select lives_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid,
    pg_temp.back('test.mug_item', 1) || pg_temp.back('test.sticker_item', 1), true, 'Wrong colour') $$,
  'an agent records a return');
select is((select on_hand from public.inventory where product_id = current_setting('test.mug')::uuid), 7,
  'the returned item is back on the count');
select is((select returned_quantity from public.order_items where id = current_setting('test.mug_item')::uuid), 1,
  'and counted on the order line');
select results_eq(
  $$ select kind, delta_on_hand, order_id, reason from public.inventory_movements
      where tenant_id = 'b3b3b3b3-3000-4000-8000-00000000000a' and kind = 'returned' $$,
  $$ select 'returned', 1, current_setting('test.order')::uuid,
            'Returned from ' || (select order_number from public.orders where id = current_setting('test.order')::uuid) $$,
  'with one stock movement linked to the order (untracked items have none)');
-- Not restocked.
select pg_temp.as_user('a3a3a3a3-3000-4000-8000-000000000001');
select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
  current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 2), false, 'Arrived broken');
select is((select on_hand from public.inventory where product_id = current_setting('test.mug')::uuid), 7,
  'a return that is not restocked leaves the count alone');
select is((select returned_quantity from public.order_items where id = current_setting('test.mug_item')::uuid), 3, 'three are back');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 2), true, 'Again') $$,
  'HX060', null, 'only one more can come back');
select is((select count(*) from public.order_returns where order_id = current_setting('test.order')::uuid), 2::bigint,
  'a refused return leaves no record');
select results_eq(
  $$ select order_status, grand_total, payment_status from public.orders where id = current_setting('test.order')::uuid $$,
  $$ values ('shipped', 3300.00::numeric, 'pending') $$, 'a return changes neither status, total nor payment');

---------------------------------------------------------------------------
-- Refunds
---------------------------------------------------------------------------
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 100, 'cash', 'Goodwill') $$, 'HX061', null, 'nothing received, nothing to refund');
select public.record_order_payment('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order')::uuid, 2000, 'cod');
select pg_temp.as_user('a3a3a3a3-3000-4000-8000-000000000003');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 100, 'cash', 'Goodwill') $$, 'HX003', null, 'an agent cannot record a refund');
select pg_temp.as_user('a3a3a3a3-3000-4000-8000-000000000001');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 100, 'cash', '') $$, 'HX055', null, 'a reason is required');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 100, 'card', 'Goodwill') $$, '22023', null, 'a known method');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 2000.01, 'cash', 'Goodwill') $$, 'HX061', null, 'not more than was received');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 0, 'cash', 'Goodwill') $$, 'HX061', null, 'not zero');
select is(public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
  current_setting('test.order')::uuid, 800, 'cash', 'One mug returned'), 'partially_refunded', 'part of it is refunded');
select results_eq(
  $$ select amount_paid, amount_refunded, payment_status from public.orders where id = current_setting('test.order')::uuid $$,
  $$ values (2000.00::numeric, 800.00::numeric, 'partially_refunded') $$, 'what was received stays; what went back is counted');
select is(public.record_order_payment('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order')::uuid, 1300, 'cod'),
  'partially_refunded', 'paying the rest does not make a refunded order look fully paid');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 2500.01, 'cash', 'Too much') $$, 'HX061', null, 'the earlier refund counts');
select is(public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
  current_setting('test.order')::uuid, 2500, 'bank_transfer', 'All returned'), 'refunded', 'the rest is refunded');
select is((select count(*) from public.order_refunds where order_id = current_setting('test.order')::uuid), 2::bigint,
  'two refunds are on record');
select is((select count(*) from public.audit_logs where tenant_id = 'b3b3b3b3-3000-4000-8000-00000000000a'
           and action in ('order.refund_recorded', 'order.return_recorded')), 4::bigint, 'each is in the audit log');

-- The report: collected is net of refunds.
select is((public.sales_report('b3b3b3b3-3000-4000-8000-00000000000a', current_date - 1, current_date + 1)
           ->> 'collected')::numeric, 0::numeric, 'collected is what was received less what was refunded');
select is((public.sales_report('b3b3b3b3-3000-4000-8000-00000000000a', current_date - 1, current_date + 1)
           ->> 'refunded')::numeric, 3300::numeric, 'and refunds are reported');

-- A paid order that is then cancelled can be refunded.
select set_config('test.order2', public.create_manual_order('b3b3b3b3-3000-4000-8000-00000000000a',
  '{"name": "Buyer", "phone": "+94771110001"}'::jsonb,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('test.sticker'), 'variant_id', null, 'quantity', 2)),
  null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'ret-order-0002')::text, true);
select public.record_order_payment('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order2')::uuid, 100, 'bank_transfer');
select public.set_order_status('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order2')::uuid, 'cancelled', 'Changed mind');
select is(public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
  current_setting('test.order2')::uuid, 100, 'bank_transfer', 'Order cancelled'), 'refunded', 'a cancelled paid order is refunded');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order2')::uuid,
    (select jsonb_build_array(jsonb_build_object('order_item_id', id, 'quantity', 1))
       from public.order_items where order_id = current_setting('test.order2')::uuid), true, 'Nothing was sent') $$,
  'HX052', null, 'but nothing can be returned from it');

---------------------------------------------------------------------------
-- Isolation and direct writes
---------------------------------------------------------------------------
select throws_ok($$ insert into public.order_refunds (tenant_id, order_id, amount, method, reason)
    values ('b3b3b3b3-3000-4000-8000-00000000000a', current_setting('test.order')::uuid, 1, 'cash', 'direct') $$,
  '42501', null, 'refunds cannot be written directly');
select throws_ok($$ update public.orders set amount_refunded = 0 where id = current_setting('test.order')::uuid $$,
  '42501', null, 'nor can the order be edited directly');
select pg_temp.as_user('a3a3a3a3-3000-4000-8000-000000000002');
select is((select count(*) from public.order_returns), 0::bigint, 'another workspace sees no returns');
select is((select count(*) from public.order_return_items), 0::bigint, 'no returned items');
select is((select count(*) from public.order_refunds), 0::bigint, 'and no refunds');
select throws_ok($$ select public.record_order_return('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.back('test.mug_item', 1), true, 'Other tenant') $$,
  'HX003', null, 'and cannot record a return there');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, 1, 'cash', 'Other tenant') $$, 'HX003', null, 'or a refund');
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000b',
    current_setting('test.order')::uuid, 1, 'cash', 'Own tenant, their order') $$, 'HX059', null,
  'an order of another workspace is not found through one''s own');
reset role;
set local role anon;
select throws_ok($$ select public.record_order_refund('b3b3b3b3-3000-4000-8000-00000000000a',
    '00000000-0000-4000-8000-000000000000', 1, 'cash', 'anon') $$, '42501', null, 'a visitor cannot call it');
reset role;

select * from finish();
rollback;
