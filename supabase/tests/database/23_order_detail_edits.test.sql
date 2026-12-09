-- Correcting an order's details before it is sent: the order changes, the
-- saved customer does not; a different delivery area takes today's fee, the
-- same area keeps the fee as ordered; totals follow; locked once the order
-- is on its way or has an invoice.
-- Tenant A: owner …01, viewer …03. Tenant B: owner …02.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a5a5a5a5-5000-4000-8000-000000000001', 'a-owner@det.test', now(), 'authenticated', 'authenticated'),
  ('a5a5a5a5-5000-4000-8000-000000000002', 'b-owner@det.test', now(), 'authenticated', 'authenticated'),
  ('a5a5a5a5-5000-4000-8000-000000000003', 'a-viewer@det.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b5b5b5b5-5000-4000-8000-00000000000a', 'det-tenant-a', 'Det A'),
  ('b5b5b5b5-5000-4000-8000-00000000000b', 'det-tenant-b', 'Det B');
insert into public.tenant_settings (tenant_id) values
  ('b5b5b5b5-5000-4000-8000-00000000000a'), ('b5b5b5b5-5000-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b5b5b5b5-5000-4000-8000-00000000000a', 'a5a5a5a5-5000-4000-8000-000000000001', 'owner'),
  ('b5b5b5b5-5000-4000-8000-00000000000a', 'a5a5a5a5-5000-4000-8000-000000000003', 'viewer'),
  ('b5b5b5b5-5000-4000-8000-00000000000b', 'a5a5a5a5-5000-4000-8000-000000000002', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
-- The form as the screen sends it, with some fields replaced.
create function pg_temp.form(p_patch jsonb default '{}') returns jsonb language sql as $$
  select '{"name": "Buyer", "phone": "+94771110001", "line1": "1 Main Street", "line2": "", "city": "",
           "instructions": "", "zone_id": "", "note": "", "discount": "0"}'::jsonb || p_patch;
$$;
grant execute on function pg_temp.form(jsonb) to authenticated;
create function pg_temp.edit(p_patch jsonb default '{}') returns numeric language sql as $$
  select public.update_order_details('b5b5b5b5-5000-4000-8000-00000000000a', current_setting('test.order')::uuid,
                                     pg_temp.form(p_patch));
$$;
grant execute on function pg_temp.edit(jsonb) to authenticated;

set local role authenticated;
select pg_temp.as_user('a5a5a5a5-5000-4000-8000-000000000002');
select set_config('test.zone_b', public.save_delivery_zone('b5b5b5b5-5000-4000-8000-00000000000b', null,
  '{"name": "Other workspace", "fee": 1}')::text, true);
select pg_temp.as_user('a5a5a5a5-5000-4000-8000-000000000001');
select set_config('test.mug', public.save_product('b5b5b5b5-5000-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 1000, "status": "active", "track_inventory": false}')::text, true);
select set_config('test.colombo', public.save_delivery_zone('b5b5b5b5-5000-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 300, "is_default": true}')::text, true);
select set_config('test.kandy', public.save_delivery_zone('b5b5b5b5-5000-4000-8000-00000000000a', null,
  '{"name": "Kandy", "fee": 500, "free_over": 2500}')::text, true);
select set_config('test.pickup', public.save_delivery_zone('b5b5b5b5-5000-4000-8000-00000000000a', null,
  '{"name": "Shop pickup", "method": "pickup", "fee": 0}')::text, true);
select set_config('test.order', public.create_manual_order('b5b5b5b5-5000-4000-8000-00000000000a',
  '{"name": "Buyer", "phone": "+94771110001", "email": "buyer@det.test"}'::jsonb,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('test.mug'), 'variant_id', null, 'quantity', 2)),
  null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'det-order-0001')::text, true);
select is((select grand_total from public.orders where id = current_setting('test.order')::uuid), 2300.00::numeric,
  'start: 2 mugs plus 300 delivery');

---------------------------------------------------------------------------
-- Customer and address: on the order only
---------------------------------------------------------------------------
select is(pg_temp.edit('{"name": "Corrected Name", "phone": "+94772220002", "line1": "22 New Road", "city": "Galle",
                         "instructions": "Blue gate", "note": "Call first"}'), 2300.00::numeric,
  'corrections that do not touch money leave the total');
select results_eq(
  $$ select customer_snapshot ->> 'name', customer_snapshot ->> 'phone', customer_snapshot ->> 'email',
            delivery_address_snapshot ->> 'line1', delivery_address_snapshot ->> 'city',
            delivery_address_snapshot ->> 'instructions', customer_note, details_edited_at is not null
       from public.orders where id = current_setting('test.order')::uuid $$,
  $$ values ('Corrected Name', '+94772220002', 'buyer@det.test', '22 New Road', 'Galle', 'Blue gate', 'Call first', true) $$,
  'the order shows the corrected details and keeps the email');
select results_eq(
  $$ select name, phone_e164 from public.customers where tenant_id = 'b5b5b5b5-5000-4000-8000-00000000000a' $$,
  $$ values ('Buyer', '+94771110001') $$, 'the saved customer is untouched, and no second customer appears');
select is((select customer_id from public.orders where id = current_setting('test.order')::uuid),
  (select id from public.customers where tenant_id = 'b5b5b5b5-5000-4000-8000-00000000000a'),
  'the order stays under the same customer');
