-- Order updates to the customer on WhatsApp: off until an owner or admin
-- switches them on, only for orders placed in a WhatsApp conversation, at most
-- one per order and step, and only ever sent under the rules for automated
-- texts (24-hour window, no opt-out, connected, automation allowed on Baileys).
-- Tenant A: owner …01, agent …02. Tenant B: owner …03.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a9a9a9a9-1900-4000-8000-000000000001', 'a-owner@ocm.test', now(), 'authenticated', 'authenticated'),
  ('a9a9a9a9-1900-4000-8000-000000000002', 'a-agent@ocm.test', now(), 'authenticated', 'authenticated'),
  ('a9a9a9a9-1900-4000-8000-000000000003', 'b-owner@ocm.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b9b9b9b9-1900-4000-8000-00000000000a', 'ocm-tenant-a', 'Ocm A'),
  ('b9b9b9b9-1900-4000-8000-00000000000b', 'ocm-tenant-b', 'Ocm B');
insert into public.tenant_settings (tenant_id) values
  ('b9b9b9b9-1900-4000-8000-00000000000a'), ('b9b9b9b9-1900-4000-8000-00000000000b');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b9b9b9b9-1900-4000-8000-00000000000a', 'a9a9a9a9-1900-4000-8000-000000000001', 'owner'),
  ('b9b9b9b9-1900-4000-8000-00000000000a', 'a9a9a9a9-1900-4000-8000-000000000002', 'agent'),
  ('b9b9b9b9-1900-4000-8000-00000000000b', 'a9a9a9a9-1900-4000-8000-000000000003', 'owner');
insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at) values
  ('c9c9c9c9-1900-4000-8000-00000000000a', 'b9b9b9b9-1900-4000-8000-00000000000a', 'connected', '1900', '190001', now());
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d9d9d9d9-1900-4000-8000-000000000001', 'b9b9b9b9-1900-4000-8000-00000000000a', '94775550901', 'Nimal', 'inbound'),
  ('d9d9d9d9-1900-4000-8000-000000000002', 'b9b9b9b9-1900-4000-8000-00000000000a', '94775550902', 'Kamal', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('e9e9e9e9-1900-4000-8000-000000000001', 'b9b9b9b9-1900-4000-8000-00000000000a', 'c9c9c9c9-1900-4000-8000-00000000000a',
   'd9d9d9d9-1900-4000-8000-000000000001', now()),
  ('e9e9e9e9-1900-4000-8000-000000000002', 'b9b9b9b9-1900-4000-8000-00000000000a', 'c9c9c9c9-1900-4000-8000-00000000000a',
   'd9d9d9d9-1900-4000-8000-000000000002', now());

create function pg_temp.as_user(p_sub text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
-- An order placed in a WhatsApp conversation (as the assistant would place it).
create function pg_temp.wa_order(p_conversation uuid, p_key text) returns uuid language sql as $$
  select app.place_order('b9b9b9b9-1900-4000-8000-00000000000a', 'whatsapp',
    '{"name": "Nimal Perera", "phone": "+94775550901"}'::jsonb,
    jsonb_build_array(jsonb_build_object('product_id', current_setting('test.mug'), 'quantity', 1)),
    null, '{"line1": "12 Galle Road", "city": "Colombo"}'::jsonb, 'cod', null, 0, p_key, p_conversation, null);
$$;
create function pg_temp.step(p_order text, p_status text, p_reason text default null) returns text language sql as $$
  select public.set_order_status('b9b9b9b9-1900-4000-8000-00000000000a', current_setting(p_order)::uuid, p_status, p_reason);
$$;
grant execute on function pg_temp.step(text, text, text) to authenticated;
create function pg_temp.step_admin(p_order text) returns void language sql as $$
  insert into public.order_status_history (tenant_id, order_id, from_status, to_status, actor_type)
  values ('b9b9b9b9-1900-4000-8000-00000000000a', current_setting(p_order)::uuid, 'pending', 'confirmed', 'user');
  update public.orders set order_status = 'confirmed' where id = current_setting(p_order)::uuid;
$$;
create function pg_temp.queued(p_order text, p_status text) returns uuid language sql as $$
  select id from public.order_customer_messages
   where order_id = current_setting(p_order)::uuid and status = p_status;
$$;
grant execute on function pg_temp.queued(text, text) to authenticated, helixa_worker;
create function pg_temp.state_of(p_order text, p_status text) returns text language sql as $$
  select state || coalesce(':' || reason, '') from public.order_customer_messages
   where order_id = current_setting(p_order)::uuid and status = p_status;
$$;

set local role authenticated;
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000001');
select set_config('test.mug', public.save_product('b9b9b9b9-1900-4000-8000-00000000000a', null,
  '{"name": "Mug", "price": 800, "status": "active"}')::text, true);
select public.adjust_stock('b9b9b9b9-1900-4000-8000-00000000000a',
  (select id from public.inventory where product_id = current_setting('test.mug')::uuid), 'stock_in', 50, null);
select public.save_delivery_zone('b9b9b9b9-1900-4000-8000-00000000000a', null,
  '{"name": "Colombo", "fee": 350, "is_default": true}');
select set_config('test.manual', public.create_manual_order('b9b9b9b9-1900-4000-8000-00000000000a',
  '{"name": "Walk In", "phone": "+94775550999"}'::jsonb,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('test.mug'), 'quantity', 1)),
  null, '{"line1": "1 Main Street"}'::jsonb, 'cod', null, 0, 'ocm-manual-01')::text, true);
