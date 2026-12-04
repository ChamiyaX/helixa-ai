-- Phase 4: conversation inbox.
--   * Assignment, status, take over / resume AI, internal notes, unread counts.
--   * conversation_events: the handover / assignment / status trail shown in the thread.
--   * Race safety between the AI (Phase 6) and humans: every control change locks the
--     conversation row and bumps `version`. An AI reply is created only by
--     app.ai_begin_reply() under the same lock and only if the version it read is
--     still current; the send worker re-checks under a share lock before sending.
--   * Realtime (postgres_changes, RLS-filtered) for the inbox.

create extension if not exists pg_trgm with schema extensions;

-------------------------------------------------------------------------------
-- Columns
-------------------------------------------------------------------------------
alter table public.conversations
  add column unread_count integer not null default 0 check (unread_count >= 0),
  add column resolved_at timestamptz;

-- For AI messages: the conversation version the reply was generated for.
alter table public.messages
  add column conversation_version integer,
  add constraint messages_ai_version check (source <> 'ai' or conversation_version is not null);

create index conversations_tenant_assignee_idx
  on public.conversations (tenant_id, assigned_user_id, last_message_at desc nulls last);
create index conversations_tenant_status_idx
  on public.conversations (tenant_id, status, last_message_at desc nulls last);

-- Inbox search (contact names / numbers and message text), tenant-filtered by RLS.
create index messages_body_trgm_idx on public.messages using gin (body extensions.gin_trgm_ops);
create index contacts_names_trgm_idx on public.contacts using gin (
  (coalesce(app_contact_name, '') || ' ' || coalesce(profile_name, '') || ' ' ||
   coalesce(username, '') || ' ' || coalesce(wa_id, '')) extensions.gin_trgm_ops
);

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------
create table public.conversation_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  conversation_id uuid not null,
  kind text not null check (kind in (
    'assigned', 'unassigned', 'status_changed', 'taken_over', 'ai_resumed',
    'handover_agent_reply', 'handover_business_app'
  )),
  actor_user_id uuid references auth.users (id) on delete set null,
  -- Small, non-sensitive details only (role names, user ids, statuses).
  metadata jsonb not null default '{}'::jsonb check (pg_column_size(metadata) <= 2048),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id) on delete cascade
);
create index conversation_events_conv_idx on public.conversation_events (tenant_id, conversation_id, created_at);

create table public.internal_notes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  conversation_id uuid not null,
  author_user_id uuid references auth.users (id) on delete set null,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id) on delete cascade
);
create index internal_notes_conv_idx on public.internal_notes (tenant_id, conversation_id, created_at);

alter table public.conversation_events enable row level security;
alter table public.internal_notes enable row level security;
revoke all on public.conversation_events, public.internal_notes from anon, authenticated;

grant select on public.conversation_events, public.internal_notes to authenticated;
create policy conversation_events_select on public.conversation_events for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy internal_notes_select on public.internal_notes for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));

-- The worker records automatic handovers (Business App echoes).
grant select, insert on public.conversation_events to helixa_worker;
create policy conversation_events_worker on public.conversation_events for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());

-------------------------------------------------------------------------------
-- Realtime: RLS still applies to every subscriber.
-------------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.conversations, public.messages, public.conversation_events, public.internal_notes;
  end if;
end;
$$;

