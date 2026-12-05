-- Phase 5: knowledge base.
--   * knowledge_sources: one uploaded file, one website (crawled) or one FAQ entry.
--   * knowledge_documents / knowledge_chunks: what the worker extracted, with
--     embeddings (pgvector, HNSW cosine index). Deleting a source cascades to both.
--   * Files live in the private Storage bucket "knowledge" under
--     tenant/<tenant_id>/uploads/<uuid>.<ext>; users can only upload into their own
--     tenant's folder and never read the bucket back.
--   * Users: SELECT on sources (members) and audited SECURITY DEFINER RPCs
--     (owner/admin/supervisor = knowledge.manage). Chunks are never readable by users.
--   * The worker (helixa_worker, SET LOCAL app.tenant_id) indexes and searches.
--   * Re-indexing bumps `revision`; the worker only stores results for the revision
--     it claimed, replacing the previous chunks in one transaction.

create extension if not exists vector with schema extensions;
grant usage on schema extensions to helixa_worker;

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------
create table public.knowledge_sources (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  type text not null check (type in ('file', 'url', 'faq')),
  title text not null check (char_length(title) between 1 and 200),
  status text not null default 'queued' check (status in ('queued', 'processing', 'ready', 'failed')),
  -- file
  file_path text check (char_length(file_path) <= 300),
  file_name text check (char_length(file_name) between 1 and 200),
  file_kind text check (file_kind in ('pdf', 'docx', 'txt', 'csv')),
  file_size integer check (file_size between 1 and 20971520),
  file_sha256 text check (file_sha256 ~ '^[0-9a-f]{64}$'),
  scan_status text check (scan_status in ('pending', 'clean', 'infected', 'not_scanned')),
  -- url
  url text check (char_length(url) between 8 and 2048 and url ~* '^https?://'),
  crawl_max_pages smallint check (crawl_max_pages between 1 and 50),
  -- faq
  faq_question text check (char_length(faq_question) between 1 and 500),
  faq_answer text check (char_length(faq_answer) between 1 and 5000),
  -- indexing
  revision integer not null default 1 check (revision > 0),
  indexed_revision integer,
  error_code text check (char_length(error_code) <= 32),
  error_message text check (char_length(error_message) <= 300),
  -- Non-fatal notes from the last run, e.g. pages skipped by the crawler.
  warnings jsonb not null default '[]'::jsonb check (pg_column_size(warnings) <= 8192),
  document_count integer not null default 0,
  chunk_count integer not null default 0,
  embedding_tokens integer not null default 0,
  embedding_model text check (char_length(embedding_model) <= 64),
  attempts integer not null default 0,
  queued_at timestamptz not null default now(),
  processing_started_at timestamptz,
  last_indexed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  check (type <> 'file' or (file_path is not null and file_name is not null and file_kind is not null
                            and file_size is not null and file_sha256 is not null and scan_status is not null)),
  check (type <> 'url' or (url is not null and crawl_max_pages is not null)),
  check (type <> 'faq' or (faq_question is not null and faq_answer is not null))
);
comment on table public.knowledge_sources is
  'Knowledge base sources (file / website / FAQ). Content is extracted and embedded by the worker.';
create unique index knowledge_sources_file_path on public.knowledge_sources (file_path) where file_path is not null;
create unique index knowledge_sources_tenant_sha on public.knowledge_sources (tenant_id, file_sha256)
  where file_sha256 is not null;
create unique index knowledge_sources_tenant_url on public.knowledge_sources (tenant_id, url) where url is not null;
create index knowledge_sources_tenant_idx on public.knowledge_sources (tenant_id, created_at desc);
create index knowledge_sources_due_idx on public.knowledge_sources (queued_at)
  where status in ('queued', 'processing');
create trigger knowledge_sources_set_updated_at before update on public.knowledge_sources
  for each row execute function app.set_updated_at();

create table public.knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  source_id uuid not null,
  revision integer not null,
  ordinal integer not null check (ordinal >= 0),
  title text not null check (char_length(title) <= 300),
  -- Page URL for websites; null for files and FAQs.
  url text check (char_length(url) <= 2048),
  char_count integer not null default 0,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (source_id, ordinal),
  foreign key (tenant_id, source_id) references public.knowledge_sources (tenant_id, id) on delete cascade
);