reset role;
-- A new store starts with both switches on. This workspace's owner switched
-- order updates off, so the steps below start from "off".
select ok((select assistant_orders_enabled and customer_order_messages_enabled from public.stores
            where tenant_id = 'b9b9b9b9-1900-4000-8000-00000000000a'),
          'a new store starts with orders on WhatsApp and order updates switched on');
update public.stores set customer_order_messages_enabled = false
 where tenant_id = 'b9b9b9b9-1900-4000-8000-00000000000a';
select set_config('test.o0', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0000')::text, true);
select set_config('test.o1', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0001')::text, true);
select set_config('test.o2', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000002', 'ocm-key-0002')::text, true);
select set_config('test.o3', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0003')::text, true);
select set_config('test.o4', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0004')::text, true);
select set_config('test.o5', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0005')::text, true);
select set_config('test.o6', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0006')::text, true);
select set_config('test.o7', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0007')::text, true);
select set_config('test.o8', pg_temp.wa_order('e9e9e9e9-1900-4000-8000-000000000001', 'ocm-key-0008')::text, true);

---------------------------------------------------------------------------
-- Nothing while it is off; only owner/admin may switch it on
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000001');
select pg_temp.step('test.o0', 'confirmed');
select is((select count(*) from public.order_customer_messages), 0::bigint, 'nothing is queued while the switch is off');
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000002');
select throws_ok($$ select public.set_customer_order_messages('b9b9b9b9-1900-4000-8000-00000000000a', true) $$,
  'HX003', null, 'an agent cannot switch order updates on');
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000003');
select throws_ok($$ select public.set_customer_order_messages('b9b9b9b9-1900-4000-8000-00000000000a', true) $$,
  'HX003', null, 'nor can another workspace');
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000001');
select lives_ok($$ select public.set_customer_order_messages('b9b9b9b9-1900-4000-8000-00000000000a', true) $$,
  'the owner switches order updates on');

---------------------------------------------------------------------------
-- What is queued
---------------------------------------------------------------------------
select pg_temp.step('test.manual', 'confirmed');
select is((select count(*) from public.order_customer_messages), 0::bigint,
  'an order entered by staff is not messaged');
select pg_temp.step('test.o1', 'confirmed');
select is(pg_temp.state_of('test.o1', 'confirmed'), 'queued', 'confirming a WhatsApp order queues an update');
select throws_ok(format($$ select * from app.claim_order_message('%s', 'hi') $$, pg_temp.queued('test.o1', 'confirmed')),
  '42501', null, 'a signed-in user cannot send it themselves');
select throws_ok($$ select * from app.order_messages_due() $$, '42501', null, 'or list what is due');
select throws_ok($$ insert into public.order_customer_messages (tenant_id, order_id, status)
  select tenant_id, id, 'shipped' from public.orders limit 1 $$, '42501', null, 'or queue one directly');
reset role;

-- A worker bound to another workspace cannot touch it.
set local role helixa_worker;
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000b', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o1', 'confirmed'), 'hi')), 'noop',
  'a worker for another workspace gets nothing');
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000a', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o1', 'confirmed'), '   ')), 'skipped:NO_TEXT',
  'an empty text is not sent');
