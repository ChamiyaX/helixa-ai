-- Phase 5: knowledge base — RPC permissions, storage upload policy, tenant-filtered
-- retrieval, re-index and delete cascade.
-- Tenant K: owner …01, supervisor …02, agent …03. Tenant L: owner …09.
begin;
-- These tests add several people to new (trial) workspaces: lift the trial seat limit here (rolled back with the test).
update public.plans set max_seats = null where id = 'trial';
create extension if not exists pgtap with schema extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, aud, role) values
  ('a5a5a5a5-0000-4000-8000-000000000001', 'k-owner@kb.test', now(), 'authenticated', 'authenticated'),
  ('a5a5a5a5-0000-4000-8000-000000000002', 'k-super@kb.test', now(), 'authenticated', 'authenticated'),
  ('a5a5a5a5-0000-4000-8000-000000000003', 'k-agent@kb.test', now(), 'authenticated', 'authenticated'),
  ('a5a5a5a5-0000-4000-8000-000000000009', 'l-owner@kb.test', now(), 'authenticated', 'authenticated');
insert into public.tenants (id, slug, name) values
  ('b5b5b5b5-0000-4000-8000-000000000001', 'kb-tenant-k', 'Tenant K'),
  ('b5b5b5b5-0000-4000-8000-000000000002', 'kb-tenant-l', 'Tenant L');
insert into public.tenant_settings (tenant_id) values
  ('b5b5b5b5-0000-4000-8000-000000000001'), ('b5b5b5b5-0000-4000-8000-000000000002');
insert into public.tenant_memberships (tenant_id, user_id, role) values
  ('b5b5b5b5-0000-4000-8000-000000000001', 'a5a5a5a5-0000-4000-8000-000000000001', 'owner'),
  ('b5b5b5b5-0000-4000-8000-000000000001', 'a5a5a5a5-0000-4000-8000-000000000002', 'supervisor'),
  ('b5b5b5b5-0000-4000-8000-000000000001', 'a5a5a5a5-0000-4000-8000-000000000003', 'agent'),
  ('b5b5b5b5-0000-4000-8000-000000000002', 'a5a5a5a5-0000-4000-8000-000000000009', 'owner');

-- A one-hot 1536-dimension vector (axis i), for predictable similarity.
create function pg_temp.axis(i integer) returns extensions.vector
language sql immutable as $$
  select (array_fill(0::real, array[i - 1]) || array[1::real] || array_fill(0::real, array[1536 - i]))::extensions.vector;
$$;
grant usage on schema extensions to authenticated;

-- An upload already in Storage for tenant K (owned by the supervisor) and one for L.
insert into storage.objects (bucket_id, name, owner_id) values
  ('knowledge', 'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000001.pdf',
   'a5a5a5a5-0000-4000-8000-000000000002'),
  ('knowledge', 'tenant/b5b5b5b5-0000-4000-8000-000000000002/uploads/f5f5f5f5-0000-4000-8000-000000000002.pdf',
   'a5a5a5a5-0000-4000-8000-000000000009');

select ok((select not public from storage.buckets where id = 'knowledge'), 'knowledge bucket is private');
select is(app.knowledge_object_tenant('tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000001.pdf'),
  'b5b5b5b5-0000-4000-8000-000000000001'::uuid, 'object path → tenant');
select is(app.knowledge_object_tenant('tenant/b5b5b5b5-0000-4000-8000-000000000001/../x.pdf'), null,
  'odd object paths map to no tenant');

set local role authenticated;

---------------------------------------------------------------------------
-- Permissions and validation
---------------------------------------------------------------------------
select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.create_faq_source('b5b5b5b5-0000-4000-8000-000000000001', 'Q?', 'A.') $$,
  'HX003', null, 'agents cannot manage knowledge');

select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000002","role":"authenticated"}', true);
select lives_ok($$ select public.create_faq_source('b5b5b5b5-0000-4000-8000-000000000001',
  'Do you deliver to Kandy?', 'Yes, Rs. 350, 2 working days.') $$, 'supervisors can add an FAQ');
select throws_ok($$ select public.create_faq_source('b5b5b5b5-0000-4000-8000-000000000001', '  ', 'A') $$,
  '22023', null, 'empty FAQ question is rejected');
