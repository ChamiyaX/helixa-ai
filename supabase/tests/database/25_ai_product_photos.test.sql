-- Product photos sent by the assistant: an image message can only point at a
-- JPEG/PNG picture of the sending workspace's own active product, and only the
-- worker can attach one, to its own pending reply.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into public.tenants (id, slug, name) values
  ('b7b7b7b7-2500-4000-8000-00000000000a', 'pho-tenant-a', 'Photo A'),
  ('b7b7b7b7-2500-4000-8000-00000000000b', 'pho-tenant-b', 'Photo B');
insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at) values
  ('c7c7c7c7-2500-4000-8000-00000000000a', 'b7b7b7b7-2500-4000-8000-00000000000a', 'connected', '2500', '250001', now()),
  ('c7c7c7c7-2500-4000-8000-00000000000b', 'b7b7b7b7-2500-4000-8000-00000000000b', 'connected', '2501', '250101', now());
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d7d7d7d7-2500-4000-8000-00000000000a', 'b7b7b7b7-2500-4000-8000-00000000000a', '94775552501', 'Nimal', 'inbound'),
  ('d7d7d7d7-2500-4000-8000-00000000000b', 'b7b7b7b7-2500-4000-8000-00000000000b', '94775552502', 'Kamal', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at) values
  ('e7e7e7e7-2500-4000-8000-00000000000a', 'b7b7b7b7-2500-4000-8000-00000000000a',
   'c7c7c7c7-2500-4000-8000-00000000000a', 'd7d7d7d7-2500-4000-8000-00000000000a', now()),
  ('e7e7e7e7-2500-4000-8000-00000000000b', 'b7b7b7b7-2500-4000-8000-00000000000b',
   'c7c7c7c7-2500-4000-8000-00000000000b', 'd7d7d7d7-2500-4000-8000-00000000000b', now());
insert into public.products (id, tenant_id, name, price, status) values
  ('a7a7a7a7-2500-4000-8000-000000000001', 'b7b7b7b7-2500-4000-8000-00000000000a', 'Mug', 800, 'active'),
  ('a7a7a7a7-2500-4000-8000-000000000002', 'b7b7b7b7-2500-4000-8000-00000000000a', 'Draft thing', 5, 'draft'),
  ('a7a7a7a7-2500-4000-8000-000000000003', 'b7b7b7b7-2500-4000-8000-00000000000a', 'WebP only', 5, 'active'),
  ('a7a7a7a7-2500-4000-8000-000000000004', 'b7b7b7b7-2500-4000-8000-00000000000b', 'Other mug', 9, 'active');
insert into public.product_images (tenant_id, product_id, storage_path, position) values
  ('b7b7b7b7-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001',
   'b7b7b7b7-2500-4000-8000-00000000000a/a7a7a7a7-2500-4000-8000-000000000001/f7f7f7f7-2500-4000-8000-000000000001.webp', 0),
  ('b7b7b7b7-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001',
   'b7b7b7b7-2500-4000-8000-00000000000a/a7a7a7a7-2500-4000-8000-000000000001/f7f7f7f7-2500-4000-8000-000000000002.jpg', 1),
  ('b7b7b7b7-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001',
   'b7b7b7b7-2500-4000-8000-00000000000a/a7a7a7a7-2500-4000-8000-000000000001/f7f7f7f7-2500-4000-8000-000000000003.png', 2),
  ('b7b7b7b7-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000002',
   'b7b7b7b7-2500-4000-8000-00000000000a/a7a7a7a7-2500-4000-8000-000000000002/f7f7f7f7-2500-4000-8000-000000000004.jpg', 0),
  ('b7b7b7b7-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000003',
   'b7b7b7b7-2500-4000-8000-00000000000a/a7a7a7a7-2500-4000-8000-000000000003/f7f7f7f7-2500-4000-8000-000000000005.webp', 0),
  ('b7b7b7b7-2500-4000-8000-00000000000b', 'a7a7a7a7-2500-4000-8000-000000000004',
   'b7b7b7b7-2500-4000-8000-00000000000b/a7a7a7a7-2500-4000-8000-000000000004/f7f7f7f7-2500-4000-8000-000000000006.jpg', 0);
-- The assistant's pending reply in each workspace, and one already sent.
insert into public.messages (id, tenant_id, conversation_id, direction, source, type, body, status, conversation_version) values
  ('f1f1f1f1-2500-4000-8000-00000000000a', 'b7b7b7b7-2500-4000-8000-00000000000a',
   'e7e7e7e7-2500-4000-8000-00000000000a', 'outbound', 'ai', 'text', 'Here is the photo.', 'pending', 1),
  ('f1f1f1f1-2500-4000-8000-00000000000c', 'b7b7b7b7-2500-4000-8000-00000000000a',
   'e7e7e7e7-2500-4000-8000-00000000000a', 'outbound', 'ai', 'text', 'Earlier.', 'sent', 1),
  ('f1f1f1f1-2500-4000-8000-00000000000b', 'b7b7b7b7-2500-4000-8000-00000000000b',
   'e7e7e7e7-2500-4000-8000-00000000000b', 'outbound', 'ai', 'text', 'Hello.', 'pending', 1);

