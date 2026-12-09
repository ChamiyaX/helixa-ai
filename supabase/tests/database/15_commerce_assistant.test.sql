-- Orders through the WhatsApp assistant: off until the owner switches it on,
-- a quote equals the order that is then placed, an order is only placed from
-- the stored draft after the customer wrote again, and a customer can only see
-- or cancel orders of their own contact. Tenant isolation throughout.
-- Tenant A: owner …01, agent …02. Tenant B: owner …03.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a5a5a5a5-1500-4000-8000-000000000001', 'a-owner@wao.test', now(), 'authenticated', 'authenticated'),
  ('a5a5a5a5-1500-4000-8000-000000000002', 'a-agent@wao.test', now(), 'authenticated', 'authenticated'),
  ('a5a5a5a5-1500-4000-8000-000000000003', 'b-owner@wao.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b5b5b5b5-1500-4000-8000-00000000000a', 'wao-tenant-a', 'Wao A'),
  ('b5b5b5b5-1500-4000-8000-00000000000b', 'wao-tenant-b', 'Wao B');
insert into public.tenant_settings (tenant_id) values
  ('b5b5b5b5-1500-4000-8000-00000000000a'), ('b5b5b5b5-1500-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b5b5b5b5-1500-4000-8000-00000000000a', 'a5a5a5a5-1500-4000-8000-000000000001', 'owner'),
  ('b5b5b5b5-1500-4000-8000-00000000000a', 'a5a5a5a5-1500-4000-8000-000000000002', 'agent'),
  ('b5b5b5b5-1500-4000-8000-00000000000b', 'a5a5a5a5-1500-4000-8000-000000000003', 'owner');
insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at) values
  ('c5c5c5c5-1500-4000-8000-00000000000a', 'b5b5b5b5-1500-4000-8000-00000000000a', 'connected', '1500', '150001', now()),
  ('c5c5c5c5-1500-4000-8000-00000000000b', 'b5b5b5b5-1500-4000-8000-00000000000b', 'connected', '1501', '150101', now());
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d5d5d5d5-1500-4000-8000-000000000001', 'b5b5b5b5-1500-4000-8000-00000000000a', '94775550101', 'Nimal', 'inbound'),
  ('d5d5d5d5-1500-4000-8000-000000000002', 'b5b5b5b5-1500-4000-8000-00000000000a', '94775550102', 'Kamal', 'inbound'),
  ('d5d5d5d5-1500-4000-8000-000000000003', 'b5b5b5b5-1500-4000-8000-00000000000b', '94775550103', 'Other', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('e5e5e5e5-1500-4000-8000-000000000001', 'b5b5b5b5-1500-4000-8000-00000000000a', 'c5c5c5c5-1500-4000-8000-00000000000a',
   'd5d5d5d5-1500-4000-8000-000000000001', now()),
  ('e5e5e5e5-1500-4000-8000-000000000002', 'b5b5b5b5-1500-4000-8000-00000000000a', 'c5c5c5c5-1500-4000-8000-00000000000a',
   'd5d5d5d5-1500-4000-8000-000000000002', now()),
  ('e5e5e5e5-1500-4000-8000-000000000003', 'b5b5b5b5-1500-4000-8000-00000000000b', 'c5c5c5c5-1500-4000-8000-00000000000b',
   'd5d5d5d5-1500-4000-8000-000000000003', now());

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
-- A customer message in conversation 1 (what "the customer wrote again" means).
create function pg_temp.customer_says(p_conversation uuid, p_text text) returns void language sql as $$
  insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status, created_at)
  select c.tenant_id, c.id, 'inbound', 'customer', 'text', p_text, 'received', clock_timestamp()
    from public.conversations c where c.id = p_conversation;
$$;

-- Catalog for tenant A: Mug 800 (3 in stock), Shirt with options M (1500) / L (1650, 0 in stock);
-- delivery: Colombo 350 (free over 3000, default), Pickup.
set local role authenticated;
select pg_temp.as_user('a5a5a5a5-1500-4000-8000-000000000001');
select set_config('test.mug', public.save_product('b5b5b5b5-1500-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select set_config('test.shirt', public.save_product('b5b5b5b5-1500-4000-8000-00000000000a', null,
  '{"name": "Shirt", "price": 1500, "status": "active"}')::text, true);
select set_config('test.m', public.save_product_variant('b5b5b5b5-1500-4000-8000-00000000000a',
  current_setting('test.shirt')::uuid, null, '{"name": "M"}')::text, true);