select throws_ok($$ select public.create_faq_source('b5b5b5b5-0000-4000-8000-000000000002', 'Q?', 'A.') $$,
  'HX003', null, 'cannot add to another tenant');
select throws_ok($$ select public.create_url_source('b5b5b5b5-0000-4000-8000-000000000001', 'ftp://x.example', 5) $$,
  '22023', null, 'only http(s) website addresses');
select throws_ok($$ select public.create_url_source('b5b5b5b5-0000-4000-8000-000000000001', 'https://shop.example', 99) $$,
  '22023', null, 'page cap is 1–50');
select lives_ok($$ select public.create_url_source('b5b5b5b5-0000-4000-8000-000000000001', 'https://shop.example/', 10) $$,
  'a website can be added');
select throws_ok($$ select public.create_url_source('b5b5b5b5-0000-4000-8000-000000000001', 'https://shop.example/', 10) $$,
  'HX018', null, 'the same website cannot be added twice');

-- Files: the object must exist, belong to the caller and sit in this tenant's folder.
select throws_ok($$ select public.create_file_source('b5b5b5b5-0000-4000-8000-000000000001', 'Prices',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-0000000000ff.pdf',
  'prices.pdf', 'pdf', 1000, repeat('a', 64)) $$, '22023', null, 'a missing upload is rejected');
select throws_ok($$ select public.create_file_source('b5b5b5b5-0000-4000-8000-000000000001', 'Prices',
  'tenant/b5b5b5b5-0000-4000-8000-000000000002/uploads/f5f5f5f5-0000-4000-8000-000000000002.pdf',
  'prices.pdf', 'pdf', 1000, repeat('a', 64)) $$, '22023', null, 'another tenant''s upload cannot be claimed');
select lives_ok($$ select public.create_file_source('b5b5b5b5-0000-4000-8000-000000000001', 'Price list',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000001.pdf',
  'prices.pdf', 'pdf', 1000, repeat('a', 64)) $$, 'the caller''s own upload is registered');
select throws_ok($$ select public.create_file_source('b5b5b5b5-0000-4000-8000-000000000001', 'Again',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000001.pdf',
  'prices.pdf', 'pdf', 1000, repeat('a', 64)) $$, 'HX018', null, 'the same file cannot be added twice');

-- Storage upload policy.
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id) values ('knowledge',
  'tenant/b5b5b5b5-0000-4000-8000-000000000002/uploads/f5f5f5f5-0000-4000-8000-000000000003.pdf',
  'a5a5a5a5-0000-4000-8000-000000000002') $$, '42501', null, 'cannot upload into another tenant''s folder');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id) values ('knowledge',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/elsewhere.pdf', 'a5a5a5a5-0000-4000-8000-000000000002') $$,
  '42501', null, 'cannot upload outside the uploads folder');
select lives_ok($$ insert into storage.objects (bucket_id, name, owner_id) values ('knowledge',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000004.txt',
  'a5a5a5a5-0000-4000-8000-000000000002') $$, 'can upload into own tenant''s folder');
select is((select count(*)::int from storage.objects where bucket_id = 'knowledge'), 0,
  'users cannot list or read the knowledge bucket');

select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id) values ('knowledge',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000005.txt',
  'a5a5a5a5-0000-4000-8000-000000000003') $$, '42501', null, 'agents cannot upload knowledge files');

-- Reading.
select is((select count(*)::int from public.knowledge_sources), 3, 'members see their tenant''s sources');
select throws_ok($$ select file_path from public.knowledge_sources $$, '42501', null,
  'storage paths are not readable by users');
select throws_ok($$ select count(*) from public.knowledge_chunks $$, '42501', null, 'chunks are not readable by users');
select throws_ok($$ insert into public.knowledge_sources (tenant_id, type, title, faq_question, faq_answer)
  values ('b5b5b5b5-0000-4000-8000-000000000001', 'faq', 'x', 'x', 'x') $$, '42501', null,
  'users cannot write sources directly');

select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000009","role":"authenticated"}', true);
select is((select count(*)::int from public.knowledge_sources), 0, 'other tenants see nothing');
select lives_ok($$ select public.create_faq_source('b5b5b5b5-0000-4000-8000-000000000002',
  'Do you deliver to Kandy?', 'No, Colombo only.') $$, 'tenant L adds its own FAQ');

