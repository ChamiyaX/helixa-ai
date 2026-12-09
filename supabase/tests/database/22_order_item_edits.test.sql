-- Changing an order's items before it is sent: reservations follow exactly,
-- kept lines keep their price, new lines take the catalog price, the total
-- and delivery fee are recomputed, and the order cannot be changed once it
-- has an invoice or is on its way.
-- Tenant A: owner …01, viewer …03. Tenant B: owner …02.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a4a4a4a4-4000-4000-8000-000000000001', 'a-owner@edt.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-4000-4000-8000-000000000002', 'b-owner@edt.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-4000-4000-8000-000000000003', 'a-viewer@edt.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b4b4b4b4-4000-4000-8000-00000000000a', 'edt-tenant-a', 'Edt A'),
  ('b4b4b4b4-4000-4000-8000-00000000000b', 'edt-tenant-b', 'Edt B');
insert into public.tenant_settings (tenant_id) values
  ('b4b4b4b4-4000-4000-8000-00000000000a'), ('b4b4b4b4-4000-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b4b4b4b4-4000-4000-8000-00000000000a', 'a4a4a4a4-4000-4000-8000-000000000001', 'owner'),
  ('b4b4b4b4-4000-4000-8000-00000000000a', 'a4a4a4a4-4000-4000-8000-000000000003', 'viewer'),
  ('b4b4b4b4-4000-4000-8000-00000000000b', 'a4a4a4a4-4000-4000-8000-000000000002', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
create function pg_temp.chg(p_item text, p_qty integer) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('item_id', current_setting(p_item), 'quantity', p_qty));
$$;
create function pg_temp.addp(p_product text, p_qty integer) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', current_setting(p_product), 'variant_id', null, 'quantity', p_qty));
$$;
grant execute on function pg_temp.chg(text, integer), pg_temp.addp(text, integer) to authenticated;
create function pg_temp.stock(p_product text) returns text language sql as $$
  select on_hand || '/' || reserved from public.inventory where product_id = current_setting(p_product)::uuid;
$$;
grant execute on function pg_temp.stock(text) to authenticated;

set local role authenticated;
select pg_temp.as_user('a4a4a4a4-4000-4000-8000-000000000001');
select set_config('test.mug', public.save_product('b4b4b4b4-4000-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select set_config('test.cap', public.save_product('b4b4b4b4-4000-4000-8000-00000000000a', null,
  '{"name": "Cap", "price": 1200, "status": "active"}')::text, true);
select set_config('test.sticker', public.save_product('b4b4b4b4-4000-4000-8000-00000000000a', null,
  '{"name": "Sticker", "price": 50, "status": "active", "track_inventory": false}')::text, true);
select set_config('test.draft', public.save_product('b4b4b4b4-4000-4000-8000-00000000000a', null,
  '{"name": "Draft", "price": 10, "status": "draft"}')::text, true);
select public.adjust_stock('b4b4b4b4-4000-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.mug')::uuid), 'stock_in', 10, null);
select public.adjust_stock('b4b4b4b4-4000-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.cap')::uuid), 'stock_in', 3, null);
select public.save_delivery_zone('b4b4b4b4-4000-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 300, "free_over": 5000, "is_default": true}');
select set_config('test.order', public.create_manual_order('b4b4b4b4-4000-4000-8000-00000000000a',
  '{"name": "Buyer", "phone": "+94771110001"}'::jsonb,
  pg_temp.addp('test.mug', 2), null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 100, 'edt-order-0001')::text, true);
select set_config('test.mug_item', (select id::text from public.order_items
  where order_id = current_setting('test.order')::uuid), true);
select is((select grand_total from public.orders where id = current_setting('test.order')::uuid), 1800.00::numeric,
  'start: 2 mugs, less 100, plus 300 delivery');

---------------------------------------------------------------------------
-- Quantities
---------------------------------------------------------------------------
-- The catalog price changes after the order; the line keeps its own.
select public.save_product('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.mug')::uuid,
  '{"name": "Mug", "price": 950, "status": "active"}');
select is(public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.mug_item', 5), null), 4200.00::numeric, 'more of a line: at the price it was ordered at');
select is(pg_temp.stock('test.mug'), '10/5', 'and the extra is reserved');
select is(public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.mug_item', 5), null), 4200.00::numeric, 'the same change again changes nothing');
select is(pg_temp.stock('test.mug'), '10/5', 'and reserves nothing more');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.chg('test.mug_item', 11), null) $$, 'HX050', null, 'not more than is in stock');
select is(pg_temp.stock('test.mug'), '10/5', 'a refused change leaves the stock alone');
select is(public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.mug_item', 7), null), 5500.00::numeric, 'over the free-delivery amount the fee drops off');
select is(public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.mug_item', 1), null), 1000.00::numeric, 'fewer: the fee is back');
select is(pg_temp.stock('test.mug'), '10/1', 'and the rest is released');

---------------------------------------------------------------------------
-- Adding and removing
---------------------------------------------------------------------------
select is(public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  null, pg_temp.addp('test.cap', 2) || pg_temp.addp('test.sticker', 4)), 3600.00::numeric,
  'added items take the catalog price');
select is(pg_temp.stock('test.cap'), '3/2', 'and are reserved');
select is((select count(*) from public.order_items where order_id = current_setting('test.order')::uuid), 3::bigint, 'three lines');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, null, pg_temp.addp('test.cap', 1)) $$, 'HX063', null,
  'an item already on the order is not added twice');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, null, pg_temp.addp('test.draft', 1)) $$, 'HX051', null, 'a draft cannot be added');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, null,
    jsonb_build_array(jsonb_build_object('product_id', current_setting('test.mug'), 'variant_id', null,
                                         'quantity', 1, 'unit_price', 1))) $$, 'HX063', null,
  'a price from the caller is never read');
