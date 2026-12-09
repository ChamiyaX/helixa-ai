-- Order management: roles, tenant isolation, server-side totals, stock
-- reservation / release / deduction, idempotency, status transitions,
-- payments recorded separately, and snapshots that never change.
-- Tenant A: owner …01, agent …02, viewer …03. Tenant B: owner …04.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a4a4a4a4-1400-4000-8000-000000000001', 'a-owner@oms.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-1400-4000-8000-000000000002', 'a-agent@oms.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-1400-4000-8000-000000000003', 'a-viewer@oms.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-1400-4000-8000-000000000004', 'b-owner@oms.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b4b4b4b4-1400-4000-8000-00000000000a', 'oms-tenant-a', 'Oms A'),
  ('b4b4b4b4-1400-4000-8000-00000000000b', 'oms-tenant-b', 'Oms B');
insert into public.tenant_settings (tenant_id) values
  ('b4b4b4b4-1400-4000-8000-00000000000a'), ('b4b4b4b4-1400-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b4b4b4b4-1400-4000-8000-00000000000a', 'a4a4a4a4-1400-4000-8000-000000000001', 'owner'),
  ('b4b4b4b4-1400-4000-8000-00000000000a', 'a4a4a4a4-1400-4000-8000-000000000002', 'agent'),
  ('b4b4b4b4-1400-4000-8000-00000000000a', 'a4a4a4a4-1400-4000-8000-000000000003', 'viewer'),
  ('b4b4b4b4-1400-4000-8000-00000000000b', 'a4a4a4a4-1400-4000-8000-000000000004', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;

-- Shorthand for "an order of p_qty shirts (variant M) in tenant A".
create function pg_temp.order_a(p_key text, p_items jsonb, p_zone uuid default null, p_discount numeric default 0)
returns uuid language sql as $$
  select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000a',
    '{"name": "Nimal Perera", "phone": "+94771112233"}'::jsonb, p_items, p_zone,
    '{"line1": "12 Galle Road", "city": "Colombo"}'::jsonb, 'cod', null, p_discount, p_key);
$$;
grant execute on function pg_temp.order_a(text, jsonb, uuid, numeric) to authenticated;

---------------------------------------------------------------------------
-- Catalog: who may change it
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000002');
select throws_ok($$ select public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null, '{"name": "X", "price": 10}') $$,
  'HX003', null, 'an agent cannot create products');
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000004');
select throws_ok($$ select public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null, '{"name": "X", "price": 10}') $$,
  'HX003', null, 'another workspace''s owner cannot create products here');

select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000001');
select throws_ok($$ select public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null, '{"name": "X", "price": -1}') $$,
  '22023', null, 'a negative price is refused');
select set_config('test.cat', public.save_product_category('b4b4b4b4-1400-4000-8000-00000000000a', null, 'Clothing')::text, true);
select throws_ok($$ select public.save_product_category('b4b4b4b4-1400-4000-8000-00000000000a', null, ' clothing ') $$,
  'HX057', null, 'category names are unique per workspace');

-- Shirt: 1500, variants M and L (L costs 1650). Mug: 800, no variants. Card: not stock-tracked.
select set_config('test.shirt', public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null,
  jsonb_build_object('name', 'Shirt', 'price', 1500, 'cost_price', 900, 'sku', 'SH-1', 'status', 'active',
                     'category_id', current_setting('test.cat'), 'low_stock_threshold', 2))::text, true);
select set_config('test.mug', public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select set_config('test.card', public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null,
  '{"name": "Gift card", "price": 250, "status": "active", "track_inventory": false}')::text, true);
select set_config('test.draft', public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null,
  '{"name": "Hidden", "price": 99}')::text, true);
select throws_ok($$ select public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', null, '{"name": "Dup", "price": 1, "sku": "sh-1"}') $$,
  'HX057', null, 'SKUs are unique per workspace (case-insensitive)');

select is((select count(*)::int from public.inventory where product_id = current_setting('test.shirt')::uuid), 1,
  'a new product gets one stock row');
select set_config('test.m', public.save_product_variant('b4b4b4b4-1400-4000-8000-00000000000a',
  current_setting('test.shirt')::uuid, null, '{"name": "M", "options": {"Size": "M"}}')::text, true);