---------------------------------------------------------------------------
-- Worker: indexing and tenant-filtered retrieval
---------------------------------------------------------------------------
reset role;
create temp table ids as
  select s.id, s.tenant_id, s.type from public.knowledge_sources s
  where s.tenant_id in ('b5b5b5b5-0000-4000-8000-000000000001', 'b5b5b5b5-0000-4000-8000-000000000002');
grant select on ids to helixa_worker, authenticated;

set local role helixa_worker;
select set_config('app.tenant_id', 'b5b5b5b5-0000-4000-8000-000000000002', true);
insert into public.knowledge_documents (id, tenant_id, source_id, revision, ordinal, title)
  select 'd5d5d5d5-0000-4000-8000-000000000002', tenant_id, id, 1, 0, 'FAQ' from ids
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000002';
-- Tenant L's chunk is the closest possible match to the query below.
insert into public.knowledge_chunks (tenant_id, source_id, document_id, ordinal, content, tokens, embedding)
  select tenant_id, id, 'd5d5d5d5-0000-4000-8000-000000000002', 0, 'L: Colombo only', 5, pg_temp.axis(1) from ids
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000002';

select set_config('app.tenant_id', 'b5b5b5b5-0000-4000-8000-000000000001', true);
select is((select count(*)::int from public.knowledge_sources), 3, 'worker sees only the bound tenant''s sources');
insert into public.knowledge_documents (id, tenant_id, source_id, revision, ordinal, title)
  select 'd5d5d5d5-0000-4000-8000-000000000001', tenant_id, id, 1, 0, 'FAQ' from ids
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001' and type = 'faq';
insert into public.knowledge_chunks (tenant_id, source_id, document_id, ordinal, content, tokens, embedding)
  select tenant_id, id, 'd5d5d5d5-0000-4000-8000-000000000001', o, 'K chunk ' || o, 5, pg_temp.axis(o + 2)
  from ids, generate_series(0, 2) o
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001' and type = 'faq';
update public.knowledge_sources set status = 'ready', indexed_revision = revision, chunk_count = 3
  where type = 'faq';

select throws_ok($$ insert into public.knowledge_chunks (tenant_id, source_id, document_id, ordinal, content, tokens, embedding)
  select tenant_id, id, 'd5d5d5d5-0000-4000-8000-000000000002', 9, 'x', 1, pg_temp.axis(1) from ids
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000002' $$, '42501', null,
  'worker bound to K cannot write L''s chunks');

select is((select count(*)::int from app.match_knowledge_chunks(pg_temp.axis(1), 10)), 3,
  'retrieval returns only the bound tenant''s chunks');
select ok((select bool_and(content like 'K chunk%') from app.match_knowledge_chunks(pg_temp.axis(1), 10)),
  'tenant L''s closer chunk never appears');
select is((select content from app.match_knowledge_chunks(pg_temp.axis(3), 1)), 'K chunk 1',
  'nearest chunk ranks first');
select is((select count(*)::int from app.match_knowledge_chunks(pg_temp.axis(3), 10, 0.5)), 1,
  'minimum similarity filters weak matches');
select is((select count(*)::int from app.match_knowledge_chunks(pg_temp.axis(3), 10, 0,
  array[gen_random_uuid()])), 0, 'source filter applies');

select set_config('app.tenant_id', '', true);
select is((select count(*)::int from app.match_knowledge_chunks(pg_temp.axis(1), 10)), 0,
  'unbound worker retrieves nothing');

---------------------------------------------------------------------------
-- Re-index, FAQ edit and delete cascade
---------------------------------------------------------------------------
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000002","role":"authenticated"}', true);
select throws_ok(format($$ select public.reindex_knowledge_source(%L) $$,
  (select id from ids where type = 'url')), 'HX019', null, 'cannot re-index a source that is still queued');