reset role;
select is(pg_temp.state_of('test.o1', 'confirmed'), 'skipped:NO_TEXT', 'and is recorded as skipped');

---------------------------------------------------------------------------
-- Sent once, as an ordinary pending message
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000001');
select pg_temp.step('test.o1', 'ready_to_ship');
select pg_temp.step('test.o1', 'shipped');
reset role;
select is((select count(*) from public.order_customer_messages where order_id = current_setting('test.o1')::uuid),
  2::bigint, 'ready to ship is not announced; shipped is');
set local role helixa_worker;
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000a', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o1', 'shipped'), 'Your order is on its way.')),
  'sent', 'the shipped update is sent');
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o1', 'shipped'), 'Your order is on its way.')),
  'noop', 'and only once');
reset role;
select results_eq(
  $$ select m.direction, m.source, m.type, m.status, m.purpose, m.body, m.conversation_id
       from public.messages m join public.order_customer_messages q on q.message_id = m.id
      where q.order_id = current_setting('test.o1')::uuid and q.status = 'shipped' $$,
  $$ values ('outbound', 'system', 'text', 'pending', 'order_update', 'Your order is on its way.',
             'e9e9e9e9-1900-4000-8000-000000000001'::uuid) $$,
  'it is a pending system message in the order''s conversation');
select is((select count(*) from public.messages where purpose = 'order_update'), 1::bigint, 'exactly one message exists');
select is((select control_mode from public.conversations where id = 'e9e9e9e9-1900-4000-8000-000000000001'),
  (select control_mode from public.conversations where id = 'e9e9e9e9-1900-4000-8000-000000000002'),
  'sending it does not change who is handling the conversation');

---------------------------------------------------------------------------
-- Rules that stop a message
---------------------------------------------------------------------------
-- Opted out.
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000001');
select pg_temp.step('test.o2', 'confirmed');
select pg_temp.step('test.o3', 'confirmed');
select pg_temp.step('test.o3', 'cancelled', 'Out of stock');
select pg_temp.step('test.o4', 'confirmed');
select pg_temp.step('test.o5', 'confirmed');
select pg_temp.step('test.o6', 'confirmed');
select pg_temp.step('test.o7', 'confirmed');
reset role;
-- Created earlier than the rest so the sweeper test below sees only o7.
select pg_temp.step_admin('test.o8');
update public.contacts set opted_out_at = now() where id = 'd9d9d9d9-1900-4000-8000-000000000002';
set local role helixa_worker;
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000a', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o2', 'confirmed'), 'Confirmed.')),
  'skipped:OPTED_OUT', 'never to a customer who opted out');
-- The order moved on before the update went out.
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o3', 'confirmed'), 'Confirmed.')),
  'skipped:SUPERSEDED', 'an update for a step the order has already left is dropped');
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o3', 'cancelled'), 'Cancelled.')),
  'sent', 'the current step is sent');
reset role;

-- Outside the 24-hour window.
update public.conversations set last_inbound_at = now() - interval '25 hours'
 where id = 'e9e9e9e9-1900-4000-8000-000000000001';
set local role helixa_worker;
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000a', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o4', 'confirmed'), 'Confirmed.')),
  'skipped:WINDOW_CLOSED', 'not after the 24-hour window');
reset role;
update public.conversations set last_inbound_at = now() where id = 'e9e9e9e9-1900-4000-8000-000000000001';