select has_column('public', 'messages', 'media', 'messages can carry a stored picture');
select col_is_null('public', 'messages', 'media', 'ordinary messages have none');
select ok(not has_function_privilege('anon', 'app.ai_attach_photo(uuid, uuid, text)', 'execute'),
          'visitors cannot attach a photo');
select ok(not has_function_privilege('authenticated', 'app.ai_attach_photo(uuid, uuid, text)', 'execute'),
          'members cannot attach a photo');
select ok(has_function_privilege('helixa_worker', 'app.ai_attach_photo(uuid, uuid, text)', 'execute'),
          'the worker can attach a photo');

-- What a message's media may be.
select throws_ok($$ update public.messages set media = '{"bucket":"product-images","path":"x"}'
                     where id = 'f1f1f1f1-2500-4000-8000-00000000000a' $$,
  '23514', null, 'a text message cannot carry a picture');
select throws_ok($$ insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, conversation_version, media)
  values ('b7b7b7b7-2500-4000-8000-00000000000a', 'e7e7e7e7-2500-4000-8000-00000000000a', 'outbound', 'ai',
          'image', 'x', 'pending', 1,
          '{"bucket":"product-images","path":"https://evil.example/a.jpg"}') $$,
  '23514', null, 'media is never a link');
select throws_ok($$ insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, conversation_version, media)
  values ('b7b7b7b7-2500-4000-8000-00000000000a', 'e7e7e7e7-2500-4000-8000-00000000000a', 'outbound', 'ai',
          'image', 'x', 'pending', 1,
          '{"bucket":"product-images","path":"b7b7b7b7-2500-4000-8000-00000000000b/a7a7a7a7-2500-4000-8000-000000000004/f7f7f7f7-2500-4000-8000-000000000006.jpg"}') $$,
  '23514', null, 'media cannot point into another workspace''s folder');
select throws_ok($$ insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, conversation_version, media)
  values ('b7b7b7b7-2500-4000-8000-00000000000a', 'e7e7e7e7-2500-4000-8000-00000000000a', 'outbound', 'ai',
          'image', 'x', 'pending', 1,
          '{"bucket":"knowledge","path":"b7b7b7b7-2500-4000-8000-00000000000a/a7a7a7a7-2500-4000-8000-000000000001/f7f7f7f7-2500-4000-8000-000000000002.jpg"}') $$,
  '23514', null, 'media comes only from the product picture bucket');

-- As the worker, bound to workspace A.
set local role helixa_worker;
select set_config('app.tenant_id', 'b7b7b7b7-2500-4000-8000-00000000000a', true);

select is(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000002', 'x'),
          null, 'a product that is not active has no photo to send');
select is(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000003', 'x'),
          null, 'a product with only WebP pictures has no photo to send');
select is(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000004', 'x'),
          null, 'another workspace''s product cannot be attached');
select is(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000b', 'a7a7a7a7-2500-4000-8000-000000000004', 'x'),
          null, 'another workspace''s reply cannot be given a photo');
select is(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000c', 'a7a7a7a7-2500-4000-8000-000000000001', 'x'),
          null, 'a reply that already went out gets no photo');
select is(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001', '  '),
          null, 'a photo is never sent without its details');
select is((select count(*) from public.messages where type = 'image'), 0::bigint, 'nothing was created so far');

select isnt(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001',
                                E'*Mug*\nPrice: LKR 800.00'),
            null, 'the product''s photo is attached to the pending reply');
select results_eq(
  $$ select type, source, status, body, conversation_version, media ->> 'path', media ->> 'product_id',
            occurred_at > (select occurred_at from public.messages where id = 'f1f1f1f1-2500-4000-8000-00000000000a')
       from public.messages where type = 'image' $$,
  $$ values ('image', 'ai', 'pending', E'*Mug*\nPrice: LKR 800.00', 1,
             'b7b7b7b7-2500-4000-8000-00000000000a/a7a7a7a7-2500-4000-8000-000000000001/f7f7f7f7-2500-4000-8000-000000000002.jpg',
             'a7a7a7a7-2500-4000-8000-000000000001', true) $$,
  'it is the first JPEG/PNG picture, with the caption, at the reply''s version, after the reply');
select is((select last_message_preview from public.conversations where id = 'e7e7e7e7-2500-4000-8000-00000000000a'),
          E'[Photo] *Mug*\nPrice: LKR 800.00', 'the inbox preview says a photo was sent');

select isnt(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001', 'two'), null, 'a second photo');
select isnt(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001', 'three'), null, 'a third photo');
select is(app.ai_attach_photo('f1f1f1f1-2500-4000-8000-00000000000a', 'a7a7a7a7-2500-4000-8000-000000000001', 'four'),
          null, 'at most three photos follow one reply');

select set_config('app.tenant_id', 'b7b7b7b7-2500-4000-8000-00000000000b', true);
select is((select count(*) from public.messages where type = 'image'), 0::bigint,
          'the other workspace''s worker sees none of these photos');
reset role;

select * from finish();
rollback;