select is(public.reindex_knowledge_source((select id from ids where type = 'faq'
  and tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001')), 2, 're-index bumps the revision');
select is((select status from public.knowledge_sources where id = (select id from ids where type = 'faq'
  and tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001')), 'queued', 're-index queues the source');
reset role;
select is((select count(*)::int from public.knowledge_chunks
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001'), 3, 'old chunks keep answering during a re-index');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000009","role":"authenticated"}', true);
select throws_ok(format($$ select public.delete_knowledge_source(%L) $$,
  (select id from ids where type = 'faq' and tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001')),
  'HX003', null, 'another tenant cannot delete a source');
select throws_ok(format($$ select public.update_faq_source(%L, 'x', 'y') $$,
  (select id from ids where type = 'faq' and tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001')),
  'HX003', null, 'another tenant cannot edit an FAQ');

select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000002","role":"authenticated"}', true);
select lives_ok(format($$ select public.update_faq_source(%L, 'Do you deliver to Kandy?', 'Yes, Rs. 400 now.') $$,
  (select id from ids where type = 'faq' and tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001')),
  'an FAQ can be edited');
reset role;
select is((select count(*)::int from public.knowledge_chunks
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001'), 0, 'editing an FAQ removes its outdated chunks at once');
select is((select revision from public.knowledge_sources where id = (select id from ids where type = 'faq'
  and tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001')), 3, 'editing bumps the revision');

-- Give tenant K's file source chunks, then delete it.
insert into public.knowledge_documents (id, tenant_id, source_id, revision, ordinal, title)
  select 'd5d5d5d5-0000-4000-8000-000000000003', tenant_id, id, 1, 0, 'Price list' from ids where type = 'file';
insert into public.knowledge_chunks (tenant_id, source_id, document_id, ordinal, content, tokens, embedding)
  select tenant_id, id, 'd5d5d5d5-0000-4000-8000-000000000003', o, 'price ' || o, 3, pg_temp.axis(o + 10)
  from ids, generate_series(0, 4) o where type = 'file';

set local role authenticated;
select lives_ok(format($$ select public.delete_knowledge_source(%L) $$, (select id from ids where type = 'file')),
  'a manager can delete a source');
reset role;
select is((select count(*)::int from public.knowledge_chunks where source_id = (select id from ids where type = 'file')),
  0, 'deleting a source removes its chunks');
select is((select count(*)::int from public.knowledge_documents where source_id = (select id from ids where type = 'file')),
  0, 'deleting a source removes its documents');
select is((select object_path from public.knowledge_storage_cleanup
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001'),
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000001.pdf',
  'the uploaded file is queued for removal from Storage');
select is((select count(*)::int from public.knowledge_chunks where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000002'),
  1, 'other tenants'' chunks are untouched');
select is((select array_agg(action order by action) from public.audit_logs
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001' and action like 'knowledge.%'),
  array['knowledge.source_created', 'knowledge.source_created', 'knowledge.source_created',
        'knowledge.source_deleted', 'knowledge.source_reindexed', 'knowledge.source_updated'],
  'every change is audited');

-- Discarding an unregistered upload: only your own, only once, never one in use.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000002","role":"authenticated"}', true);
select lives_ok($$ select public.discard_knowledge_upload('b5b5b5b5-0000-4000-8000-000000000001',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000004.txt') $$,
  'a manager can discard their own unregistered upload');
select lives_ok($$ select public.discard_knowledge_upload('b5b5b5b5-0000-4000-8000-000000000001',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000004.txt') $$,
  'discarding twice is harmless');
select lives_ok($$ select public.discard_knowledge_upload('b5b5b5b5-0000-4000-8000-000000000001',
  'tenant/b5b5b5b5-0000-4000-8000-000000000002/uploads/f5f5f5f5-0000-4000-8000-000000000002.pdf') $$,
  'another tenant''s path is ignored');
select set_config('request.jwt.claims', '{"sub":"a5a5a5a5-0000-4000-8000-000000000003","role":"authenticated"}', true);
select throws_ok($$ select public.discard_knowledge_upload('b5b5b5b5-0000-4000-8000-000000000001',
  'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000004.txt') $$,
  'HX003', null, 'agents cannot discard uploads');
reset role;
select is((select array_agg(object_path order by object_path) from public.knowledge_storage_cleanup
  where tenant_id = 'b5b5b5b5-0000-4000-8000-000000000001'),
  array['tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000001.pdf',
        'tenant/b5b5b5b5-0000-4000-8000-000000000001/uploads/f5f5f5f5-0000-4000-8000-000000000004.txt'],
  'only the caller''s own unregistered upload was queued for removal');

select * from finish();
rollback;
