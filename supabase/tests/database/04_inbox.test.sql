-- Phase 4: inbox RPCs (assignment, status, take over / resume AI, notes, read),
-- search isolation, and the AI-vs-human version guard.
-- Tenant I: owner …01, supervisor …02, agent A …03, agent B …04, viewer …05. Tenant J: owner …09.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a4a4a4a4-0000-4000-8000-000000000001', 'i-owner@inbox.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-0000-4000-8000-000000000002', 'i-super@inbox.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-0000-4000-8000-000000000003', 'i-agent-a@inbox.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-0000-4000-8000-000000000004', 'i-agent-b@inbox.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-0000-4000-8000-000000000005', 'i-viewer@inbox.test', now(), 'authenticated', 'authenticated'),
  ('a4a4a4a4-0000-4000-8000-000000000009', 'j-owner@inbox.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b4b4b4b4-0000-4000-8000-000000000001', 'inbox-tenant-i', 'Tenant I'),
  ('b4b4b4b4-0000-4000-8000-000000000002', 'inbox-tenant-j', 'Tenant J');
insert into public.tenant_settings (tenant_id) values
  ('b4b4b4b4-0000-4000-8000-000000000001'), ('b4b4b4b4-0000-4000-8000-000000000002');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b4b4b4b4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000001', 'owner'),
  ('b4b4b4b4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000002', 'supervisor'),
  ('b4b4b4b4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000003', 'agent'),
  ('b4b4b4b4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000004', 'agent'),
  ('b4b4b4b4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000005', 'viewer'),
  ('b4b4b4b4-0000-4000-8000-000000000002', 'a4a4a4a4-0000-4000-8000-000000000009', 'owner');

insert into public.whatsapp_connections (id, tenant_id, status, messaging_account_id, phone_number_id, subscribed_at)
values ('c4c4c4c4-0000-4000-8000-000000000001', 'b4b4b4b4-0000-4000-8000-000000000001', 'connected', '400', '40001', now()),
       ('c4c4c4c4-0000-4000-8000-000000000002', 'b4b4b4b4-0000-4000-8000-000000000002', 'connected', '401', '40101', now());
insert into public.contacts (id, tenant_id, wa_id, profile_name, source) values
  ('d4d4d4d4-0000-4000-8000-000000000001', 'b4b4b4b4-0000-4000-8000-000000000001', '94770000041', 'Kamal Silva', 'inbound'),
  ('d4d4d4d4-0000-4000-8000-000000000002', 'b4b4b4b4-0000-4000-8000-000000000002', '94770000042', 'Kamal Jayasuriya', 'inbound');
insert into public.conversations (id, tenant_id, connection_id, contact_id, last_inbound_at, unread_count) values
  ('e4e4e4e4-0000-4000-8000-000000000001', 'b4b4b4b4-0000-4000-8000-000000000001',
   'c4c4c4c4-0000-4000-8000-000000000001', 'd4d4d4d4-0000-4000-8000-000000000001', now(), 3),
  ('e4e4e4e4-0000-4000-8000-000000000002', 'b4b4b4b4-0000-4000-8000-000000000002',
   'c4c4c4c4-0000-4000-8000-000000000002', 'd4d4d4d4-0000-4000-8000-000000000002', now(), 1);
insert into public.messages (tenant_id, conversation_id, direction, source, body, status) values
  ('b4b4b4b4-0000-4000-8000-000000000001', 'e4e4e4e4-0000-4000-8000-000000000001', 'inbound', 'customer', 'Do you have rice cookers?', 'received'),
  ('b4b4b4b4-0000-4000-8000-000000000002', 'e4e4e4e4-0000-4000-8000-000000000002', 'inbound', 'customer', 'Do you have rice cookers?', 'received');

set local role authenticated;

---------------------------------------------------------------------------
-- Reading and search
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000005","role":"authenticated"}', true);
select is((select count(*)::int from public.conversations), 1, 'viewer sees only their tenant''s conversations');
select is(
  (select array_agg(x) from public.search_conversations('b4b4b4b4-0000-4000-8000-000000000001', 'rice') x),
  array['e4e4e4e4-0000-4000-8000-000000000001'::uuid], 'message text search finds the conversation');
select is(
  (select count(*)::int from public.search_conversations('b4b4b4b4-0000-4000-8000-000000000002', 'rice')),
  0, 'search cannot reach another tenant even with its id');
select is(
  (select count(*)::int from public.search_conversations('b4b4b4b4-0000-4000-8000-000000000001', 'kamal')),
  1, 'contact name search works');
