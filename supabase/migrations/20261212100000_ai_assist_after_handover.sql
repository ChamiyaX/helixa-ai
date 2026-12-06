-- AI help after a handover ("assist" replies).
--
-- Before: once a conversation went to the team (the AI was unsure, failed, or a
-- person took over or replied), the AI stayed silent for good.
-- Now (per workspace, on by default): while a conversation is with the team, the
-- AI still answers a new customer question it can answer from the knowledge, but
-- only when no team member has replied or taken over within the last
-- `agent_idle_minutes`. It never answers over an active person:
--   * app.ai_assist_reply() re-checks the idle rule under the conversation lock;
--   * the send workers drop an assist reply if a person replied after it was made.
-- An assist reply does not move the conversation back to the AI; it stays with the
-- team. When the AI is not sure in assist mode it stays silent (no second notice).

-------------------------------------------------------------------------------
-- Settings
-------------------------------------------------------------------------------
alter table public.assistant_configurations
  add column assist_after_handover boolean not null default true,
  add column agent_idle_minutes integer not null default 10
    check (agent_idle_minutes between 1 and 1440);

-- Marks AI replies made while the conversation is with the team.
alter table public.messages
  add column ai_assist boolean not null default false,
  add constraint messages_ai_assist_source check (not ai_assist or source = 'ai');

-------------------------------------------------------------------------------
-- Worker: when did a person last act on this conversation?
-------------------------------------------------------------------------------
-- A reply from the inbox ('agent'), a reply from the WhatsApp Business app or the
-- linked phone ('business_app'), or an explicit take-over.
create function app.last_agent_activity(p_conversation uuid)
returns timestamptz
language sql
stable
security invoker
set search_path = ''
as $$
  select greatest(
    (select max(m.created_at) from public.messages m
      where m.conversation_id = p_conversation and m.direction = 'outbound'
        and m.source in ('agent', 'business_app')),
    (select max(e.created_at) from public.conversation_events e
      where e.conversation_id = p_conversation and e.kind = 'taken_over')
  );
$$;
revoke all on function app.last_agent_activity(uuid) from public;
grant execute on function app.last_agent_activity(uuid) to helixa_worker;

-------------------------------------------------------------------------------
-- Worker: race-safe assist reply (same lock as every human control change).
-------------------------------------------------------------------------------
-- Creates the pending AI message only if the conversation is still with the team
-- at the version the reply was generated for, the 24-hour window is open, and no
-- person acted within p_idle_minutes. Returns null otherwise.
create function app.ai_assist_reply(
  p_conversation uuid, p_expected_version integer, p_body text, p_idle_minutes integer
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conv public.conversations;
  v_last timestamptz;
  v_id uuid;
begin
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if v_conv.id is null or v_conv.control_mode <> 'human' or v_conv.version <> p_expected_version
     or v_conv.status = 'resolved'
     or v_conv.last_inbound_at is null or v_conv.last_inbound_at < now() - interval '24 hours' then
    return null;
  end if;
  v_last := app.last_agent_activity(v_conv.id);
  if v_last is not null
     and v_last > now() - make_interval(mins => greatest(coalesce(p_idle_minutes, 10), 1)) then
    return null;
  end if;
  insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, conversation_version, ai_assist)
  values
    (v_conv.tenant_id, v_conv.id, 'outbound', 'ai', 'text', p_body, 'pending', v_conv.version, true)
  returning id into v_id;
  update public.conversations
     set last_message_at = now(), last_message_preview = left(p_body, 200)
   where id = v_conv.id;
  return v_id;
end;
$$;
revoke all on function app.ai_assist_reply(uuid, integer, text, integer) from public;
grant execute on function app.ai_assist_reply(uuid, integer, text, integer) to helixa_worker;

-------------------------------------------------------------------------------
-- User RPC: change the assist setting (owner/admin, like the other assistant settings).
-------------------------------------------------------------------------------
create function public.set_assistant_assist(p_tenant uuid, p_enabled boolean, p_idle_minutes integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.assistant_configurations;
begin
  if auth.uid() is null or not app.has_role(p_tenant, array['owner', 'admin']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(p_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  if p_enabled is null or p_idle_minutes is null or p_idle_minutes not between 1 and 1440 then
    raise exception using errcode = '22023', message = 'Idle minutes must be between 1 and 1440.';
  end if;

  select * into v_before from public.assistant_configurations where tenant_id = p_tenant for update;
  insert into public.assistant_configurations as a
    (tenant_id, assist_after_handover, agent_idle_minutes, updated_by)
  values (p_tenant, p_enabled, p_idle_minutes, auth.uid())
  on conflict (tenant_id) do update set
    assist_after_handover = excluded.assist_after_handover,
    agent_idle_minutes = excluded.agent_idle_minutes,
    updated_by = excluded.updated_by;

  if v_before.tenant_id is null
     or v_before.assist_after_handover is distinct from p_enabled
     or v_before.agent_idle_minutes is distinct from p_idle_minutes then
    perform app.audit(p_tenant, 'assistant.updated', 'assistant', p_tenant::text,
                      jsonb_build_object('fields', jsonb_build_array('assist_after_handover'),
                                         'enabled', p_enabled, 'idle_minutes', p_idle_minutes));
  end if;
end;
$$;
revoke all on function public.set_assistant_assist(uuid, boolean, integer) from public, anon;
grant execute on function public.set_assistant_assist(uuid, boolean, integer) to authenticated;