select set_config('test.l', public.save_product_variant('b4b4b4b4-1400-4000-8000-00000000000a',
  current_setting('test.shirt')::uuid, null, '{"name": "L", "price_override": 1650}')::text, true);
select is((select count(*)::int from public.inventory where product_id = current_setting('test.shirt')::uuid), 2,
  'with variants, stock is kept per variant (no product-level row left over)');
select is((select count(*)::int from public.inventory
            where product_id = current_setting('test.shirt')::uuid and variant_id is null), 0,
  'the product-level stock row moved to the first variant');

select set_config('test.inv_m', (select id::text from public.inventory where variant_id = current_setting('test.m')::uuid), true);
select set_config('test.inv_l', (select id::text from public.inventory where variant_id = current_setting('test.l')::uuid), true);
select set_config('test.inv_mug', (select id::text from public.inventory where product_id = current_setting('test.mug')::uuid), true);

---------------------------------------------------------------------------
-- Stock adjustments
---------------------------------------------------------------------------
select is(public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.inv_m')::uuid, 'stock_in', 5, 'First delivery'),
  5, 'stock in adds to the count');
select is(public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.inv_l')::uuid, 'correction', 1, null),
  1, 'a correction sets the count');
select is(public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.inv_mug')::uuid, 'stock_in', 3, null),
  3, 'mug stock in');
select throws_ok($$ select public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.inv_l')::uuid, 'damaged', 2, null) $$,
  'HX058', null, 'stock cannot go below zero');
select throws_ok($$ select public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.inv_l')::uuid, 'teleport', 2, null) $$,
  '22023', null, 'unknown adjustment kinds are refused');