select set_config('test.l', public.save_product_variant('b5b5b5b5-1500-4000-8000-00000000000a',
  current_setting('test.shirt')::uuid, null, '{"name": "L", "price_override": 1650}')::text, true);
select public.adjust_stock('b5b5b5b5-1500-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.mug')::uuid), 'stock_in', 3, null);
select public.adjust_stock('b5b5b5b5-1500-4000-8000-00000000000a',
  (select id from public.inventory where variant_id = current_setting('test.m')::uuid), 'stock_in', 5, null);
select set_config('test.colombo', public.save_delivery_zone('b5b5b5b5-1500-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 350, "free_over": 3000, "is_default": true}')::text, true);
select set_config('test.pickup', public.save_delivery_zone('b5b5b5b5-1500-4000-8000-00000000000a', null,
  '{"name": "Shop pickup", "method": "pickup", "fee": 0}')::text, true);

-- Only owner/admin may switch it on.
select pg_temp.as_user('a5a5a5a5-1500-4000-8000-000000000002');
select throws_ok($$ select public.set_assistant_orders('b5b5b5b5-1500-4000-8000-00000000000a', true) $$,
  'HX003', null, 'an agent cannot switch assistant orders on');
select pg_temp.as_user('a5a5a5a5-1500-4000-8000-000000000003');
select throws_ok($$ select public.set_assistant_orders('b5b5b5b5-1500-4000-8000-00000000000a', true) $$,
  'HX003', null, 'another workspace cannot switch it on');
select throws_ok($$ select app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001') $$,
  '42501', null, 'a signed-in user cannot call the assistant functions');
reset role;

set local role helixa_worker;
select set_config('app.tenant_id', 'b5b5b5b5-1500-4000-8000-00000000000a', true);
select set_config('test.items', format('[{"product_id": "%s", "variant_id": null, "quantity": 2}]', current_setting('test.mug')), true);
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001', current_setting('test.items')::jsonb, null,
                              'Nimal', '{"line1": "12 Galle Road", "city": "Colombo"}', null) ->> 'code',
  'not_enabled', 'off by default: the assistant cannot quote');
select is(app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001') ->> 'code', 'not_enabled', 'nor place');
select is(app.assistant_orders('e5e5e5e5-1500-4000-8000-000000000001', null) ->> 'code', 'not_enabled', 'nor look up orders');
reset role;

set local role authenticated;
select pg_temp.as_user('a5a5a5a5-1500-4000-8000-000000000001');
select lives_ok($$ select public.set_assistant_orders('b5b5b5b5-1500-4000-8000-00000000000a', true) $$,
  'the owner switches assistant orders on');
reset role;

---------------------------------------------------------------------------
-- Quotes: problems the customer can fix come back as codes, nothing is stored
---------------------------------------------------------------------------
set local role helixa_worker;
select set_config('app.tenant_id', 'b5b5b5b5-1500-4000-8000-00000000000a', true);
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001', '[]', null, 'Nimal', '{"line1": "x"}', null) ->> 'code',
  'empty', 'no items');
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001',
    format('[{"product_id": "%s", "variant_id": null, "quantity": 1}]', current_setting('test.shirt'))::jsonb,
    null, 'Nimal', '{"line1": "x"}', null) -> 'options',
  '["M", "L"]'::jsonb, 'a product with options: the options are returned');
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001',
    format('[{"product_id": "%s", "variant_id": "%s", "quantity": 1}]', current_setting('test.shirt'), current_setting('test.l'))::jsonb,
    null, 'Nimal', '{"line1": "x"}', null) - 'ok',
  '{"code": "stock", "product": "Shirt (L)", "available": 0}'::jsonb, 'out of stock: product and what is left');
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001',
    format('[{"product_id": "%s", "variant_id": null, "quantity": 4}]', current_setting('test.mug'))::jsonb,
    null, 'Nimal', '{"line1": "x"}', null) ->> 'available',
  '3', 'more than is available: how many are left');
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001', current_setting('test.items')::jsonb, null,
                              'Nimal', '{}', null) ->> 'code',
  'address_required', 'home delivery needs an address');
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001', current_setting('test.items')::jsonb, null,
                              '  ', '{"line1": "12 Galle Road"}', null) ->> 'code',
  'name_required', 'a name is needed');
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001', current_setting('test.items')::jsonb,
                              'c5c5c5c5-1500-4000-8000-00000000000a', 'Nimal', '{"line1": "x"}', null) ->> 'code',
  'zone_unknown', 'an unknown delivery area is refused');
