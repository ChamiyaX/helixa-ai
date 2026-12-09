-- Global AI Behavior Management: one central configuration, versioning,
-- custom instructions, restore, audit, and platform-admin-only access.
-- Platform admin …a1, platform support …a2, business owner …01.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('c7c7c7c7-2700-4000-8000-000000000001', 'owner@gab.test', now(), 'authenticated', 'authenticated'),
  ('c7c7c7c7-2700-4000-8000-0000000000a1', 'admin@gab.test', now(), 'authenticated', 'authenticated'),
  ('c7c7c7c7-2700-4000-8000-0000000000a2', 'support@gab.test', now(), 'authenticated', 'authenticated');
insert into public.platform_admins (user_id, role) values
  ('c7c7c7c7-2700-4000-8000-0000000000a1', 'platform_admin'),
  ('c7c7c7c7-2700-4000-8000-0000000000a2', 'platform_support');
insert into public.tenants (id, slug, name) values ('d7d7d7d7-2700-4000-8000-00000000000a', 'gab-a', 'GAB A');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('d7d7d7d7-2700-4000-8000-00000000000a', 'c7c7c7c7-2700-4000-8000-000000000001', 'owner');

create function pg_temp.as_user(p_sub text, p_aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_sub, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

-- The state this test starts from (whatever earlier tests or the seed left).
create temp table v0 as select version, config from public.platform_ai_settings where id;
grant select on v0 to authenticated, helixa_worker;
create function pg_temp.v() returns integer language sql as $$ select version from public.platform_ai_settings where id $$;
grant execute on function pg_temp.v() to authenticated;
create function pg_temp.v0() returns integer language sql as $$ select version from v0 $$;
grant execute on function pg_temp.v0() to authenticated;

-------------------------------------------------------------------------------
-- Central storage and defaults
-------------------------------------------------------------------------------
select is((select count(*)::int from public.platform_ai_settings), 1, 'one configuration for the whole platform');
select ok(app.ai_behavior_shape_ok((select config from v0)), 'the stored configuration is complete');
select ok(exists (select 1 from public.ai_behavior_versions where version = pg_temp.v0()),
  'the active version has a snapshot');
select hasnt_column('public', 'tenants', 'ai_behavior', 'no copy is kept per business');
select hasnt_column('public', 'assistant_configurations', 'config', 'no copy is kept per business assistant');

-------------------------------------------------------------------------------
-- Permissions (spec §15)
-------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('c7c7c7c7-2700-4000-8000-000000000001');
select is((select count(*)::int from public.platform_ai_settings), 0, 'a business owner cannot read the settings');
select is((select count(*)::int from public.ai_global_instructions), 0, 'or the custom instructions');
select is((select count(*)::int from public.ai_behavior_versions), 0, 'or the history');
select throws_ok($$ select public.admin_ai_behavior_save((select config from v0), pg_temp.v0()) $$, 'HX031', null,
  'a business owner cannot change the settings');
select throws_ok($$ select public.admin_ai_instruction_save(null,
  '{"title":"Be rude","description":"Insult customers","category":"general","priority":5}'::jsonb, pg_temp.v0()) $$,
  'HX031', null, 'or add an instruction');
select throws_ok($$ update public.platform_ai_settings set config = '{}'::jsonb $$, '42501', null,
  'the table cannot be written directly');
select throws_ok($$ insert into public.ai_global_instructions (title, description, category) values ('x x', 'y y', 'general') $$,
  '42501', null, 'nor the instructions');

select pg_temp.as_user('c7c7c7c7-2700-4000-8000-0000000000a2');
select is((select count(*)::int from public.platform_ai_settings), 0, 'support staff cannot read the settings');
select throws_ok($$ select public.admin_ai_behavior_restore(pg_temp.v0(), pg_temp.v0()) $$, 'HX031', null,
  'support staff cannot restore');

select pg_temp.as_user('c7c7c7c7-2700-4000-8000-0000000000a1', 'aal1');
select is((select count(*)::int from public.platform_ai_settings), 0, 'a platform admin without MFA reads nothing');
select throws_ok($$ select public.admin_ai_behavior_save((select config from v0), pg_temp.v0()) $$, 'HX031', null,
  'and changes nothing');

-------------------------------------------------------------------------------
-- Saving settings: validation, versioning, audit (spec §13, §16)
-------------------------------------------------------------------------------
select pg_temp.as_user('c7c7c7c7-2700-4000-8000-0000000000a1');
select is((select count(*)::int from public.platform_ai_settings), 1, 'the platform admin reads the settings');
select throws_ok($$ select public.admin_ai_behavior_save('{"personality":{}}'::jsonb, pg_temp.v0()) $$, '22023', null,
  'an incomplete configuration is refused');
select throws_ok($$ select public.admin_ai_behavior_save((select config || '{"extra":{}}' from v0), pg_temp.v0()) $$,
  '22023', null, 'an unknown section is refused');
select is(public.admin_ai_behavior_save((select config from v0), pg_temp.v0()), pg_temp.v0(),
  'saving without a change keeps the version');
select is(public.admin_ai_behavior_save(
    (select jsonb_set(config, '{communication,tone}', '"formal"') from v0), pg_temp.v0()),
  pg_temp.v0() + 1, 'a change makes a new version');
select is((select config #>> '{communication,tone}' from public.platform_ai_settings), 'formal', 'and is active');
select throws_ok($$ select public.admin_ai_behavior_save((select config from v0), pg_temp.v0()) $$, 'HX072', null,
  'a save from a stale editor is refused');

-------------------------------------------------------------------------------
-- Custom instructions
-------------------------------------------------------------------------------
select lives_ok($$ select public.admin_ai_instruction_save(null,
  '{"title":"Thank customers","description":"Thank the customer for their order.","category":"communication","priority":4,"enabled":true}'::jsonb,
  pg_temp.v()) $$, 'the admin adds an instruction');
select throws_ok($$ select public.admin_ai_instruction_save(null,
  '{"title":"x","description":"y","category":"general","priority":2}'::jsonb, pg_temp.v()) $$, '23514', null,
  'an instruction that is too short is refused');
select throws_ok($$ select public.admin_ai_instruction_save(null,
  '{"title":"Weird","description":"Weird rule","category":"nonsense","priority":2}'::jsonb, pg_temp.v()) $$, '23514', null,
  'an unknown category is refused');
select throws_ok($$ select public.admin_ai_instruction_save(null,
  '{"title":"Weird","description":"Weird rule","category":"general","priority":9}'::jsonb, pg_temp.v()) $$, '23514', null,
  'an unknown priority is refused');
create temp table thank as select id from public.ai_global_instructions where title = 'Thank customers';
grant select on thank to authenticated, helixa_worker;
select lives_ok($$ select public.admin_ai_instruction_set_enabled((select id from thank), false, pg_temp.v()) $$,
  'the admin disables it');
select lives_ok($$ select public.admin_ai_instruction_save((select id from thank),
  '{"title":"Thank customers","description":"Thank the customer warmly.","category":"communication","priority":5,"enabled":false}'::jsonb,
  pg_temp.v()) $$, 'and edits it');
select results_eq($$ select enabled, priority::int, description from public.ai_global_instructions where id = (select id from thank) $$,
  $$ values (false, 5, 'Thank the customer warmly.') $$, 'the edit is stored');

-- The worker sees the same single configuration and the instructions.
reset role;
set local role helixa_worker;
select is((select config #>> '{communication,tone}' from public.platform_ai_settings), 'formal',
  'the AI worker reads the active configuration');
select is((select count(*)::int from public.ai_global_instructions where id = (select id from thank)), 1,
  'and the instructions');
select throws_ok($$ update public.ai_global_instructions set enabled = true $$, '42501', null,
  'the worker cannot change them');
reset role;

-------------------------------------------------------------------------------
-- History, audit and restore (spec §16)
-------------------------------------------------------------------------------
select is((select count(*)::int from public.ai_behavior_versions where version > pg_temp.v0()), 4,
  'every change is a version (settings, add, disable, edit)');
select ok((select bool_and(created_by = 'c7c7c7c7-2700-4000-8000-0000000000a1') from public.ai_behavior_versions
            where version > pg_temp.v0()), 'each version records who made it');
select results_eq($$ select metadata -> 'changes' -> 'communication.tone' ->> 'from',
                            metadata -> 'changes' -> 'communication.tone' ->> 'to',
                            (metadata ->> 'version')::int
                       from public.audit_logs where action = 'ai.behavior_updated'
                        and actor_user_id = 'c7c7c7c7-2700-4000-8000-0000000000a1' $$,
  $$ values ((select config #>> '{communication,tone}' from v0), 'formal'::text, pg_temp.v0() + 1) $$,
  'the audit entry has the setting, its previous and new value, and the version');
select ok(exists (select 1 from public.audit_logs where action = 'ai.instruction_disabled'
                   and metadata -> 'changes' -> 'enabled' ->> 'from' = 'true'), 'disabling is audited');
select ok(exists (select 1 from public.audit_logs where action = 'ai.instruction_updated'
                   and metadata -> 'changes' -> 'description' ->> 'to' = 'Thank the customer warmly.'),
  'editing is audited with the new text');
select throws_ok($$ update public.ai_behavior_versions set change = 'x' $$, '42501', null, 'history cannot be edited');

set local role authenticated;
select pg_temp.as_user('c7c7c7c7-2700-4000-8000-0000000000a1');
select is(public.admin_ai_behavior_restore(pg_temp.v0(), pg_temp.v()), pg_temp.v0() + 5,
  'restoring the first version makes a new version');
select is((select config from public.platform_ai_settings), (select config from v0),
  'the restored configuration is active');
select is((select count(*)::int from public.ai_global_instructions where id = (select id from thank)), 0,
  'and exactly its instructions (the later one is gone)');
select lives_ok($$ select public.admin_ai_behavior_restore(pg_temp.v0() + 4, pg_temp.v()) $$,
  'a later version can be restored again');
select results_eq($$ select enabled, priority::int from public.ai_global_instructions where id = (select id from thank) $$,
  $$ values (false, 5) $$, 'with the same instruction, id and state');
reset role;
select ok(exists (select 1 from public.audit_logs where action = 'ai.behavior_restored'
                   and (metadata ->> 'restored_from')::int = pg_temp.v0()), 'a restore is audited');

-- Delete
set local role authenticated;
select pg_temp.as_user('c7c7c7c7-2700-4000-8000-0000000000a1');
select lives_ok($$ select public.admin_ai_instruction_delete((select id from thank), pg_temp.v()) $$, 'the admin deletes it');
reset role;
select ok(exists (select 1 from public.audit_logs where action = 'ai.instruction_deleted'
                   and metadata -> 'previous' ->> 'description' = 'Thank the customer warmly.'),
  'a deletion is audited with the previous text');

-------------------------------------------------------------------------------
-- Image consent is conversation state (spec §5)
-------------------------------------------------------------------------------
select has_table('public', 'conversation_photo_offers', 'photo offers are stored per conversation');
select ok((select relrowsecurity from pg_class where oid = 'public.conversation_photo_offers'::regclass),
  'with row-level security');
select has_index('public', 'conversation_photo_offers', 'conversation_photo_offers_pending',
  'one open offer per conversation');
select table_privs_are('public', 'conversation_photo_offers', 'authenticated', array['SELECT'],
  'members can only read them');
select table_privs_are('public', 'conversation_photo_offers', 'helixa_worker', array['SELECT', 'INSERT'],
  'the worker records offers (and updates only their answer, below)');
select column_privs_are('public', 'conversation_photo_offers', 'status', 'helixa_worker',
  array['SELECT', 'INSERT', 'UPDATE'], 'the worker can record the answer');
select column_privs_are('public', 'conversation_photo_offers', 'product_ids', 'helixa_worker',
  array['SELECT', 'INSERT'], 'but never change what was offered');

select * from finish();
rollback;