select is((select count(*)::int from public.inventory_movements where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000a'), 3,
  'every adjustment is recorded');
select is((select actor_user_id from public.inventory_movements where inventory_id = current_setting('test.inv_m')::uuid),
  'a4a4a4a4-1400-4000-8000-000000000001'::uuid, 'the movement records who did it');
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000002');
select throws_ok($$ select public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.inv_m')::uuid, 'stock_in', 5, null) $$,
  'HX003', null, 'an agent cannot adjust stock');
select throws_ok($$ update public.inventory set on_hand = 999 $$, '42501', null, 'stock cannot be written directly');
select throws_ok($$ insert into public.orders (tenant_id) values ('b4b4b4b4-1400-4000-8000-00000000000a') $$, '42501', null,
  'orders cannot be written directly');

---------------------------------------------------------------------------
-- Delivery areas
---------------------------------------------------------------------------
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000001');
select set_config('test.colombo', public.save_delivery_zone('b4b4b4b4-1400-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 350, "free_over": 5000, "eta_text": "1-2 days", "is_default": true}')::text, true);
select set_config('test.pickup', public.save_delivery_zone('b4b4b4b4-1400-4000-8000-00000000000a', null,
  '{"name": "Pickup", "method": "pickup", "fee": 0}')::text, true);
select set_config('test.kandy', public.save_delivery_zone('b4b4b4b4-1400-4000-8000-00000000000a', null,
  '{"name": "Kandy", "fee": 500, "is_default": true}')::text, true);
select is((select count(*)::int from public.delivery_zones where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000a' and is_default), 1,
  'only one default delivery area');
select throws_ok($$ select public.save_delivery_zone('b4b4b4b4-1400-4000-8000-00000000000a', null, '{"name": "kandy", "fee": 1}') $$,
  'HX057', null, 'area names are unique');

---------------------------------------------------------------------------
-- Creating an order: totals, stock, customer
---------------------------------------------------------------------------
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000003');
select throws_ok($$ select pg_temp.order_a('viewer-key-1', '[]'::jsonb) $$, 'HX003', null, 'a viewer cannot create orders');
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000004');
select throws_ok($$ select pg_temp.order_a('other-key-01', '[]'::jsonb) $$, 'HX003', null,
  'another workspace cannot create orders here');

select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000002');
select throws_ok($$ select pg_temp.order_a('agent-key-00', '[]'::jsonb) $$, 'HX055', null, 'an order needs items');
select throws_ok(format($$ select pg_temp.order_a('agent-key-01', '[{"product_id": "%s", "quantity": 1}]') $$, current_setting('test.shirt')),
  'HX055', null, 'a product with variants needs a variant');
select throws_ok(format($$ select pg_temp.order_a('agent-key-02', '[{"product_id": "%s", "quantity": 1}]') $$, current_setting('test.draft')),
  'HX051', null, 'a draft product cannot be ordered');
select throws_ok(format($$ select pg_temp.order_a('agent-key-03', '[{"product_id": "%s", "variant_id": "%s", "quantity": 6}]') $$,
  current_setting('test.shirt'), current_setting('test.m')),
  'HX050', null, 'more than the available stock is refused');
select throws_ok(format($$ select pg_temp.order_a('agent-key-04', '[{"product_id": "%s", "quantity": 0}]') $$, current_setting('test.mug')),
  'HX055', null, 'a zero quantity is refused');
select is((select sum(reserved)::int from public.inventory where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000a'), 0,
  'a refused order reserves nothing');

-- 2 x Shirt M (1500) + 1 x Shirt L (1650) + 1 x Mug (800) + 2 x Gift card (250) = 5950;
-- a price sent by the caller is ignored. Colombo: free over 5000.
select set_config('test.o1', pg_temp.order_a('agent-key-10', format(
  '[{"product_id": "%1$s", "variant_id": "%2$s", "quantity": 2, "unit_price": 1},
    {"product_id": "%1$s", "variant_id": "%3$s", "quantity": 1},
    {"product_id": "%4$s", "quantity": 1},
    {"product_id": "%5$s", "quantity": 2}]',
  current_setting('test.shirt'), current_setting('test.m'), current_setting('test.l'),
  current_setting('test.mug'), current_setting('test.card'))::jsonb,
  current_setting('test.colombo')::uuid)::text, true);

select results_eq($$ select subtotal, delivery_fee, grand_total, order_status, payment_status, payment_method, source,
                            stock_state, order_number, currency
                       from public.orders where id = current_setting('test.o1')::uuid $$,
  $$ values (5950.00, 0.00, 5950.00, 'pending', 'pending', 'cod', 'manual', 'reserved', 'ORD-00001', 'LKR') $$,
  'totals come from the database prices; delivery is free over the threshold');
select is((select count(*)::int from public.order_items where order_id = current_setting('test.o1')::uuid), 4, 'four lines');
select results_eq($$ select unit_price, line_total, variant_snapshot, sku_snapshot from public.order_items
                      where order_id = current_setting('test.o1')::uuid and variant_id = current_setting('test.l')::uuid $$,
  $$ values (1650.00, 1650.00, 'L', 'SH-1') $$, 'the variant price override and snapshots are stored');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_m')::uuid $$,
  $$ values (5, 2) $$, 'stock is reserved, not yet deducted');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_l')::uuid $$,
  $$ values (1, 1) $$, 'the last L is reserved');
select is((select count(*)::int from public.inventory_movements
            where order_id = current_setting('test.o1')::uuid and kind = 'reserve'), 3,
  'one reservation per tracked line (the untracked gift card has none)');
select is((select created_by from public.orders where id = current_setting('test.o1')::uuid),
  'a4a4a4a4-1400-4000-8000-000000000002'::uuid, 'the order records who created it');
select is((select char_length(tracking_token) from public.orders where id = current_setting('test.o1')::uuid), 48,
  'the order has a long random tracking token');
select results_eq($$ select from_status, to_status, actor_type from public.order_status_history
                      where order_id = current_setting('test.o1')::uuid $$,
  $$ values (null::text, 'pending', 'user') $$, 'the first status is recorded');

-- Idempotency: the same key returns the same order and reserves nothing more.
select is(pg_temp.order_a('agent-key-10', format('[{"product_id": "%s", "quantity": 1}]', current_setting('test.mug'))::jsonb)::text,
  current_setting('test.o1'), 'the same idempotency key returns the same order');
select is((select count(*)::int from public.orders where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000a'), 1, 'still one order');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_mug')::uuid $$,
  $$ values (3, 1) $$, 'the repeated request reserved nothing more');