select throws_ok($$ select pg_temp.edit('{"name": " "}') $$, '22023', null, 'a name is required');
select throws_ok($$ select pg_temp.edit('{"phone": "0771234567"}') $$, '22023', null, 'the phone must be complete');
select throws_ok($$ select pg_temp.edit('{"phone": ""}') $$, 'HX069', null, 'an order with a phone keeps one');
select throws_ok($$ select pg_temp.edit('{"line1": ""}') $$, 'HX068', null, 'home delivery needs an address');
select throws_ok($$ select public.update_order_details('b5b5b5b5-5000-4000-8000-00000000000a',
    current_setting('test.order')::uuid, '"nonsense"') $$, '22023', null, 'malformed input');

---------------------------------------------------------------------------
-- Delivery area and discount
---------------------------------------------------------------------------
-- The area's fee goes up after the order; the order keeps what it was sold at.
select public.save_delivery_zone('b5b5b5b5-5000-4000-8000-00000000000a', current_setting('test.colombo')::uuid,
  '{"name": "Colombo", "fee": 450, "is_default": true}');
select is(pg_temp.edit(), 2300.00::numeric, 'the same area keeps the fee as ordered');
select is(pg_temp.edit(jsonb_build_object('zone_id', current_setting('test.colombo'))), 2300.00::numeric,
  'also when the same area is named');
select is(pg_temp.edit(jsonb_build_object('zone_id', current_setting('test.kandy'))), 2500.00::numeric,
  'another area takes its fee as it is today');
select is((select delivery_snapshot ->> 'name' from public.orders where id = current_setting('test.order')::uuid), 'Kandy',
  'and is saved on the order');
select is(pg_temp.edit(jsonb_build_object('zone_id', current_setting('test.colombo'))), 2450.00::numeric,
  'moving back takes today''s fee, not the old one');
select is(pg_temp.edit(jsonb_build_object('zone_id', current_setting('test.pickup'), 'line1', '')), 2000.00::numeric,
  'pickup needs no address and has no fee');
select throws_ok($$ select pg_temp.edit(jsonb_build_object('zone_id', current_setting('test.zone_b'))) $$, 'HX054', null,
  'another workspace''s area cannot be used');
select throws_ok($$ select pg_temp.edit('{"zone_id": "not-a-uuid"}') $$, '22023', null, 'a malformed area is refused');
select is(pg_temp.edit(jsonb_build_object('zone_id', current_setting('test.kandy'), 'discount', '250.50')),
  2249.50::numeric, 'a discount lowers the total (2000 - 250.50 + 500)');
select is(pg_temp.edit('{"discount": "0"}'), 2500.00::numeric, 'and can be removed');
select throws_ok($$ select pg_temp.edit('{"discount": "2000.01"}') $$, 'HX067', null, 'not more than the items');
select throws_ok($$ select pg_temp.edit('{"discount": "-5"}') $$, '22023', null, 'not negative');
select throws_ok($$ select pg_temp.edit('{"discount": "1.999"}') $$, '22023', null, 'two decimals at most');

---------------------------------------------------------------------------
-- Money already received
---------------------------------------------------------------------------
select public.record_order_payment('b5b5b5b5-5000-4000-8000-00000000000a', current_setting('test.order')::uuid, 2500, 'cod');
select throws_ok($$ select pg_temp.edit('{"discount": "100"}') $$, 'HX062', null,
  'the total cannot drop below what was received');
select public.save_delivery_zone('b5b5b5b5-5000-4000-8000-00000000000a', current_setting('test.colombo')::uuid,
  '{"name": "Colombo", "fee": 900, "is_default": true}');
select pg_temp.edit(jsonb_build_object('zone_id', current_setting('test.colombo')));
select results_eq(
  $$ select grand_total, payment_status from public.orders where id = current_setting('test.order')::uuid $$,
  $$ values (2900.00::numeric, 'pending') $$, 'a paid order that costs more has a balance again');
select is((select count(*) from public.audit_logs where tenant_id = 'b5b5b5b5-5000-4000-8000-00000000000a'
           and action = 'order.details_changed') > 0, true, 'changes are in the audit log');

---------------------------------------------------------------------------
-- When it is locked; roles; isolation
---------------------------------------------------------------------------
select pg_temp.as_user('a5a5a5a5-5000-4000-8000-000000000003');
select throws_ok($$ select pg_temp.edit() $$, 'HX003', null, 'a viewer cannot change an order');
select pg_temp.as_user('a5a5a5a5-5000-4000-8000-000000000002');
select throws_ok($$ select pg_temp.edit() $$, 'HX003', null, 'nor another workspace');
select throws_ok($$ select public.update_order_details('b5b5b5b5-5000-4000-8000-00000000000b',
    current_setting('test.order')::uuid, pg_temp.form()) $$, 'HX059', null, 'nor through its own workspace');
select pg_temp.as_user('a5a5a5a5-5000-4000-8000-000000000001');
select public.set_order_status('b5b5b5b5-5000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'confirmed');
select lives_ok($$ select pg_temp.edit('{"line1": "5 Last Lane"}') $$, 'a confirmed order can still be corrected');
select public.set_order_status('b5b5b5b5-5000-4000-8000-00000000000a', current_setting('test.order')::uuid, 'ready_to_ship');
select throws_ok($$ select pg_temp.edit() $$, 'HX052', null, 'an order that is ready to ship cannot');
select set_config('test.order', public.create_manual_order('b5b5b5b5-5000-4000-8000-00000000000a',
  '{"name": "Buyer", "phone": "+94771110001"}'::jsonb,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('test.mug'), 'variant_id', null, 'quantity', 1)),
  null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'det-order-0002')::text, true);
select public.issue_order_invoice('b5b5b5b5-5000-4000-8000-00000000000a', current_setting('test.order')::uuid);
select throws_ok($$ select pg_temp.edit() $$, 'HX064', null, 'an order with an invoice cannot be changed');
reset role;

select * from finish();
rollback;