select is((select count(*)::int from public.order_drafts), 0, 'no draft is stored for a failed quote');
select is(app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001') ->> 'code', 'no_draft',
  'nothing can be placed without a summary');

-- A good quote: 2 mugs = 1600 + Colombo 350 = 1950. The price is the database's.
select set_config('test.q', app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001',
    format('[{"product_id": "%s", "variant_id": null, "quantity": 2, "unit_price": 1}]', current_setting('test.mug'))::jsonb,
    null, ' Nimal   Perera ', '{"line1": "12 Galle Road", "city": "Colombo"}', null)::text, true);
select is(current_setting('test.q')::jsonb ->> 'ok', 'true', 'the quote succeeds');
select is((current_setting('test.q')::jsonb ->> 'subtotal')::numeric, 1600::numeric, 'subtotal from the product price');
select is((current_setting('test.q')::jsonb -> 'delivery' ->> 'fee')::numeric, 350::numeric, 'the default area''s fee');
select is((current_setting('test.q')::jsonb ->> 'total')::numeric, 1950::numeric, 'total');
select is(current_setting('test.q')::jsonb ->> 'name', 'Nimal Perera', 'the name is tidied');
select is((select count(*)::int from public.order_drafts), 1, 'the quote is stored as the draft');
select is((select sum(reserved)::int from public.inventory), 0, 'a quote reserves nothing');
select is((select count(*)::int from public.orders), 0, 'and creates no order');

-- Not confirmed yet: the customer has not written since the summary.
select is(app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001') ->> 'code', 'not_confirmed',
  'an order is not placed until the customer writes after the summary');
reset role;
select pg_temp.customer_says('e5e5e5e5-1500-4000-8000-000000000001', 'yes');

-- The price changes after the summary: the order is not placed at the old or the new price.
update public.products set price = 900 where id = current_setting('test.mug')::uuid;
set local role helixa_worker;
select set_config('app.tenant_id', 'b5b5b5b5-1500-4000-8000-00000000000a', true);
select is(app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001') ->> 'code', 'changed',
  'a changed price needs a new summary first');
select is((select count(*)::int from public.orders), 0, 'no order was created');
reset role;
update public.products set price = 800 where id = current_setting('test.mug')::uuid;