-- Nothing left of L.
select throws_ok(format($$ select pg_temp.order_a('agent-key-11', '[{"product_id": "%s", "variant_id": "%s", "quantity": 1}]') $$,
  current_setting('test.shirt'), current_setting('test.l')),
  'HX050', null, 'reserved stock cannot be sold twice');
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000001');
select throws_ok($$ select public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.inv_l')::uuid, 'lost', 1, null) $$,
  'HX058', null, 'reserved stock cannot be written off');

-- Second order: default area (Kandy, 500), discount, same phone => same customer.
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000002');
select set_config('test.o2', pg_temp.order_a('agent-key-20',
  format('[{"product_id": "%s", "quantity": 1}]', current_setting('test.mug'))::jsonb, null, 100)::text, true);
select results_eq($$ select subtotal, discount_total, delivery_fee, grand_total, order_number,
                            delivery_snapshot ->> 'name', delivery_address_snapshot ->> 'line1'
                       from public.orders where id = current_setting('test.o2')::uuid $$,
  $$ values (800.00, 100.00, 500.00, 1200.00, 'ORD-00002', 'Kandy', '12 Galle Road') $$,
  'the default area''s fee and the discount are applied');
select is((select count(*)::int from public.customers where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000a'), 1,
  'the same phone number is the same customer');
select is((select count(*)::int from public.customer_addresses where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000a'), 1,
  'the same address is stored once');
select throws_ok(format($$ select pg_temp.order_a('agent-key-21', '[{"product_id": "%s", "quantity": 1}]', null, 5000) $$, current_setting('test.mug')),
  'HX055', null, 'a discount larger than the subtotal is refused');
select throws_ok(format($$ select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000a', '{"name": "K", "phone": "+94771112244"}',
    '[{"product_id": "%s", "quantity": 1}]', null, '{}', 'cod', null, 0, 'agent-key-22') $$, current_setting('test.mug')),
  'HX055', null, 'home delivery needs an address');
select throws_ok(format($$ select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000a', '{"name": "K", "phone": "+94771112244"}',
    '[{"product_id": "%s", "quantity": 1}]', null, '{"line1": "x"}', 'online', null, 0, 'agent-key-23') $$, current_setting('test.mug')),
  'HX053', null, 'online payment is refused until a provider is connected');
select throws_ok(format($$ select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000a', '{"name": "K", "phone": "0771112244"}',
    '[{"product_id": "%s", "quantity": 1}]', null, '{"line1": "x"}', 'cod', null, 0, 'agent-key-24') $$, current_setting('test.mug')),
  'HX055', null, 'a phone number must be E.164');
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000001');
select throws_ok($$ select public.save_store_settings('b4b4b4b4-1400-4000-8000-00000000000a',
    '{"slug": "oms-tenant-a", "name": "Oms A", "online_payment_enabled": true}') $$,
  'HX053', null, 'online payment cannot be switched on without a provider');

---------------------------------------------------------------------------
-- Snapshots do not change when the catalog changes
---------------------------------------------------------------------------
select public.save_product('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.mug')::uuid,
  '{"name": "Big mug", "price": 950, "status": "active"}');
select public.save_delivery_zone('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.kandy')::uuid,
  '{"name": "Kandy town", "fee": 900, "is_default": true}');
select results_eq($$ select product_name_snapshot, unit_price from public.order_items where order_id = current_setting('test.o2')::uuid $$,
  $$ values ('Mug', 800.00) $$, 'an order keeps the name and price it was placed at');
select results_eq($$ select delivery_fee, delivery_snapshot ->> 'name' from public.orders where id = current_setting('test.o2')::uuid $$,
  $$ values (500.00, 'Kandy') $$, 'an order keeps the delivery fee it was placed at');

---------------------------------------------------------------------------
-- Status transitions and stock
---------------------------------------------------------------------------
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000003');
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'confirmed') $$,
  'HX003', null, 'a viewer cannot change an order');
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000004');
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'confirmed') $$,
  'HX003', null, 'another workspace cannot change an order');
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000b', current_setting('test.o1')::uuid, 'confirmed') $$,
  'HX059', null, 'an order cannot be reached through another workspace''s ID');

