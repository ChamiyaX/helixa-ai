-- The public store: nothing is visible until the owner publishes, a shopper
-- sees only what is for sale, totals come from the catalog, guest checkout is
-- limited per phone and per store, a guest cannot rewrite a saved customer,
-- and an order can be tracked only with its token.
-- Tenant A: owner …01. Tenant B: owner …02.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a2a2a2a2-2000-4000-8000-000000000001', 'a-owner@pst.test', now(), 'authenticated', 'authenticated'),
  ('a2a2a2a2-2000-4000-8000-000000000002', 'b-owner@pst.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b2b2b2b2-2000-4000-8000-00000000000a', 'pst-tenant-a', 'Pst A'),
  ('b2b2b2b2-2000-4000-8000-00000000000b', 'pst-tenant-b', 'Pst B');
insert into public.tenant_settings (tenant_id) values
  ('b2b2b2b2-2000-4000-8000-00000000000a'), ('b2b2b2b2-2000-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b2b2b2b2-2000-4000-8000-00000000000a', 'a2a2a2a2-2000-4000-8000-000000000001', 'owner'),
  ('b2b2b2b2-2000-4000-8000-00000000000b', 'a2a2a2a2-2000-4000-8000-000000000002', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
create function pg_temp.items(p_product text, p_qty integer, p_variant text default null) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('product_id', current_setting(p_product),
    'variant_id', case when p_variant is null then null else current_setting(p_variant) end, 'quantity', p_qty));
$$;
grant execute on function pg_temp.items(text, integer, text) to anon, authenticated;
-- A guest checkout of one product with a home delivery address.
create function pg_temp.buy(p_phone text, p_product text, p_qty integer, p_key text, p_name text default 'Guest Buyer')
returns jsonb language sql as $$
  select public.store_checkout('pst-shop', jsonb_build_object('name', p_name, 'phone', p_phone, 'email', 'guest@pst.test'),
    pg_temp.items(p_product, p_qty), null, '{"line1": "12 Galle Road", "city": "Colombo"}'::jsonb, null, p_key);
$$;
grant execute on function pg_temp.buy(text, text, integer, text, text) to anon, authenticated;

set local role authenticated;
select pg_temp.as_user('a2a2a2a2-2000-4000-8000-000000000001');
select set_config('test.mug', public.save_product('b2b2b2b2-2000-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "cost_price": 300, "sku": "MUG-SECRET", "status": "active"}')::text, true);
select set_config('test.big', public.save_product('b2b2b2b2-2000-4000-8000-00000000000a', null,
  '{"name": "Big stock", "price": 100, "status": "active"}')::text, true);
select set_config('test.sticker', public.save_product('b2b2b2b2-2000-4000-8000-00000000000a', null,
  '{"name": "Sticker", "price": 50, "status": "active", "track_inventory": false}')::text, true);
select set_config('test.draft', public.save_product('b2b2b2b2-2000-4000-8000-00000000000a', null,
  '{"name": "Not ready", "price": 999, "status": "draft"}')::text, true);
select set_config('test.shirt', public.save_product('b2b2b2b2-2000-4000-8000-00000000000a', null,
  '{"name": "Shirt", "price": 1500, "status": "active"}')::text, true);
select set_config('test.m', public.save_product_variant('b2b2b2b2-2000-4000-8000-00000000000a',
  current_setting('test.shirt')::uuid, null, '{"name": "M"}')::text, true);
select public.adjust_stock('b2b2b2b2-2000-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.mug')::uuid), 'stock_in', 5, null);
select public.adjust_stock('b2b2b2b2-2000-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.big')::uuid), 'stock_in', 50, null);
select public.adjust_stock('b2b2b2b2-2000-4000-8000-00000000000a',
  (select id from public.inventory where variant_id = current_setting('test.m')::uuid), 'stock_in', 3, null);
select public.save_delivery_zone('b2b2b2b2-2000-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 350, "is_default": true}');
select set_config('test.pickup', public.save_delivery_zone('b2b2b2b2-2000-4000-8000-00000000000a', null,
  '{"name": "Shop pickup", "method": "pickup", "fee": 0}')::text, true);
-- A customer the shop already knows.
select public.create_manual_order('b2b2b2b2-2000-4000-8000-00000000000a',
  '{"name": "Real Name", "phone": "+94771110000", "email": "real@pst.test"}'::jsonb,
  pg_temp.items('test.sticker', 1), null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'pst-manual-01');