set local role helixa_worker;
select set_config('app.tenant_id', 'b5b5b5b5-1500-4000-8000-00000000000a', true);
select set_config('test.placed', app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001')::text, true);
select is(current_setting('test.placed')::jsonb ->> 'ok', 'true', 'the confirmed draft becomes an order');
select is((current_setting('test.placed')::jsonb ->> 'total')::numeric, 1950::numeric,
  'the order total equals the quoted total');
select results_eq($$ select source, order_status, payment_method, subtotal, delivery_fee, grand_total, stock_state,
                            customer_snapshot ->> 'phone', customer_snapshot ->> 'name', conversation_id
                       from public.orders $$,
  $$ values ('whatsapp', 'pending', 'cod', 1600.00, 350.00, 1950.00, 'reserved', '+94775550101', 'Nimal Perera',
             'e5e5e5e5-1500-4000-8000-000000000001'::uuid) $$,
  'a WhatsApp order: the phone number comes from the contact, not from the model');
select is((select actor_type from public.order_status_history), 'assistant', 'the history says the assistant created it');
select is((select count(*)::int from public.order_drafts), 0, 'the draft is used up');
select is(app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001') ->> 'code', 'no_draft',
  'the same confirmation cannot create a second order');
select is((select reserved from public.inventory where product_id = current_setting('test.mug')::uuid), 2, 'stock is reserved');
select is((select contact_id from public.customers), 'd5d5d5d5-1500-4000-8000-000000000001'::uuid,
  'the customer is linked to the WhatsApp contact');

---------------------------------------------------------------------------
-- Order status and cancelling: only the customer's own orders
---------------------------------------------------------------------------
select is(jsonb_array_length(app.assistant_orders('e5e5e5e5-1500-4000-8000-000000000001', null) -> 'orders'), 1,
  'the customer sees their order');
select is(app.assistant_orders('e5e5e5e5-1500-4000-8000-000000000001', 'ord-00001') -> 'orders' -> 0 ->> 'status',
  'pending', 'by number (case-insensitive)');
select is(jsonb_array_length(app.assistant_orders('e5e5e5e5-1500-4000-8000-000000000002', 'ORD-00001') -> 'orders'), 0,
  'another customer of the same business cannot see it, even with the number');
select is(app.assistant_cancel('e5e5e5e5-1500-4000-8000-000000000002', 'ORD-00001', 'x') ->> 'code', 'not_found',
  'nor cancel it');
select is(app.assistant_orders('e5e5e5e5-1500-4000-8000-000000000003', null) ->> 'code', 'not_enabled',
  'a conversation of another workspace is not reachable from this tenant');

-- A second order for the same customer, picked up: no address needed, no fee.
select is(app.assistant_quote('e5e5e5e5-1500-4000-8000-000000000001',
    format('[{"product_id": "%s", "variant_id": "%s", "quantity": 1}]', current_setting('test.shirt'), current_setting('test.m'))::jsonb,
    current_setting('test.pickup')::uuid, 'Nimal Perera', '{}', null) ->> 'total',
  '1500.00', 'pickup: no address, no fee');
reset role;
select pg_temp.customer_says('e5e5e5e5-1500-4000-8000-000000000001', 'ok confirm');
set local role helixa_worker;
select set_config('app.tenant_id', 'b5b5b5b5-1500-4000-8000-00000000000a', true);
select is(app.assistant_place('e5e5e5e5-1500-4000-8000-000000000001') ->> 'order_number', 'ORD-00002', 'second order');
select is((select count(*)::int from public.customers), 1, 'the same contact is the same customer');
select is(app.assistant_cancel('e5e5e5e5-1500-4000-8000-000000000001', null, 'x') ->> 'code', 'which_order',
  'two open orders: the customer must say which');
reset role;

-- The business confirms order 1; the customer may then no longer cancel it alone.
set local role authenticated;
select pg_temp.as_user('a5a5a5a5-1500-4000-8000-000000000002');
select public.set_order_status('b5b5b5b5-1500-4000-8000-00000000000a',
  (select id from public.orders where order_number = 'ORD-00001'), 'confirmed');
reset role;
set local role helixa_worker;
select set_config('app.tenant_id', 'b5b5b5b5-1500-4000-8000-00000000000a', true);
select is(app.assistant_cancel('e5e5e5e5-1500-4000-8000-000000000001', 'ORD-00001', 'changed my mind') ->> 'code',
  'needs_team', 'a confirmed order goes to the team');
select is((select order_status from public.orders where order_number = 'ORD-00001'), 'confirmed', 'and is not cancelled');
select is(app.assistant_cancel('e5e5e5e5-1500-4000-8000-000000000001', 'ORD-00002', 'changed  my *mind*') ->> 'ok',
  'true', 'a pending order is cancelled by its customer');
select results_eq($$ select order_status, stock_state, cancel_reason from public.orders where order_number = 'ORD-00002' $$,
  $$ values ('cancelled', 'released', 'Cancelled by the customer on WhatsApp: changed my *mind*') $$,
  'cancelled, stock released, reason kept');
select is((select actor_type from public.order_status_history where to_status = 'cancelled'), 'customer',
  'the history says the customer cancelled');
select is((select reserved from public.inventory where variant_id = current_setting('test.m')::uuid), 0,
  'the reservation is released');

-- Tenant B's worker cannot touch tenant A's conversation.
select set_config('app.tenant_id', 'b5b5b5b5-1500-4000-8000-00000000000b', true);
select is(app.assistant_orders('e5e5e5e5-1500-4000-8000-000000000001', null) ->> 'code', 'not_enabled',
  'the worker acting for another tenant reaches nothing');
select is(app.assistant_cancel('e5e5e5e5-1500-4000-8000-000000000001', 'ORD-00001', 'x') ->> 'code', 'not_enabled',
  'and cancels nothing');
select is((select count(*)::int from public.order_drafts), 0, 'and sees no drafts');
reset role;

-- Drafts cannot be written directly, and anon reads nothing.
set local role authenticated;
select pg_temp.as_user('a5a5a5a5-1500-4000-8000-000000000001');
select throws_ok($$ insert into public.order_drafts (conversation_id, tenant_id, items, customer_name, total)
                    values ('e5e5e5e5-1500-4000-8000-000000000001', 'b5b5b5b5-1500-4000-8000-00000000000a', '[]', 'x', 1) $$,
  '42501', null, 'drafts cannot be written directly');
reset role;
set local role anon;
select throws_ok($$ select count(*) from public.order_drafts $$, '42501', null, 'anon cannot read drafts');
reset role;

select * from finish();
rollback;