select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000002');
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'shipped') $$,
  'HX052', null, 'pending cannot jump to shipped');
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'nonsense') $$,
  'HX052', null, 'an unknown status is refused');
select is(public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'confirmed'), 'confirmed', 'pending -> confirmed');
select isnt((select confirmed_at from public.orders where id = current_setting('test.o1')::uuid), null, 'confirmed_at is set');
select is(public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'processing'), 'processing', 'confirmed -> processing');
select is(public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'ready_to_ship'), 'ready_to_ship', 'processing -> ready_to_ship');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_m')::uuid $$,
  $$ values (5, 2) $$, 'stock is still only reserved before shipping');
select is(public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'shipped'), 'shipped', 'ready_to_ship -> shipped');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_m')::uuid $$,
  $$ values (3, 0) $$, 'shipping deducts the stock and clears the reservation');
select results_eq($$ select stock_state, fulfillment_status, payment_status from public.orders where id = current_setting('test.o1')::uuid $$,
  $$ values ('fulfilled', 'fulfilled', 'pending') $$, 'shipped: fulfilled, payment still separate');
select is(public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'delivered'), 'delivered', 'shipped -> delivered');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_m')::uuid $$,
  $$ values (3, 0) $$, 'delivering does not deduct a second time');
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 'cancelled', 'changed mind') $$,
  'HX052', null, 'a delivered order cannot be cancelled');
select is((select count(*)::int from public.order_status_history where order_id = current_setting('test.o1')::uuid), 6,
  'every status change is in the history');

-- Cancelling releases the reservation, once.
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o2')::uuid, 'cancelled') $$,
  'HX055', null, 'cancelling needs a reason');
select is(public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o2')::uuid, 'cancelled', 'Customer asked'),
  'cancelled', 'pending -> cancelled');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_mug')::uuid $$,
  $$ values (2, 0) $$, 'cancelling releases the reservation (one mug was shipped with order 1)');
select is(public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o2')::uuid, 'cancelled', 'again'),
  'cancelled', 'cancelling twice is a no-op');
select results_eq($$ select on_hand, reserved from public.inventory where id = current_setting('test.inv_mug')::uuid $$,
  $$ values (2, 0) $$, 'and releases nothing more');
select results_eq($$ select stock_state, cancel_reason from public.orders where id = current_setting('test.o2')::uuid $$,
  $$ values ('released', 'Customer asked') $$, 'the cancellation reason is kept');
select throws_ok($$ select public.set_order_status('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o2')::uuid, 'confirmed') $$,
  'HX052', null, 'a cancelled order cannot be reopened');

---------------------------------------------------------------------------
-- Payments are recorded separately
---------------------------------------------------------------------------
select throws_ok($$ select public.record_order_payment('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o2')::uuid, 100, 'cod') $$,
  'HX052', null, 'no payment on a cancelled order');