create table public.knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  source_id uuid not null,
  document_id uuid not null,
  ordinal integer not null check (ordinal >= 0),
  content text not null check (char_length(content) between 1 and 12000),
  tokens integer not null check (tokens > 0),
  title text check (char_length(title) <= 300),
  -- "Page 3", a page URL, etc. Shown as the citation.
  location text check (char_length(location) <= 2048),
  embedding extensions.vector(1536) not null,
  content_tsv tsvector generated always as (to_tsvector('simple'::regconfig, content)) stored,
  created_at timestamptz not null default now(),
  unique (document_id, ordinal),
  foreign key (tenant_id, source_id) references public.knowledge_sources (tenant_id, id) on delete cascade,
  foreign key (tenant_id, document_id) references public.knowledge_documents (tenant_id, id) on delete cascade
);
create index knowledge_chunks_embedding_idx on public.knowledge_chunks
  using hnsw (embedding extensions.vector_cosine_ops);
create index knowledge_chunks_tsv_idx on public.knowledge_chunks using gin (content_tsv);
create index knowledge_chunks_tenant_source_idx on public.knowledge_chunks (tenant_id, source_id);
create index knowledge_documents_source_idx on public.knowledge_documents (tenant_id, source_id);

-- Storage objects to remove after their source was deleted (done by the worker).
create table public.knowledge_storage_cleanup (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  object_path text not null check (char_length(object_path) <= 300),
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);

-------------------------------------------------------------------------------
-- Row Level Security
-------------------------------------------------------------------------------
alter table public.knowledge_sources enable row level security;
alter table public.knowledge_documents enable row level security;
alter table public.knowledge_chunks enable row level security;
alter table public.knowledge_storage_cleanup enable row level security;

revoke all on public.knowledge_sources, public.knowledge_documents, public.knowledge_chunks,
  public.knowledge_storage_cleanup from anon, authenticated;

-- Members see the source list and status; storage paths and hashes are not needed by the UI.
grant select (id, tenant_id, type, title, status, file_name, file_kind, file_size, scan_status, url,
  crawl_max_pages, faq_question, faq_answer, revision, indexed_revision, error_code, error_message,
  warnings, document_count, chunk_count, embedding_tokens, embedding_model, queued_at,
  processing_started_at, last_indexed_at, created_by, created_at, updated_at)
  on public.knowledge_sources to authenticated;
create policy knowledge_sources_select on public.knowledge_sources for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
grant select (id, tenant_id, source_id, revision, ordinal, title, url, char_count, created_at)
  on public.knowledge_documents to authenticated;
create policy knowledge_documents_select on public.knowledge_documents for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));

grant select, insert, update, delete on public.knowledge_sources, public.knowledge_documents,
  public.knowledge_chunks, public.knowledge_storage_cleanup to helixa_worker;
create policy knowledge_sources_worker on public.knowledge_sources for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy knowledge_documents_worker on public.knowledge_documents for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy knowledge_chunks_worker on public.knowledge_chunks for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy knowledge_storage_cleanup_worker on public.knowledge_storage_cleanup for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());

grant all on public.knowledge_sources, public.knowledge_documents, public.knowledge_chunks,
  public.knowledge_storage_cleanup to service_role;