-------------------------------------------------------------------------------
-- Helpers
-------------------------------------------------------------------------------
create function app.conversation_event(
  p_conv public.conversations, p_kind text, p_metadata jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.conversation_events (tenant_id, conversation_id, kind, actor_user_id, metadata)
  values (p_conv.tenant_id, p_conv.id, p_kind, auth.uid(), coalesce(p_metadata, '{}'::jsonb));
$$;
revoke all on function app.conversation_event(public.conversations, text, jsonb) from public;

-- Lock a conversation for a user action and check the caller's role.
create function app.lock_conversation_for(p_conversation uuid, p_roles public.tenant_role[])
returns public.conversations
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv public.conversations;
begin
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if auth.uid() is null or v_conv.id is null or not app.has_role(v_conv.tenant_id, p_roles) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(v_conv.tenant_id) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  return v_conv;
end;
$$;
revoke all on function app.lock_conversation_for(uuid, public.tenant_role[]) from public;

-------------------------------------------------------------------------------
-- User RPCs
-------------------------------------------------------------------------------

-- Supervisors and up assign anyone who can reply; agents may only claim an
-- unassigned conversation for themselves or release their own.
create function public.assign_conversation(p_conversation uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_manager boolean;
begin
  v_conv := app.lock_conversation_for(p_conversation, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]);
  v_manager := app.has_role(v_conv.tenant_id, array['owner', 'admin', 'supervisor']::public.tenant_role[]);

  if not v_manager then
    if p_user is not null and (p_user <> v_uid or v_conv.assigned_user_id is not null and v_conv.assigned_user_id <> v_uid) then
      raise exception using errcode = 'HX003', message = 'Agents can only claim unassigned conversations.';
    end if;
    if p_user is null and v_conv.assigned_user_id is distinct from v_uid then
      raise exception using errcode = 'HX003', message = 'Agents can only release their own conversations.';
    end if;
  end if;

  if p_user is not null and not exists (
    select 1 from public.tenant_memberships m
    where m.tenant_id = v_conv.tenant_id and m.user_id = p_user
      and m.role in ('owner', 'admin', 'supervisor', 'agent')
  ) then
    raise exception using errcode = 'HX007', message = 'That member was not found.';
  end if;

  if v_conv.assigned_user_id is not distinct from p_user then
    return;
  end if;

  update public.conversations set assigned_user_id = p_user where id = v_conv.id;
  perform app.conversation_event(
    v_conv,
    case when p_user is null then 'unassigned' else 'assigned' end,
    jsonb_build_object('from', v_conv.assigned_user_id, 'to', p_user)
  );
  perform app.audit(v_conv.tenant_id, 'conversation.assigned', 'conversation', v_conv.id::text,
                    jsonb_build_object('from', v_conv.assigned_user_id, 'to', p_user));
end;
$$;

create function public.set_conversation_status(p_conversation uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv public.conversations;
begin
  if p_status is null or p_status not in ('open', 'pending', 'resolved') then
    raise exception using errcode = '22023', message = 'Unknown status.';
  end if;
  v_conv := app.lock_conversation_for(p_conversation, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]);
  if v_conv.status = p_status then
    return;
  end if;
  update public.conversations
     set status = p_status,
         resolved_at = case when p_status = 'resolved' then now() else null end,
         unread_count = case when p_status = 'resolved' then 0 else unread_count end
   where id = v_conv.id;
  perform app.conversation_event(v_conv, 'status_changed',
                                 jsonb_build_object('from', v_conv.status, 'to', p_status));
  perform app.audit(v_conv.tenant_id, 'conversation.status_changed', 'conversation', v_conv.id::text,
                    jsonb_build_object('from', v_conv.status, 'to', p_status));
end;
$$;

-- A human takes over: the AI stops for this conversation. Assigns to the caller
-- if nobody is assigned. Bumping `version` invalidates any AI reply in flight.
create function public.take_over_conversation(p_conversation uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_version integer;
begin
  v_conv := app.lock_conversation_for(p_conversation, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]);
  if v_conv.control_mode = 'human' then
    return v_conv.version;
  end if;
  update public.conversations
     set control_mode = 'human',
         version = version + 1,
         assigned_user_id = coalesce(assigned_user_id, v_uid)
   where id = v_conv.id
  returning version into v_version;
  perform app.conversation_event(v_conv, 'taken_over', '{}'::jsonb);
  perform app.audit(v_conv.tenant_id, 'conversation.taken_over', 'conversation', v_conv.id::text,
                    jsonb_build_object('version', v_version));
  return v_version;
end;
$$;

-- Hand the conversation back to the AI. Supervisors and up only; the UI asks
-- for explicit confirmation.
create function public.resume_ai(p_conversation uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv public.conversations;
  v_version integer;
begin
  v_conv := app.lock_conversation_for(p_conversation, array['owner', 'admin', 'supervisor']::public.tenant_role[]);
  if v_conv.control_mode = 'ai' then
    return v_conv.version;
  end if;
  update public.conversations
     set control_mode = 'ai', version = version + 1
   where id = v_conv.id
  returning version into v_version;
  perform app.conversation_event(v_conv, 'ai_resumed', '{}'::jsonb);
  perform app.audit(v_conv.tenant_id, 'conversation.ai_resumed', 'conversation', v_conv.id::text,
                    jsonb_build_object('version', v_version));
  return v_version;
end;
$$;

-- Any member who can read the conversation; not audited (reading is not a change).
create function public.mark_conversation_read(p_conversation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  select c.tenant_id into v_tenant from public.conversations c where c.id = p_conversation;
  if auth.uid() is null or v_tenant is null or not app.is_member(v_tenant) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  update public.conversations set unread_count = 0 where id = p_conversation and unread_count <> 0;
end;
$$;

-- Internal notes are never sent to the customer. The body is not copied into
-- the audit log.
create function public.add_internal_note(p_conversation uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv public.conversations;
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  v_conv := app.lock_conversation_for(p_conversation, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]);
  if char_length(v_body) not between 1 and 2000 then
    raise exception using errcode = '22023', message = 'Notes must be 1–2000 characters.';
  end if;
  insert into public.internal_notes (tenant_id, conversation_id, author_user_id, body)
  values (v_conv.tenant_id, v_conv.id, auth.uid(), v_body)
  returning id into v_id;
  perform app.audit(v_conv.tenant_id, 'conversation.note_added', 'conversation', v_conv.id::text,
                    jsonb_build_object('note_id', v_id));
  return v_id;
end;
$$;

-- Phase 3's send, now also recording the handover, claiming an unassigned
-- conversation and clearing unread.
create or replace function public.send_text_message(p_conversation uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  v_conv := app.lock_conversation_for(p_conversation, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]);
  if char_length(v_body) not between 1 and 4096 then
    raise exception using errcode = '22023', message = 'Message must be 1–4096 characters.';
  end if;
  if not exists (select 1 from public.whatsapp_connections w
                 where w.id = v_conv.connection_id and w.status = 'connected') then
    raise exception using errcode = 'HX014', message = 'WhatsApp is not connected.';
  end if;
  if exists (select 1 from public.contacts ct
             where ct.id = v_conv.contact_id and ct.opted_out_at is not null) then
    raise exception using errcode = 'HX015', message = 'This contact has opted out.';
  end if;
  if v_conv.last_inbound_at is null or v_conv.last_inbound_at < now() - interval '24 hours' then
    raise exception using errcode = 'HX013', message = 'Outside the 24-hour reply window.';
  end if;

  insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, sent_by_user_id)
  values
    (v_conv.tenant_id, v_conv.id, 'outbound', 'agent', 'text', v_body, 'pending', v_uid)
  returning id into v_id;

  -- A human replied: the AI must not answer over them.
  update public.conversations
     set control_mode = 'human',
         version = version + case when control_mode = 'human' then 0 else 1 end,
         assigned_user_id = coalesce(assigned_user_id, v_uid),
         status = case when status = 'resolved' then 'open' else status end,
         resolved_at = case when status = 'resolved' then null else resolved_at end,
         unread_count = 0,
         last_message_at = now(),
         last_message_preview = left(v_body, 200)
   where id = v_conv.id;
  if v_conv.control_mode = 'ai' then
    perform app.conversation_event(v_conv, 'handover_agent_reply', '{}'::jsonb);
  end if;
  return v_id;
end;
$$;

revoke all on function
  public.assign_conversation(uuid, uuid),
  public.set_conversation_status(uuid, text),
  public.take_over_conversation(uuid),
  public.resume_ai(uuid),
  public.mark_conversation_read(uuid),
  public.add_internal_note(uuid, text)
from public, anon;
grant execute on function
  public.assign_conversation(uuid, uuid),
  public.set_conversation_status(uuid, text),
  public.take_over_conversation(uuid),
  public.resume_ai(uuid),
  public.mark_conversation_read(uuid),
  public.add_internal_note(uuid, text)
to authenticated, service_role;

-- Inbox search. SECURITY INVOKER: RLS limits results to the caller's tenants.
create function public.search_conversations(p_tenant uuid, p_query text, p_limit integer default 50)
returns setof uuid
language sql
stable
security invoker
set search_path = ''
as $$
  with q as (
    select '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern
    where char_length(btrim(coalesce(p_query, ''))) between 2 and 100
  )
  select c.id
  from public.conversations c
  join public.contacts ct on ct.id = c.contact_id
  cross join q
  where c.tenant_id = p_tenant
    and (
      (coalesce(ct.app_contact_name, '') || ' ' || coalesce(ct.profile_name, '') || ' ' ||
       coalesce(ct.username, '') || ' ' || coalesce(ct.wa_id, '')) ilike q.pattern
      or exists (
        select 1 from public.messages m
        where m.tenant_id = c.tenant_id and m.conversation_id = c.id and m.body ilike q.pattern
      )
    )
  order by c.last_message_at desc nulls last
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;
revoke all on function public.search_conversations(uuid, text, integer) from public, anon;
grant execute on function public.search_conversations(uuid, text, integer) to authenticated;

-------------------------------------------------------------------------------
-- Worker: race-safe AI replies (used by the Phase 6 AI engine).
-------------------------------------------------------------------------------
-- Creates the pending AI message only if the conversation is still under AI
-- control at the version the reply was generated for. Takes the same row lock
-- as every human control change, so the two serialise: whichever commits first
-- wins, and a reply generated before a take-over is discarded (returns null).
create function app.ai_begin_reply(p_conversation uuid, p_expected_version integer, p_body text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conv public.conversations;
  v_id uuid;
begin
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if v_conv.id is null or v_conv.control_mode <> 'ai' or v_conv.version <> p_expected_version
     or v_conv.status = 'resolved'
     or v_conv.last_inbound_at is null or v_conv.last_inbound_at < now() - interval '24 hours' then
    return null;
  end if;
  insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, conversation_version)
  values
    (v_conv.tenant_id, v_conv.id, 'outbound', 'ai', 'text', p_body, 'pending', v_conv.version)
  returning id into v_id;
  update public.conversations
     set last_message_at = now(), last_message_preview = left(p_body, 200)
   where id = v_conv.id;
  return v_id;
end;
$$;
revoke all on function app.ai_begin_reply(uuid, integer, text) from public;
grant execute on function app.ai_begin_reply(uuid, integer, text) to helixa_worker;