select throws_ok($$ select public.record_order_payment('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 6000, 'cod') $$,
  'HX055', null, 'more than the balance is refused');
select throws_ok($$ select public.record_order_payment('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 100, 'online') $$,
  '22023', null, 'an online payment cannot be recorded by hand');
select is(public.record_order_payment('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 2000, 'cod'),
  'pending', 'a part payment leaves the order unpaid');
select is(public.record_order_payment('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 3950, 'cod', 'Collected by rider'),
  'paid', 'the balance marks it paid');
select results_eq($$ select amount_paid, payment_status, order_status from public.orders where id = current_setting('test.o1')::uuid $$,
  $$ values (5950.00, 'paid', 'delivered') $$, 'payment status is separate from order status');
select throws_ok($$ select public.record_order_payment('b4b4b4b4-1400-4000-8000-00000000000a', current_setting('test.o1')::uuid, 1, 'cod') $$,
  'HX055', null, 'a paid order takes no more payments');

---------------------------------------------------------------------------
-- Tenant isolation
---------------------------------------------------------------------------
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000004');
select is((select count(*)::int from public.products), 0, 'tenant B sees none of A''s products');
select is((select count(*)::int from public.orders), 0, 'tenant B sees none of A''s orders');
select is((select count(*)::int from public.order_items), 0, 'tenant B sees none of A''s order lines');
select is((select count(*)::int from public.customers), 0, 'tenant B sees none of A''s customers');
select is((select count(*)::int from public.inventory), 0, 'tenant B sees none of A''s stock');
select is((select count(*)::int from public.order_payments), 0, 'tenant B sees none of A''s payments');
select is((select count(*)::int from public.delivery_zones), 0, 'tenant B sees none of A''s delivery areas');
select is((select count(*)::int from public.stores), 0, 'tenant B sees no store of A');
select set_config('test.b_mug', public.save_product('b4b4b4b4-1400-4000-8000-00000000000b', null,
  '{"name": "B mug", "price": 10, "status": "active", "track_inventory": false}')::text, true);
select throws_ok(format($$ select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000b', '{"name": "K", "phone": "+94771112233"}',
    '[{"product_id": "%s", "quantity": 1}]', null, '{}', 'cod', null, 0, 'cross-key-01') $$, current_setting('test.mug')),
  'HX051', null, 'tenant B cannot order tenant A''s product');
select throws_ok(format($$ select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000b', '{"name": "K", "phone": "+94771112233"}',
    '[{"product_id": "%s", "quantity": 1}]', '%s', '{"line1": "x"}', 'cod', null, 0, 'cross-key-02') $$,
    current_setting('test.b_mug'), current_setting('test.colombo')),
  'HX054', null, 'tenant B cannot use tenant A''s delivery area');
select throws_ok($$ select public.adjust_stock('b4b4b4b4-1400-4000-8000-00000000000b', current_setting('test.inv_m')::uuid, 'stock_in', 5, null) $$,
  'HX059', null, 'tenant B cannot adjust tenant A''s stock through its own workspace');
-- Same phone number in another workspace is a different customer; numbering is per workspace.
select set_config('test.ob', public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000b', '{"name": "Nimal", "phone": "+94771112233"}',
    format('[{"product_id": "%s", "quantity": 3}]', current_setting('test.b_mug'))::jsonb, null, '{}', 'cod', null, 0, 'agent-key-10')::text, true);
select results_eq($$ select order_number, grand_total, stock_state from public.orders $$,
  $$ values ('ORD-00001', 30.00, 'none') $$, 'tenant B has its own numbering and sees only its own order');
select is((select count(*)::int from public.customers), 1, 'tenant B has its own customer record');
reset role;
select is((select count(*)::int from public.customers where phone_e164 = '+94771112233'), 2,
  'the same phone number is two customers in two workspaces');
select is((select count(*)::int from public.orders where idempotency_key = 'agent-key-10'), 2,
  'idempotency keys are per workspace');

-- Anonymous visitors read nothing directly.
set local role anon;
select throws_ok($$ select count(*) from public.products $$, '42501', null, 'anon cannot read products');
select throws_ok($$ select count(*) from public.orders $$, '42501', null, 'anon cannot read orders');
select throws_ok($$ select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000a', '{}', '[]', null, '{}', 'cod', null, 0, 'anon-key-001') $$,
  '42501', null, 'anon cannot create orders');
reset role;

-- A suspended workspace cannot take orders.
update public.tenants set status = 'suspended' where id = 'b4b4b4b4-1400-4000-8000-00000000000b';
set local role authenticated;
select pg_temp.as_user('a4a4a4a4-1400-4000-8000-000000000004');
select throws_ok(format($$ select public.create_manual_order('b4b4b4b4-1400-4000-8000-00000000000b', '{"name": "K", "phone": "+94771112233"}',
    '[{"product_id": "%s", "quantity": 1}]', null, '{}', 'cod', null, 0, 'susp-key-001') $$, current_setting('test.b_mug')),
  'HX011', null, 'a suspended workspace cannot create orders');
reset role;

-- Deleting a workspace removes its commerce data.
delete from public.tenants where id = 'b4b4b4b4-1400-4000-8000-00000000000b';
select is((select count(*)::int from public.orders where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000b'), 0,
  'deleting a workspace deletes its orders');
select is((select count(*)::int from public.products where tenant_id = 'b4b4b4b4-1400-4000-8000-00000000000b'), 0,
  'and its products');

select * from finish();
rollback;