select public.save_store_settings('b2b2b2b2-2000-4000-8000-00000000000a',
  '{"name": "Pst Shop", "slug": "pst-shop", "contact_phone": "+94770000002"}');
reset role;

---------------------------------------------------------------------------
-- Closed until published
---------------------------------------------------------------------------
set local role anon;
select is(public.store_catalog('pst-shop'), null, 'an unpublished store shows nothing');
select is(public.store_quote('pst-shop', pg_temp.items('test.mug', 1), null) ->> 'code', 'closed', 'cannot be priced');
select is(pg_temp.buy('+94772220001', 'test.mug', 1, 'pst-guest-key-00000001') ->> 'code', 'closed', 'and takes no orders');
select throws_ok($$ select count(*) from public.products $$, '42501', null, 'a visitor cannot read tables directly');
select throws_ok($$ select count(*) from public.orders $$, '42501', null, 'including orders');
reset role;
set local role authenticated;
select pg_temp.as_user('a2a2a2a2-2000-4000-8000-000000000001');
select public.save_store_settings('b2b2b2b2-2000-4000-8000-00000000000a', '{"name": "Pst Shop", "published": true}');
reset role;

---------------------------------------------------------------------------
-- What a shopper sees
---------------------------------------------------------------------------
set local role anon;
select is(public.store_catalog('pst-shop') #>> '{store,name}', 'Pst Shop', 'a published store is visible');
select is(public.store_catalog('PST-Shop ') #>> '{store,slug}', 'pst-shop', 'the address is not case sensitive');
select is(jsonb_array_length(public.store_catalog('pst-shop') -> 'products'), 4, 'only products that are for sale');
select ok(public.store_catalog('pst-shop')::text not like '%Not ready%', 'a draft is not shown');
select ok(public.store_catalog('pst-shop')::text not like '%cost%'
          and public.store_catalog('pst-shop')::text not like '%MUG-SECRET%'
          and public.store_catalog('pst-shop')::text not like '%300%', 'cost prices and SKUs are not shown');
select ok(public.store_catalog('pst-shop')::text not like '%Real Name%'
          and public.store_catalog('pst-shop')::text not like '%tenant_id%', 'nor customers or internal ids');
select is((select (p ->> 'available')::int from jsonb_array_elements(public.store_catalog('pst-shop') -> 'products') p
           where p ->> 'name' = 'Mug'), 5, 'stock that is low is shown as it is');
select is((select (p ->> 'available')::int from jsonb_array_elements(public.store_catalog('pst-shop') -> 'products') p
           where p ->> 'name' = 'Big stock'), 20, 'large stock is capped');
select is((select p ->> 'available' from jsonb_array_elements(public.store_catalog('pst-shop') -> 'products') p
           where p ->> 'name' = 'Sticker'), null, 'untracked stock has no number');
select is((select p #>> '{options,0,name}' from jsonb_array_elements(public.store_catalog('pst-shop') -> 'products') p
           where p ->> 'name' = 'Shirt'), 'M', 'options are listed');
select is(jsonb_array_length(public.store_catalog('pst-shop') -> 'zones'), 2, 'delivery areas are listed');
select is(public.store_catalog('pst-tenant-b'), null, 'a workspace without a published store shows nothing');

---------------------------------------------------------------------------
-- Pricing a cart
---------------------------------------------------------------------------
select is((public.store_quote('pst-shop', pg_temp.items('test.mug', 2), null) ->> 'total')::numeric, 1950::numeric,
  'the total is computed from the catalog');
select is((public.store_quote('pst-shop',
    jsonb_build_array(jsonb_build_object('product_id', current_setting('test.mug'), 'variant_id', null,
                                         'quantity', 1, 'unit_price', 1, 'price', 1)), null) ->> 'total')::numeric,
  1150::numeric, 'a price sent by the browser is ignored');
select is(public.store_quote('pst-shop', pg_temp.items('test.mug', 21), null) ->> 'code', 'quantity', 'at most 20 of an item');
select is(public.store_quote('pst-shop', (select jsonb_agg(pg_temp.items('test.sticker', 1) -> 0) from generate_series(1, 21)), null)
          ->> 'code', 'quantity', 'at most 20 lines');
select is(public.store_quote('pst-shop', '[{"product_id": "x", "quantity": 1}]', null) ->> 'code', 'quantity',
  'a malformed item is refused, not an error');
select is(public.store_quote('pst-shop', '"nonsense"', null) ->> 'code', 'quantity', 'so is a malformed cart');
select is(public.store_quote('pst-shop', pg_temp.items('test.mug', 6), null) ->> 'code', 'stock', 'more than is in stock');
select is(public.store_quote('pst-shop', pg_temp.items('test.draft', 1), null) ->> 'code', 'unavailable', 'a draft cannot be bought');
select is(public.store_quote('pst-shop', pg_temp.items('test.shirt', 1), null) ->> 'code', 'choose_option', 'an option must be chosen');
select is((public.store_quote('pst-shop', pg_temp.items('test.shirt', 1, 'test.m'), current_setting('test.pickup')::uuid)
           ->> 'total')::numeric, 1500::numeric, 'pickup has no delivery fee');

---------------------------------------------------------------------------
-- Guest checkout
---------------------------------------------------------------------------
select is(pg_temp.buy('0772220001', 'test.mug', 1, 'pst-guest-key-00000001') ->> 'code', 'details', 'the phone must be complete');
select is(pg_temp.buy('+94772220001', 'test.mug', 1, 'short') ->> 'code', 'details', 'a request needs a proper key');
select is(pg_temp.buy('+94772220001', 'test.mug', 1, 'pst-guest-key-00000001', 'X') ->> 'code', 'details', 'and a name');
select is(public.store_checkout('pst-shop', '{"name": "Guest Buyer", "phone": "+94772220001"}', pg_temp.items('test.mug', 1),
    null, '{}', null, 'pst-guest-key-00000001') ->> 'code', 'address_required', 'home delivery needs an address');
select set_config('test.r1', pg_temp.buy('+94772220001', 'test.mug', 2, 'pst-guest-key-00000001')::text, true);
select is(current_setting('test.r1')::jsonb ->> 'ok', 'true', 'a guest places an order');
select ok(char_length(current_setting('test.r1')::jsonb ->> 'tracking_token') >= 32, 'and gets a tracking token');
select is((current_setting('test.r1')::jsonb ->> 'total')::numeric, 1950::numeric, 'with the total from the catalog');
select is(pg_temp.buy('+94772220001', 'test.mug', 2, 'pst-guest-key-00000001') ->> 'order_number',
  current_setting('test.r1')::jsonb ->> 'order_number', 'the same request again returns the same order');
reset role;
select results_eq(
  $$ select source, order_status, payment_method, grand_total, customer_snapshot ->> 'name', created_by
       from public.orders where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a' and source = 'website' $$,
  $$ values ('website', 'pending', 'cod', 1950.00::numeric, 'Guest Buyer', null::uuid) $$,
  'exactly one website order exists, pending, cash on delivery');
select is((select reserved from public.inventory where product_id = current_setting('test.mug')::uuid), 2,
  'its stock is reserved once');

-- A guest cannot rewrite a customer the shop already knows.
set local role anon;
select is(pg_temp.buy('+94771110000', 'test.sticker', 1, 'pst-guest-key-00000002', 'Prank Name') ->> 'ok', 'true',
  'an order with a known customer''s phone is accepted');
reset role;
select results_eq(
  $$ select name, email from public.customers
      where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a' and phone_e164 = '+94771110000' $$,
  $$ values ('Real Name', 'real@pst.test') $$, 'but the saved name and email are untouched');
select is((select customer_snapshot ->> 'name' from public.orders where idempotency_key = 'web:pst-guest-key-00000002'),
  'Prank Name', 'the order itself shows the name that was typed');

---------------------------------------------------------------------------
-- Limits
---------------------------------------------------------------------------
set local role anon;
select is(pg_temp.buy('+94772220001', 'test.sticker', 1, 'pst-guest-key-00000003') ->> 'ok', 'true', 'a second open order');
select is(pg_temp.buy('+94772220001', 'test.sticker', 1, 'pst-guest-key-00000004') ->> 'ok', 'true', 'a third');
select is(pg_temp.buy('+94772220001', 'test.sticker', 1, 'pst-guest-key-00000005') ->> 'code', 'too_many_open',
  'a fourth unconfirmed order from one phone is refused');
select is(pg_temp.buy('+94772220001', 'test.mug', 2, 'pst-guest-key-00000001') ->> 'ok', 'true',
  'a repeat of an earlier request is still answered');
-- Fill the store's queue of unconfirmed website orders (4 exist: 3 + the prank).
select count(*) from generate_series(1, 26) g
 where (pg_temp.buy('+9477333' || lpad(g::text, 4, '0'), 'test.sticker', 1, 'pst-fill-key-' || lpad(g::text, 8, '0')) ->> 'ok')::boolean;
select is(pg_temp.buy('+94774440001', 'test.sticker', 1, 'pst-guest-key-00000006') ->> 'code', 'busy',
  'the store takes no more once 30 website orders are waiting');
reset role;
select is((select count(*) from public.orders where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a'
           and source = 'website'), 30::bigint, 'exactly 30 were created');
-- Staff work through them; the hourly limit still holds.
update public.orders set order_status = 'confirmed'
 where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a' and source = 'website';
set local role anon;
select count(*) from generate_series(27, 56) g
 where (pg_temp.buy('+9477333' || lpad(g::text, 4, '0'), 'test.sticker', 1, 'pst-fill-key-' || lpad(g::text, 8, '0')) ->> 'ok')::boolean;
reset role;
select is((select count(*) from public.orders where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a'
           and source = 'website'), 60::bigint, 'thirty more were accepted');
update public.orders set order_status = 'confirmed'
 where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a' and source = 'website';
set local role anon;
select is(pg_temp.buy('+94774440002', 'test.sticker', 1, 'pst-guest-key-00000007') ->> 'code', 'busy',
  'at most 60 website orders an hour');
reset role;
update public.orders set created_at = now() - interval '2 hours'
 where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a' and source = 'website';
set local role anon;
select is(pg_temp.buy('+94774440002', 'test.sticker', 1, 'pst-guest-key-00000007') ->> 'ok', 'true',
  'and again once the hour has passed');

---------------------------------------------------------------------------
-- Tracking
---------------------------------------------------------------------------
select is(public.store_track('pst-shop', current_setting('test.r1')::jsonb ->> 'tracking_token') ->> 'order_number',
  current_setting('test.r1')::jsonb ->> 'order_number', 'the token opens the order');
select is(jsonb_array_length(public.store_track('pst-shop', current_setting('test.r1')::jsonb ->> 'tracking_token') -> 'items'),
  1, 'with its items');
select ok(public.store_track('pst-shop', current_setting('test.r1')::jsonb ->> 'tracking_token')::text not like '%Galle%'
          and public.store_track('pst-shop', current_setting('test.r1')::jsonb ->> 'tracking_token')::text not like '%94772220001%'
          and public.store_track('pst-shop', current_setting('test.r1')::jsonb ->> 'tracking_token')::text not like '%guest@pst.test%',
  'but not the address, phone number or email');
select is(public.store_track('pst-shop', repeat('a', 48)), null, 'a wrong token opens nothing');
select is(public.store_track('pst-shop', 'short'), null, 'nor a short one');
select is(public.store_track('pst-tenant-b', current_setting('test.r1')::jsonb ->> 'tracking_token'), null,
  'nor the right token at another store''s address');
reset role;

---------------------------------------------------------------------------
-- Unpublishing and suspension close the store; tracking links keep working
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a2a2a2a2-2000-4000-8000-000000000002');
select throws_ok($$ select public.save_store_settings('b2b2b2b2-2000-4000-8000-00000000000a',
    '{"name": "Pst Shop", "published": false}') $$, 'HX003', null, 'another workspace cannot unpublish the store');
select pg_temp.as_user('a2a2a2a2-2000-4000-8000-000000000001');
select public.save_store_settings('b2b2b2b2-2000-4000-8000-00000000000a', '{"name": "Pst Shop", "published": false}');
reset role;
set local role anon;
select is(public.store_catalog('pst-shop'), null, 'an unpublished store disappears');
select is(pg_temp.buy('+94774440003', 'test.sticker', 1, 'pst-guest-key-00000008') ->> 'code', 'closed', 'and takes no orders');
select isnt(public.store_track('pst-shop', current_setting('test.r1')::jsonb ->> 'tracking_token'), null,
  'an order already placed can still be tracked');
reset role;
update public.stores set published = true where tenant_id = 'b2b2b2b2-2000-4000-8000-00000000000a';
update public.tenants set status = 'suspended' where id = 'b2b2b2b2-2000-4000-8000-00000000000a';
set local role anon;
select is(public.store_catalog('pst-shop'), null, 'a suspended workspace''s store is closed');
reset role;

select * from finish();
rollback;
