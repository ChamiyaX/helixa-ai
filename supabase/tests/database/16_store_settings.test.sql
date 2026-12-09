-- Store details: only an owner or admin may change them, the store address and
-- the "published" flag survive a save that does not mention them, invalid
-- values are refused, and a manager can see only their own workspace's
-- product pictures in storage.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a6a6a6a6-1600-4000-8000-000000000001', 'a-owner@sto.test', now(), 'authenticated', 'authenticated'),
  ('a6a6a6a6-1600-4000-8000-000000000002', 'a-agent@sto.test', now(), 'authenticated', 'authenticated'),
  ('a6a6a6a6-1600-4000-8000-000000000003', 'b-owner@sto.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b6b6b6b6-1600-4000-8000-00000000000a', 'sto-tenant-a', 'Sto A'),
  ('b6b6b6b6-1600-4000-8000-00000000000b', 'sto-tenant-b', 'Sto B');
insert into public.tenant_settings (tenant_id) values
  ('b6b6b6b6-1600-4000-8000-00000000000a'), ('b6b6b6b6-1600-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b6b6b6b6-1600-4000-8000-00000000000a', 'a6a6a6a6-1600-4000-8000-000000000001', 'owner'),
  ('b6b6b6b6-1600-4000-8000-00000000000a', 'a6a6a6a6-1600-4000-8000-000000000002', 'agent'),
  ('b6b6b6b6-1600-4000-8000-00000000000b', 'a6a6a6a6-1600-4000-8000-000000000003', 'owner');

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;

set local role authenticated;
select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000002');
select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Hacked"}') $$, 'HX003', null, 'an agent cannot change store details');
select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000003');
select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Hacked"}') $$, 'HX003', null, 'another workspace''s owner cannot change store details');

select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000001');
select lives_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"slug": "sto-shop", "name": "Sto Shop", "published": true}') $$, 'the owner saves with an address');
select lives_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Sto Traders", "description": "Mugs", "contact_phone": "+94771234567",
      "contact_email": "shop@sto.test", "currency": "usd", "order_prefix": "st", "cod_enabled": false}') $$,
  'the owner saves business details only');
select results_eq(
  $$ select slug, name, published, currency, order_prefix, cod_enabled, contact_phone
     from public.stores where tenant_id = 'b6b6b6b6-1600-4000-8000-00000000000a' $$,
  $$ values ('sto-shop', 'Sto Traders', true, 'USD', 'ST', false, '+94771234567') $$,
  'address and published are kept; the rest is saved');
select lives_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Sto Traders"}') $$, 'a save without the payment switch');
select is((select cod_enabled from public.stores where tenant_id = 'b6b6b6b6-1600-4000-8000-00000000000a'),
  false, 'cash on delivery is not switched back on by leaving it out');

select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "S"}') $$, '22023', null, 'a one-letter name is refused');
select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Sto Traders", "currency": "RUPEES"}') $$, '22023', null, 'a bad currency is refused');
select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Sto Traders", "order_prefix": "TOO-LONG"}') $$, '22023', null, 'a bad prefix is refused');
select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Sto Traders", "online_payment_enabled": true}') $$, 'HX053', null,
  'online payment still cannot be switched on');
select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000a',
    '{"name": "Sto Traders", "slug": "Bad Slug!"}') $$, '22023', null, 'a bad address is refused');

select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000003');
select throws_ok($$ select public.save_store_settings('b6b6b6b6-1600-4000-8000-00000000000b',
    '{"name": "Sto B", "slug": "sto-shop"}') $$, 'HX056', null, 'an address used by another workspace is refused');
reset role;

select is((select count(*) from public.audit_logs
           where tenant_id = 'b6b6b6b6-1600-4000-8000-00000000000a' and action = 'store.updated'), 3::bigint,
  'each successful save is audited');

-- Product pictures in storage: a manager sees only their own workspace's.
set local role authenticated;
select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000001');
select set_config('test.pa', public.save_product('b6b6b6b6-1600-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000003');
select set_config('test.pb', public.save_product('b6b6b6b6-1600-4000-8000-00000000000b', null,
  '{"name": "Cup", "price": 500, "status": "active"}')::text, true);
reset role;
insert into storage.objects (bucket_id, name) values
  ('product-images', 'b6b6b6b6-1600-4000-8000-00000000000a/' || current_setting('test.pa') || '/22222222-2222-4222-8222-222222222222.png'),
  ('product-images', 'b6b6b6b6-1600-4000-8000-00000000000b/' || current_setting('test.pb') || '/33333333-3333-4333-8333-333333333333.png');
set local role authenticated;
select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000001');
select results_eq(
  $$ select split_part(name, '/', 1) from storage.objects where bucket_id = 'product-images'
     and name like 'b6b6b6b6-1600-4000-8000-0000000000%' $$,
  $$ values ('b6b6b6b6-1600-4000-8000-00000000000a') $$,
  'an owner sees only their own workspace''s picture objects');
select pg_temp.as_user('a6a6a6a6-1600-4000-8000-000000000002');
select is((select count(*) from storage.objects where bucket_id = 'product-images'
           and name like 'b6b6b6b6-1600-4000-8000-0000000000%'), 0::bigint,
  'an agent sees no picture objects through the API');
reset role;

select * from finish();
rollback;