select set_config('test.cap_item', (select id::text from public.order_items
  where order_id = current_setting('test.order')::uuid and product_name_snapshot = 'Cap'), true);
select set_config('test.sticker_item', (select id::text from public.order_items
  where order_id = current_setting('test.order')::uuid and product_name_snapshot = 'Sticker'), true);
select is(public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.cap_item', 0), null), 1200.00::numeric, 'quantity 0 takes a line off');
select is(pg_temp.stock('test.cap'), '3/0', 'and releases its stock');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid,
    pg_temp.chg('test.mug_item', 0) || pg_temp.chg('test.sticker_item', 0), null) $$, 'HX066', null,
  'the last item cannot be taken off');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.chg('test.mug_item', 0) || pg_temp.chg('test.sticker_item', 1), null) $$,
  'HX065', null, 'nor so much that the discount exceeds the items');
select is(pg_temp.stock('test.mug'), '10/1', 'refused changes are undone as a whole');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, null, null) $$, '22023', null, 'something must change');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, '[{"item_id": "x", "quantity": 1}]', null) $$, '22023', null, 'malformed input');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid,
    '[{"item_id": "00000000-0000-4000-8000-000000000000", "quantity": 1}]', null) $$, 'HX059', null,
  'a line of another order is not found');
-- Only untracked items left: nothing is held.
select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.mug_item', 0) || pg_temp.chg('test.sticker_item', 10), null);
select is((select stock_state from public.orders where id = current_setting('test.order')::uuid), 'none',
  'with no tracked item left the order holds no stock');
select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  null, pg_temp.addp('test.mug', 2));
select results_eq(
  $$ select stock_state, subtotal, delivery_fee, grand_total, items_edited_at is not null
       from public.orders where id = current_setting('test.order')::uuid $$,
  $$ values ('reserved', 2400.00::numeric, 300.00::numeric, 2600.00::numeric, true) $$,
  'a tracked item added again is held, at today''s price (2 x 950 + 10 x 50 - 100 + 300)');

---------------------------------------------------------------------------
-- Money already received
---------------------------------------------------------------------------
select public.record_order_payment('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid, 2600, 'bank_transfer');
select set_config('test.mug_item', (select id::text from public.order_items
  where order_id = current_setting('test.order')::uuid and product_name_snapshot = 'Mug'), true);
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.chg('test.mug_item', 1), null) $$, 'HX062', null,
  'the total cannot drop below what was received');
select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.mug_item', 3), null);
select results_eq(
  $$ select grand_total, amount_paid, payment_status from public.orders where id = current_setting('test.order')::uuid $$,
  $$ values (3550.00::numeric, 2600.00::numeric, 'pending') $$, 'a paid order that grows has a balance again');
select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid,
  pg_temp.chg('test.mug_item', 2), null);
select is((select payment_status from public.orders where id = current_setting('test.order')::uuid), 'paid',
  'and is paid again when it shrinks back');

---------------------------------------------------------------------------
-- Shipping uses the edited quantities; after that nothing changes
---------------------------------------------------------------------------
select public.set_order_status('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'confirmed');
select lives_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.chg('test.sticker_item', 10), null) $$, 'a confirmed order can still be changed');
select public.set_order_status('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'ready_to_ship');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, pg_temp.chg('test.mug_item', 1), null) $$, 'HX052', null,
  'an order that is ready to ship cannot');
select public.set_order_status('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'shipped');
select is(pg_temp.stock('test.mug'), '8/0', 'shipping takes exactly the edited quantity off the count');
select is((select count(*) from public.inventory where tenant_id = 'b4b4b4b4-4000-4000-8000-00000000000a' and reserved <> 0),
  0::bigint, 'and nothing is left reserved anywhere');

-- An invoice freezes the items.
select set_config('test.order2', public.create_manual_order('b4b4b4b4-4000-4000-8000-00000000000a',
  '{"name": "Buyer", "phone": "+94771110001"}'::jsonb,
  pg_temp.addp('test.mug', 1), null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'edt-order-0002')::text, true);
select public.issue_order_invoice('b4b4b4b4-4000-4000-8000-00000000000a', current_setting('test.order2')::uuid);
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order2')::uuid, null, pg_temp.addp('test.cap', 1)) $$, 'HX064', null,
  'an order with an invoice cannot be changed');
select is((select count(*) from public.audit_logs where tenant_id = 'b4b4b4b4-4000-4000-8000-00000000000a'
           and action = 'order.items_changed') > 0, true, 'changes are in the audit log');

---------------------------------------------------------------------------
-- Roles and isolation
---------------------------------------------------------------------------
select set_config('test.order3', public.create_manual_order('b4b4b4b4-4000-4000-8000-00000000000a',
  '{"name": "Buyer", "phone": "+94771110001"}'::jsonb,
  pg_temp.addp('test.mug', 1), null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'edt-order-0003')::text, true);
select pg_temp.as_user('a4a4a4a4-4000-4000-8000-000000000003');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order3')::uuid, null, pg_temp.addp('test.cap', 1)) $$, 'HX003', null, 'a viewer cannot change an order');
select pg_temp.as_user('a4a4a4a4-4000-4000-8000-000000000002');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000a',
    current_setting('test.order3')::uuid, null, pg_temp.addp('test.cap', 1)) $$, 'HX003', null, 'nor another workspace');
select throws_ok($$ select public.update_order_items('b4b4b4b4-4000-4000-8000-00000000000b',
    current_setting('test.order3')::uuid, null, pg_temp.addp('test.cap', 1)) $$, 'HX059', null,
  'nor through its own workspace');
reset role;
select is(pg_temp.stock('test.cap'), '3/0', 'none of that touched the stock');

select * from finish();
rollback;