select is(
  (select count(*)::int from public.search_conversations('b4b4b4b4-0000-4000-8000-000000000001', '%')),
  0, 'LIKE wildcards are escaped and one-character queries are ignored');
select is(
  (select count(*)::int from public.search_conversations('b4b4b4b4-0000-4000-8000-000000000001', '%%')),
  0, 'escaped wildcards match literally');

select throws_ok($$ insert into public.internal_notes (tenant_id, conversation_id, body)
                    values ('b4b4b4b4-0000-4000-8000-000000000001', 'e4e4e4e4-0000-4000-8000-000000000001', 'x') $$,
  '42501', null, 'users cannot write notes directly');
select throws_ok($$ update public.conversations set control_mode = 'human' $$,
  '42501', null, 'users cannot change control mode directly');

-- Viewers can read but not act.
select throws_ok($$ select public.take_over_conversation('e4e4e4e4-0000-4000-8000-000000000001') $$,
  'HX003', null, 'viewer cannot take over');
select throws_ok($$ select public.add_internal_note('e4e4e4e4-0000-4000-8000-000000000001', 'hi') $$,
  'HX003', null, 'viewer cannot add notes');
select lives_ok($$ select public.mark_conversation_read('e4e4e4e4-0000-4000-8000-000000000001') $$,
  'viewer can mark a conversation read');
select is((select unread_count from public.conversations where id = 'e4e4e4e4-0000-4000-8000-000000000001'), 0,
  'unread count is cleared');

-- Another tenant's owner gets nothing.
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000009","role":"authenticated"}', true);
select throws_ok($$ select public.take_over_conversation('e4e4e4e4-0000-4000-8000-000000000001') $$,
  'HX003', null, 'other tenant cannot take over');
select throws_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000009') $$,
  'HX003', null, 'other tenant cannot assign');
select throws_ok($$ select public.add_internal_note('e4e4e4e4-0000-4000-8000-000000000001', 'x') $$,
  'HX003', null, 'other tenant cannot add notes');
select throws_ok($$ select public.mark_conversation_read('e4e4e4e4-0000-4000-8000-000000000001') $$,
  'HX003', null, 'other tenant cannot mark read');
select throws_ok($$ select public.set_conversation_status('e4e4e4e4-0000-4000-8000-000000000001', 'resolved') $$,
  'HX003', null, 'other tenant cannot change status');

---------------------------------------------------------------------------
-- Assignment
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000004') $$,
  'HX003', null, 'agent cannot assign someone else');
select lives_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000003') $$,
  'agent can claim an unassigned conversation');
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000004","role":"authenticated"}', true);
select throws_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000004') $$,
  'HX003', null, 'agent cannot take a conversation assigned to someone else');
select throws_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', null) $$,
  'HX003', null, 'agent cannot release someone else''s conversation');

select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000005') $$,
  'HX007', null, 'viewers cannot be assigned');
select throws_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000009') $$,
  'HX007', null, 'members of other tenants cannot be assigned');
select lives_ok($$ select public.assign_conversation('e4e4e4e4-0000-4000-8000-000000000001', 'a4a4a4a4-0000-4000-8000-000000000004') $$,
  'supervisor can reassign');
select is((select assigned_user_id from public.conversations where id = 'e4e4e4e4-0000-4000-8000-000000000001'),
  'a4a4a4a4-0000-4000-8000-000000000004'::uuid, 'assignment stored');
select is((select count(*)::int from public.conversation_events
           where conversation_id = 'e4e4e4e4-0000-4000-8000-000000000001' and kind = 'assigned'), 2,
  'each assignment is in the conversation trail');
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.audit_logs
           where tenant_id = 'b4b4b4b4-0000-4000-8000-000000000001' and action = 'conversation.assigned'), 2,
  'each assignment is audited');
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000002","role":"authenticated"}', true);

---------------------------------------------------------------------------
-- Take over / resume AI and the version guard
---------------------------------------------------------------------------
select is((select version from public.conversations where id = 'e4e4e4e4-0000-4000-8000-000000000001'), 0,
  'conversation starts at version 0 under AI control');

select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000003","role":"authenticated"}', true);
select is(public.take_over_conversation('e4e4e4e4-0000-4000-8000-000000000001'), 1, 'take over bumps the version');
select is((select control_mode from public.conversations where id = 'e4e4e4e4-0000-4000-8000-000000000001'), 'human',
  'conversation is under human control');