-- Not in the Realtime publication: the status page refreshes while work is pending
-- (column-level grants hide storage paths, which Realtime row checks don't support).

-------------------------------------------------------------------------------
-- Storage: private bucket, uploads only into your own tenant's folder
-------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('knowledge', 'knowledge', false, 20971520, array[
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain', 'text/markdown', 'text/csv'
])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Tenant id from "tenant/<uuid>/uploads/<uuid>.<ext>", or null for any other shape.
create function app.knowledge_object_tenant(p_name text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when p_name ~ '^tenant/[0-9a-f-]{36}/uploads/[0-9a-f-]{36}\.(pdf|docx|txt|md|csv)$'
    then substr(p_name, 8, 36)::uuid
  end;
$$;
grant execute on function app.knowledge_object_tenant(text) to authenticated, helixa_worker, service_role;

-- Upload check for one object name: a knowledge manager of an active tenant,
-- writing into that tenant's uploads folder.
create function app.can_upload_knowledge(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    app.has_role(app.knowledge_object_tenant(p_name), array['owner', 'admin', 'supervisor']::public.tenant_role[])
    and app.is_tenant_active(app.knowledge_object_tenant(p_name)),
    false);
$$;
revoke all on function app.can_upload_knowledge(text) from public, anon;
grant execute on function app.can_upload_knowledge(text) to authenticated;

create policy knowledge_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'knowledge' and app.can_upload_knowledge(name));
-- No select/update/delete policies: users never read or overwrite uploads. The
-- worker downloads and deletes with the service role (knowledge bucket only).

-------------------------------------------------------------------------------
-- Helpers
-------------------------------------------------------------------------------
create function app.require_knowledge_manager(p_tenant uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null
     or not app.has_role(p_tenant, array['owner', 'admin', 'supervisor']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
end;
$$;

create function app.check_knowledge_quota(p_tenant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Serialize source creation per tenant so the cap cannot be raced.
  perform 1 from public.tenants t where t.id = p_tenant for update;
  if (select count(*) from public.knowledge_sources s where s.tenant_id = p_tenant) >= 200 then
    raise exception using errcode = 'HX020', message = 'Knowledge source limit reached (200).';
  end if;
end;
$$;
revoke all on function app.require_knowledge_manager(uuid), app.check_knowledge_quota(uuid)
  from public, anon, authenticated;

-------------------------------------------------------------------------------
-- User RPCs (knowledge.manage)
-------------------------------------------------------------------------------
-- Register a file that the caller has just uploaded to the knowledge bucket.
create function public.create_file_source(
  p_tenant uuid,
  p_title text,
  p_object_path text,
  p_file_name text,
  p_file_kind text,
  p_file_size integer,
  p_sha256 text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_id uuid;
begin
  perform app.require_knowledge_manager(p_tenant);
  if app.knowledge_object_tenant(p_object_path) is distinct from p_tenant
     or not exists (select 1 from storage.objects o
                    where o.bucket_id = 'knowledge' and o.name = p_object_path
                      and o.owner_id = v_uid::text) then
    raise exception using errcode = '22023', message = 'Upload not found.';
  end if;
  if char_length(v_title) not between 1 and 200 then
    raise exception using errcode = '22023', message = 'Title must be 1–200 characters.';
  end if;
  perform app.check_knowledge_quota(p_tenant);
  if exists (select 1 from public.knowledge_sources s
             where s.tenant_id = p_tenant and s.file_sha256 = p_sha256) then
    raise exception using errcode = 'HX018', message = 'This file is already in the knowledge base.';
  end if;

  insert into public.knowledge_sources
    (tenant_id, type, title, file_path, file_name, file_kind, file_size, file_sha256, scan_status, created_by)
  values
    (p_tenant, 'file', v_title, p_object_path, p_file_name, p_file_kind, p_file_size, p_sha256, 'pending', v_uid)
  returning id into v_id;

  perform app.audit(p_tenant, 'knowledge.source_created', 'knowledge_source', v_id::text,
                    jsonb_build_object('type', 'file', 'kind', p_file_kind, 'size', p_file_size));
  return v_id;
end;
$$;

-- Add a website. The URL is checked again (DNS, redirects) by the worker's safe fetcher.
create function public.create_url_source(p_tenant uuid, p_url text, p_max_pages integer, p_title text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_url text := btrim(coalesce(p_url, ''));
  v_title text := btrim(coalesce(nullif(btrim(coalesce(p_title, '')), ''), v_url));
  v_id uuid;
begin
  perform app.require_knowledge_manager(p_tenant);
  if char_length(v_url) not between 8 and 2048 or v_url !~* '^https?://[^/\s]+' or v_url ~ '\s' then
    raise exception using errcode = '22023', message = 'Enter a website address starting with http:// or https://.';
  end if;
  if coalesce(p_max_pages, 0) not between 1 and 50 then
    raise exception using errcode = '22023', message = 'Pages to read must be 1–50.';
  end if;
  perform app.check_knowledge_quota(p_tenant);
  if exists (select 1 from public.knowledge_sources s where s.tenant_id = p_tenant and s.url = v_url) then
    raise exception using errcode = 'HX018', message = 'This website is already in the knowledge base.';
  end if;

  insert into public.knowledge_sources (tenant_id, type, title, url, crawl_max_pages, created_by)
  values (p_tenant, 'url', left(v_title, 200), v_url, p_max_pages, v_uid)
  returning id into v_id;

  perform app.audit(p_tenant, 'knowledge.source_created', 'knowledge_source', v_id::text,
                    jsonb_build_object('type', 'url', 'max_pages', p_max_pages));
  return v_id;
end;
$$;

create function public.create_faq_source(p_tenant uuid, p_question text, p_answer text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_q text := btrim(coalesce(p_question, ''));
  v_a text := btrim(coalesce(p_answer, ''));
  v_id uuid;
begin
  perform app.require_knowledge_manager(p_tenant);
  if char_length(v_q) not between 1 and 500 or char_length(v_a) not between 1 and 5000 then
    raise exception using errcode = '22023', message = 'Question must be 1–500 and answer 1–5000 characters.';
  end if;
  perform app.check_knowledge_quota(p_tenant);

  insert into public.knowledge_sources (tenant_id, type, title, faq_question, faq_answer, created_by)
  values (p_tenant, 'faq', left(v_q, 200), v_q, v_a, v_uid)
  returning id into v_id;

  perform app.audit(p_tenant, 'knowledge.source_created', 'knowledge_source', v_id::text,
                    jsonb_build_object('type', 'faq'));
  return v_id;
end;
$$;

-- Editing an FAQ removes the old answer from search immediately (it is now wrong).
create function public.update_faq_source(p_source uuid, p_question text, p_answer text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_src public.knowledge_sources;
  v_q text := btrim(coalesce(p_question, ''));
  v_a text := btrim(coalesce(p_answer, ''));
begin
  select * into v_src from public.knowledge_sources s where s.id = p_source for update;
  if v_src.id is null then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  perform app.require_knowledge_manager(v_src.tenant_id);
  if v_src.type <> 'faq' then
    raise exception using errcode = '22023', message = 'Only FAQ entries can be edited.';
  end if;
  if char_length(v_q) not between 1 and 500 or char_length(v_a) not between 1 and 5000 then
    raise exception using errcode = '22023', message = 'Question must be 1–500 and answer 1–5000 characters.';
  end if;

  delete from public.knowledge_documents d where d.source_id = v_src.id;
  update public.knowledge_sources
     set faq_question = v_q, faq_answer = v_a, title = left(v_q, 200),
         revision = revision + 1, indexed_revision = null, status = 'queued', queued_at = now(),
         processing_started_at = null, error_code = null, error_message = null, attempts = 0,
         document_count = 0, chunk_count = 0
   where id = v_src.id;

  perform app.audit(v_src.tenant_id, 'knowledge.source_updated', 'knowledge_source', v_src.id::text,
                    jsonb_build_object('type', 'faq'));
  return v_src.id;
end;
$$;

-- Re-index: existing chunks keep answering until the new ones replace them.
create function public.reindex_knowledge_source(p_source uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_src public.knowledge_sources;
begin
  select * into v_src from public.knowledge_sources s where s.id = p_source for update;
  if v_src.id is null then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  perform app.require_knowledge_manager(v_src.tenant_id);
  if v_src.status in ('queued', 'processing') then
    raise exception using errcode = 'HX019', message = 'This source is already being indexed.';
  end if;
  if v_src.scan_status = 'infected' then
    raise exception using errcode = 'HX019', message = 'This file failed the malware scan. Delete it instead.';
  end if;

  update public.knowledge_sources
     set revision = revision + 1, status = 'queued', queued_at = now(), processing_started_at = null,
         error_code = null, error_message = null, attempts = 0
   where id = v_src.id;

  perform app.audit(v_src.tenant_id, 'knowledge.source_reindexed', 'knowledge_source', v_src.id::text,
                    jsonb_build_object('type', v_src.type));
  return v_src.revision + 1;
end;
$$;

-- Delete a source: its documents and chunks go with it (cascade) in this
-- transaction; the uploaded file is removed from Storage by the worker.
create function public.delete_knowledge_source(p_source uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_src public.knowledge_sources;
begin
  select * into v_src from public.knowledge_sources s where s.id = p_source for update;
  if v_src.id is null then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  perform app.require_knowledge_manager(v_src.tenant_id);

  if v_src.file_path is not null then
    insert into public.knowledge_storage_cleanup (tenant_id, object_path)
    values (v_src.tenant_id, v_src.file_path);
  end if;
  delete from public.knowledge_sources where id = v_src.id;

  perform app.audit(v_src.tenant_id, 'knowledge.source_deleted', 'knowledge_source', v_src.id::text,
                    jsonb_build_object('type', v_src.type, 'chunks', v_src.chunk_count));
  return v_src.id;
end;
$$;

-- Discard the caller's own upload when registering it failed (duplicate, limit…):
-- users cannot delete from the bucket, so the worker removes it.
create function public.discard_knowledge_upload(p_tenant uuid, p_object_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_knowledge_manager(p_tenant);
  if app.knowledge_object_tenant(p_object_path) is distinct from p_tenant
     or not exists (select 1 from storage.objects o
                    where o.bucket_id = 'knowledge' and o.name = p_object_path
                      and o.owner_id = auth.uid()::text)
     or exists (select 1 from public.knowledge_sources s where s.file_path = p_object_path)
     or exists (select 1 from public.knowledge_storage_cleanup k where k.object_path = p_object_path) then
    return;
  end if;
  insert into public.knowledge_storage_cleanup (tenant_id, object_path) values (p_tenant, p_object_path);
end;
$$;

revoke all on function
  public.discard_knowledge_upload(uuid, text),
  public.create_file_source(uuid, text, text, text, text, integer, text),
  public.create_url_source(uuid, text, integer, text),
  public.create_faq_source(uuid, text, text),
  public.update_faq_source(uuid, text, text),
  public.reindex_knowledge_source(uuid),
  public.delete_knowledge_source(uuid)
from public, anon;
grant execute on function
  public.discard_knowledge_upload(uuid, text),
  public.create_file_source(uuid, text, text, text, text, integer, text),
  public.create_url_source(uuid, text, integer, text),
  public.create_faq_source(uuid, text, text),
  public.update_faq_source(uuid, text, text),
  public.reindex_knowledge_source(uuid),
  public.delete_knowledge_source(uuid)
to authenticated, service_role;

-------------------------------------------------------------------------------
-- Worker functions
-------------------------------------------------------------------------------
-- Semantic search within the bound tenant (RLS applies: SECURITY INVOKER).
-- Iterative HNSW scans keep recall when the tenant filter removes many neighbours.
create function app.match_knowledge_chunks(
  p_embedding extensions.vector(1536),
  p_limit integer default 8,
  p_min_similarity double precision default 0,
  p_source_ids uuid[] default null
)
returns table (
  chunk_id uuid, source_id uuid, document_id uuid, content text, title text, location text,
  similarity double precision
)
language sql
stable
security invoker
set search_path = ''
set hnsw.iterative_scan = 'relaxed_order'
set hnsw.ef_search = '100'
as $$
  select * from (
    select c.id, c.source_id, c.document_id, c.content, c.title, c.location,
           1 - (c.embedding operator(extensions.<=>) p_embedding) as similarity
    from public.knowledge_chunks c
    where c.tenant_id = app.worker_tenant()
      and (p_source_ids is null or c.source_id = any (p_source_ids))
    order by c.embedding operator(extensions.<=>) p_embedding
    limit least(greatest(coalesce(p_limit, 8), 1), 50)
  ) r
  where r.similarity >= coalesce(p_min_similarity, 0)
  order by r.similarity desc;
$$;
revoke all on function app.match_knowledge_chunks(extensions.vector, integer, double precision, uuid[])
  from public, anon, authenticated;
grant execute on function app.match_knowledge_chunks(extensions.vector, integer, double precision, uuid[])
  to helixa_worker, service_role;

-- Knowledge work the sweeper should (re)schedule. Identifiers only.
create function app.knowledge_due_work()
returns table (kind text, tenant_id uuid, ref_id uuid, revision integer, attempts integer)
language sql
stable
security definer
set search_path = ''
as $$
  select 'knowledge_source', s.tenant_id, s.id, s.revision, s.attempts from public.knowledge_sources s
   where (s.status = 'queued' and s.queued_at < now() - interval '2 minutes')
      or (s.status = 'processing' and s.processing_started_at < now() - interval '15 minutes')
  union all
  select 'knowledge_cleanup', k.tenant_id, k.id, 0, k.attempts from public.knowledge_storage_cleanup k
   where k.created_at < now() - interval '1 minute' and k.attempts < 10
  limit 500;
$$;
revoke all on function app.knowledge_due_work() from public, anon, authenticated;
grant execute on function app.knowledge_due_work() to helixa_worker, service_role;