-- Not connected.
update public.whatsapp_connections set status = 'disconnected' where id = 'c9c9c9c9-1900-4000-8000-00000000000a';
set local role helixa_worker;
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000a', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o5', 'confirmed'), 'Confirmed.')),
  'skipped:NOT_CONNECTED', 'not while WhatsApp is disconnected');
reset role;
update public.whatsapp_connections set status = 'connected' where id = 'c9c9c9c9-1900-4000-8000-00000000000a';

-- A Baileys connection whose owner has not switched automation on.
-- (The checks on what a Baileys row must contain are dropped for the rest of
-- this transaction only, so the existing connection can stand in for one.)
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.whatsapp_connections'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) like '%baileys%' and pg_get_constraintdef(oid) not like '%automation_enabled%'
              and pg_get_constraintdef(oid) not like '%ANY%' loop
    execute format('alter table public.whatsapp_connections drop constraint %I', c.conname);
  end loop;
end;
$$;
update public.whatsapp_connections set provider = 'baileys', automation_enabled = false
 where id = 'c9c9c9c9-1900-4000-8000-00000000000a';
set local role helixa_worker;
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000a', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o8', 'confirmed'), 'Confirmed.')),
  'skipped:AUTOMATION_OFF', 'not over Baileys while automation is off');
reset role;
update public.whatsapp_connections set provider = 'cloud_api' where id = 'c9c9c9c9-1900-4000-8000-00000000000a';

-- Switched off after it was queued.
update public.stores set customer_order_messages_enabled = false where tenant_id = 'b9b9b9b9-1900-4000-8000-00000000000a';
set local role helixa_worker;
select set_config('app.tenant_id', 'b9b9b9b9-1900-4000-8000-00000000000a', true);
select is((select outcome from app.claim_order_message(pg_temp.queued('test.o6', 'confirmed'), 'Confirmed.')),
  'skipped:DISABLED', 'not after the owner switched updates off');
reset role;
update public.stores set customer_order_messages_enabled = true where tenant_id = 'b9b9b9b9-1900-4000-8000-00000000000a';

select is((select count(*) from public.messages where purpose = 'order_update'), 2::bigint,
  'none of the skipped updates created a message');
select is((select count(*) from public.order_customer_messages where state = 'skipped' and message_id is not null),
  0::bigint, 'and none is linked to one');

---------------------------------------------------------------------------
-- The customer's own step is not announced back; the sweeper drops old ones
---------------------------------------------------------------------------
insert into public.order_status_history (tenant_id, order_id, from_status, to_status, actor_type)
values ('b9b9b9b9-1900-4000-8000-00000000000a', current_setting('test.o0')::uuid, 'confirmed', 'cancelled', 'customer');
select is((select count(*) from public.order_customer_messages where order_id = current_setting('test.o0')::uuid),
  0::bigint, 'a step taken by the customer is not announced to them');

set local role helixa_worker;
select results_eq(
  $$ select message_ref from app.order_messages_due() $$,
  $$ select pg_temp.queued('test.o7', 'confirmed') $$,
  'the sweeper lists what is still waiting');
reset role;
update public.order_customer_messages set created_at = now() - interval '2 hours'
 where id = pg_temp.queued('test.o7', 'confirmed');
set local role helixa_worker;
select is((select count(*) from app.order_messages_due()), 0::bigint, 'an update that waited too long is not listed');
reset role;
select is(pg_temp.state_of('test.o7', 'confirmed'), 'skipped:STALE', 'it is dropped instead of being sent late');

---------------------------------------------------------------------------
-- Reading
---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000002');
select ok((select count(*) from public.order_customer_messages) > 0, 'a member can see what happened to each update');
select pg_temp.as_user('a9a9a9a9-1900-4000-8000-000000000003');
select is((select count(*) from public.order_customer_messages), 0::bigint, 'another workspace sees none');
reset role;
select is((select count(*) from public.audit_logs where tenant_id = 'b9b9b9b9-1900-4000-8000-00000000000a'
           and action = 'store.customer_order_messages'), 1::bigint, 'switching it on is audited');

select * from finish();
rollback;