select is(public.take_over_conversation('e4e4e4e4-0000-4000-8000-000000000001'), 1, 'taking over twice is a no-op');
select throws_ok($$ select public.resume_ai('e4e4e4e4-0000-4000-8000-000000000001') $$,
  'HX003', null, 'agents cannot resume the AI');

select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is(public.resume_ai('e4e4e4e4-0000-4000-8000-000000000001'), 2, 'supervisor resumes the AI; version bumps again');
select is((select array_agg(kind order by created_at) from public.conversation_events
           where conversation_id = 'e4e4e4e4-0000-4000-8000-000000000001' and kind in ('taken_over', 'ai_resumed')),
  array['taken_over', 'ai_resumed'], 'handover trail is recorded in order');
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select count(*)::int from public.audit_logs where tenant_id = 'b4b4b4b4-0000-4000-8000-000000000001'
           and action in ('conversation.taken_over', 'conversation.ai_resumed')), 2, 'handovers are audited');
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000002","role":"authenticated"}', true);

-- Worker: an AI reply generated for an old version is discarded.
reset role;
grant usage on schema extensions to helixa_worker;
set local role helixa_worker;
select set_config('app.tenant_id', 'b4b4b4b4-0000-4000-8000-000000000001', true);
select is(app.ai_begin_reply('e4e4e4e4-0000-4000-8000-000000000001', 1, 'stale'), null,
  'AI reply for an outdated version is rejected');
select isnt(app.ai_begin_reply('e4e4e4e4-0000-4000-8000-000000000001', 2, 'Yes, we do!'), null,
  'AI reply for the current version is accepted');
select is((select conversation_version from public.messages where source = 'ai' and body = 'Yes, we do!'), 2,
  'AI message records the version it was generated for');
select set_config('app.tenant_id', 'b4b4b4b4-0000-4000-8000-000000000002', true);
select is(app.ai_begin_reply('e4e4e4e4-0000-4000-8000-000000000001', 2, 'cross'), null,
  'worker bound to another tenant cannot create replies here');

-- An agent replying hands over (event) and claims nothing else.
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000004","role":"authenticated"}', true);
select isnt(public.send_text_message('e4e4e4e4-0000-4000-8000-000000000001', 'A colleague will help you.'), null,
  'agent replies');
select is((select control_mode || ':' || version from public.conversations where id = 'e4e4e4e4-0000-4000-8000-000000000001'),
  'human:3', 'agent reply switches to human control and bumps the version');
select is((select count(*)::int from public.conversation_events
           where conversation_id = 'e4e4e4e4-0000-4000-8000-000000000001' and kind = 'handover_agent_reply'), 1,
  'agent-reply handover is recorded');

---------------------------------------------------------------------------
-- Status and notes
---------------------------------------------------------------------------
select throws_ok($$ select public.set_conversation_status('e4e4e4e4-0000-4000-8000-000000000001', 'closed') $$,
  '22023', null, 'unknown statuses are rejected');
select lives_ok($$ select public.set_conversation_status('e4e4e4e4-0000-4000-8000-000000000001', 'resolved') $$,
  'agent resolves');
select ok((select resolved_at is not null from public.conversations where id = 'e4e4e4e4-0000-4000-8000-000000000001'),
  'resolved time is stored');
select throws_ok($$ select public.add_internal_note('e4e4e4e4-0000-4000-8000-000000000001', '   ') $$,
  '22023', null, 'empty notes are rejected');
select isnt(public.add_internal_note('e4e4e4e4-0000-4000-8000-000000000001', 'Customer prefers Sinhala.'), null,
  'agent adds a note');
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is((select metadata ? 'body' from public.audit_logs where action = 'conversation.note_added'
           and tenant_id = 'b4b4b4b4-0000-4000-8000-000000000001'), false, 'note text is not copied into the audit log');
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000004","role":"authenticated"}', true);

select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000009","role":"authenticated"}', true);
select is((select count(*)::int from public.internal_notes), 0, 'other tenants cannot read notes');
select is((select count(*)::int from public.conversation_events), 0, 'other tenants cannot read the trail');

-- Suspended workspaces cannot act.
reset role;
update public.tenants set status = 'suspended' where id = 'b4b4b4b4-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a4a4a4a4-0000-4000-8000-000000000001","role":"authenticated"}', true);
select throws_ok($$ select public.take_over_conversation('e4e4e4e4-0000-4000-8000-000000000001') $$,
  'HX011', null, 'suspended workspace cannot take over');

select * from finish();
rollback;
