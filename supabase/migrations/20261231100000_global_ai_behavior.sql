-- Global AI Behavior Management, part 1: central configuration, custom global
-- instructions, versioned history with restore, and platform-admin-only access.
--
--   * public.platform_ai_settings (the existing single row) gains `config`, the
--     whole behaviour configuration (validated by the app with a strict schema
--     and here by shape). `version` is the active version; every change adds 1.
--   * public.ai_global_instructions: the platform admin's custom instructions.
--   * public.ai_behavior_versions: an immutable snapshot (config + instructions)
--     of every version, for history and safe restore.
--   * Every change goes through an admin_* function: platform admin with MFA,
--     optimistic version check (HX072), audit entry with previous/new values.
--   * The AI worker reads the active version on every reply and reloads only
--     when it changed (no restart; see apps/worker/src/behavior.ts).
-- Nothing is stored per business.
--
-- Rollback: supabase/rollbacks/20261231100000_global_ai_behavior.down.sql

-------------------------------------------------------------------------------
-- Configuration
-------------------------------------------------------------------------------
create function app.ai_behavior_shape_ok(p jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p is not null and jsonb_typeof(p) = 'object' and octet_length(p::text) <= 32768
     and (select array_agg(k order by k) from jsonb_object_keys(p) k)
         = array['communication', 'conversation', 'handover', 'images', 'knowledge', 'language',
                 'orders', 'personality', 'products', 'sales']
     and (select bool_and(jsonb_typeof(p -> k) = 'object') from jsonb_object_keys(p) k);
$$;

alter table public.platform_ai_settings
  add column config jsonb,
  add constraint platform_ai_settings_config_shape check (config is null or app.ai_behavior_shape_ok(config));

-- The platform's defaults (the same as DEFAULT_BEHAVIOR in packages/ai/src/behavior.ts).
update public.platform_ai_settings set config = '{"personality":{"traits":["friendly","helpful","human_like"],"custom":""},"communication":{"length":"balanced","tone":"friendly","emoji":"minimal","greeting":"when_greeted","closing":"none","natural":true,"avoidRepetition":true,"avoidIntroductions":true},"language":{"mode":"match_customer","allowSwitching":false,"understandMixed":true,"sinhalaStyle":"everyday","singlishStyle":"mirror"},"sales":{"intentDetection":true,"recommendations":"when_asked","upselling":false,"crossSelling":false,"objectionHandling":true,"followUpQuestions":true,"engagement":"balanced","explainSimply":true},"products":{"stockDisplay":"exact","mentionPrice":true},"images":{"mode":"ask_first","offerMinutes":60,"maxPhotos":3},"orders":{"maxDetailRequests":2,"statusQuestions":true},"knowledge":{"unknown":"handover","clarifyUnclear":true},"handover":{"onHumanRequest":true,"onComplaint":true,"onAngry":true,"maxClarifications":3,"includeSummary":true,"notifyOwner":true,"afterHandover":"assist_when_idle","idleMinutes":10},"conversation":{"historyTurns":12,"repeatedQuestions":"answer_again","consistency":true}}'::jsonb
 where id;

-------------------------------------------------------------------------------
-- Custom global instructions
-------------------------------------------------------------------------------
create table public.ai_global_instructions (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  description text not null check (char_length(btrim(description)) between 3 and 2000),
  category text not null check (category in ('general', 'personality', 'communication', 'language',
    'sales', 'products', 'images', 'orders', 'knowledge', 'handover', 'conversation')),
  priority smallint not null default 2 check (priority between 1 and 5),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null
);
comment on table public.ai_global_instructions is
  'Global AI Behavior: custom instructions applied to every business assistant. Platform admins only.';
create index ai_global_instructions_active_idx on public.ai_global_instructions (priority desc, updated_at desc)
  where enabled;

-- The single free-text field of the previous editor becomes the first instruction.
insert into public.ai_global_instructions (title, description, category, priority, updated_by, created_by)
select 'Global instructions', left(s.instructions, 2000), 'general', 3, s.updated_by, s.updated_by
  from public.platform_ai_settings s
 where s.id and char_length(btrim(s.instructions)) >= 3;
update public.platform_ai_settings set instructions = '' where id;

-------------------------------------------------------------------------------
-- Versions (immutable snapshots)
-------------------------------------------------------------------------------
create table public.ai_behavior_versions (
  version integer primary key check (version > 0),
  config jsonb not null check (app.ai_behavior_shape_ok(config)),
  instructions jsonb not null check (jsonb_typeof(instructions) = 'array'),
  change text not null check (char_length(change) between 1 and 200),
  restored_from integer,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);
comment on table public.ai_behavior_versions is
  'Every Global AI Behavior version (configuration and instructions) for history and restore.';

create function app.ai_behavior_block_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = '42501', message = 'Versions cannot be changed.';
end;
$$;
create trigger ai_behavior_versions_immutable before update or delete on public.ai_behavior_versions
  for each row execute function app.ai_behavior_block_change();

-- Current instructions as stored in a snapshot.
create function app.ai_instructions_json()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'title', i.title, 'description', i.description, 'category', i.category,
           'priority', i.priority, 'enabled', i.enabled, 'created_at', i.created_at,
           'updated_at', i.updated_at) order by i.priority desc, i.updated_at desc), '[]'::jsonb)
    from public.ai_global_instructions i;
$$;
revoke all on function app.ai_instructions_json() from public, anon, authenticated;

-- First snapshot: the state this migration leaves.
insert into public.ai_behavior_versions (version, config, instructions, change, created_by)
select s.version, s.config, app.ai_instructions_json(), 'Initial configuration', s.updated_by
  from public.platform_ai_settings s where s.id;

-- Lock the settings row, check the caller's version, and return it.
create function app.ai_behavior_lock(p_version integer)
returns public.platform_ai_settings
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings;
begin
  perform app.require_platform_admin();
  select * into s from public.platform_ai_settings where id for update;
  if p_version is null or s.version <> p_version then
    raise exception using errcode = 'HX072', message = 'Someone else changed it. Reload and try again.';
  end if;
  return s;
end;
$$;

-- Bump the version and keep a snapshot of the new state; returns the new version.
create function app.ai_behavior_commit(p_change text, p_restored_from integer default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v integer;
  c jsonb;
begin
  update public.platform_ai_settings
     set version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id
  returning version, config into v, c;
  insert into public.ai_behavior_versions (version, config, instructions, change, restored_from, created_by)
  values (v, c, app.ai_instructions_json(), left(p_change, 200), p_restored_from, auth.uid());
  return v;
end;
$$;

-- {"section.field": {"from": …, "to": …}} for every setting that differs.
create function app.ai_behavior_changes(p_old jsonb, p_new jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(s.key || '.' || f.key,
                                   jsonb_build_object('from', p_old -> s.key -> f.key, 'to', f.value)),
                  '{}'::jsonb)
    from jsonb_each(p_new) s
    cross join lateral jsonb_each(s.value) f
   where (p_old -> s.key -> f.key) is distinct from f.value;
$$;

revoke all on function app.ai_behavior_lock(integer), app.ai_behavior_commit(text, integer),
  app.ai_behavior_changes(jsonb, jsonb), app.ai_behavior_shape_ok(jsonb)
  from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Admin functions
-------------------------------------------------------------------------------
-- Save the whole configuration (or the defaults, p_reset). The app validates it
-- against the strict schema first; the shape is checked here again.
create function public.admin_ai_behavior_save(p_config jsonb, p_version integer, p_reset boolean default false)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings := app.ai_behavior_lock(p_version);
  v_changes jsonb;
  v integer;
begin
  if not app.ai_behavior_shape_ok(p_config) then
    raise exception using errcode = '22023', message = 'The configuration is incomplete or invalid.';
  end if;
  v_changes := app.ai_behavior_changes(s.config, p_config);
  if v_changes = '{}'::jsonb then return s.version; end if;
  update public.platform_ai_settings set config = p_config where id;
  v := app.ai_behavior_commit(case when p_reset then 'Reset to defaults' else 'Settings changed' end);
  perform app.admin_audit(null, case when p_reset then 'ai.behavior_reset' else 'ai.behavior_updated' end,
    'ai_behavior', v::text, jsonb_build_object('version', v, 'previous_version', s.version, 'changes', v_changes));
  return v;
end;
$$;

-- Add (p_id null) or edit a custom instruction.
create function public.admin_ai_instruction_save(p_id uuid, p_data jsonb, p_version integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings := app.ai_behavior_lock(p_version);
  v_old public.ai_global_instructions;
  v_new public.ai_global_instructions;
  v integer;
begin
  if jsonb_typeof(p_data) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'Invalid instruction.';
  end if;
  if p_id is null then
    if (select count(*) from public.ai_global_instructions) >= 50 then
      raise exception using errcode = 'HX074', message = 'At most 50 instructions.';
    end if;
    insert into public.ai_global_instructions (title, description, category, priority, enabled,
                                               created_by, updated_by)
    values (btrim(p_data ->> 'title'), btrim(p_data ->> 'description'), p_data ->> 'category',
            (p_data ->> 'priority')::smallint, coalesce((p_data ->> 'enabled')::boolean, true),
            auth.uid(), auth.uid())
    returning * into v_new;
  else
    select * into v_old from public.ai_global_instructions where id = p_id for update;
    if v_old.id is null then raise exception using errcode = 'HX007', message = 'Not found.'; end if;
    update public.ai_global_instructions
       set title = btrim(p_data ->> 'title'), description = btrim(p_data ->> 'description'),
           category = p_data ->> 'category', priority = (p_data ->> 'priority')::smallint,
           enabled = coalesce((p_data ->> 'enabled')::boolean, enabled),
           updated_at = now(), updated_by = auth.uid()
     where id = p_id
    returning * into v_new;
    if to_jsonb(v_new) - array['updated_at', 'updated_by'] = to_jsonb(v_old) - array['updated_at', 'updated_by'] then
      return p_id; -- nothing changed
    end if;
  end if;
  v := app.ai_behavior_commit(case when p_id is null then 'Instruction added: ' else 'Instruction changed: ' end
                              || v_new.title);
  perform app.admin_audit(null, case when p_id is null then 'ai.instruction_created' else 'ai.instruction_updated' end,
    'ai_instruction', v_new.id::text,
    jsonb_build_object('version', v, 'previous_version', s.version, 'title', v_new.title,
      'changes', app.row_changes(
        coalesce(to_jsonb(v_old), '{}'::jsonb), to_jsonb(v_new),
        array['title', 'description', 'category', 'priority', 'enabled'])));
  return v_new.id;
end;
$$;

create function public.admin_ai_instruction_set_enabled(p_id uuid, p_enabled boolean, p_version integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings := app.ai_behavior_lock(p_version);
  v_old public.ai_global_instructions;
  v integer;
begin
  select * into v_old from public.ai_global_instructions where id = p_id for update;
  if v_old.id is null then raise exception using errcode = 'HX007', message = 'Not found.'; end if;
  if v_old.enabled = p_enabled then return s.version; end if;
  update public.ai_global_instructions set enabled = p_enabled, updated_at = now(), updated_by = auth.uid()
   where id = p_id;
  v := app.ai_behavior_commit(case when p_enabled then 'Instruction enabled: ' else 'Instruction disabled: ' end
                              || v_old.title);
  perform app.admin_audit(null, case when p_enabled then 'ai.instruction_enabled' else 'ai.instruction_disabled' end,
    'ai_instruction', p_id::text,
    jsonb_build_object('version', v, 'previous_version', s.version, 'title', v_old.title,
      'changes', jsonb_build_object('enabled', jsonb_build_object('from', v_old.enabled, 'to', p_enabled))));
  return v;
end;
$$;

create function public.admin_ai_instruction_delete(p_id uuid, p_version integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings := app.ai_behavior_lock(p_version);
  v_old public.ai_global_instructions;
  v integer;
begin
  delete from public.ai_global_instructions where id = p_id returning * into v_old;
  if v_old.id is null then raise exception using errcode = 'HX007', message = 'Not found.'; end if;
  v := app.ai_behavior_commit('Instruction deleted: ' || v_old.title);
  perform app.admin_audit(null, 'ai.instruction_deleted', 'ai_instruction', p_id::text,
    jsonb_build_object('version', v, 'previous_version', s.version, 'title', v_old.title,
      'previous', jsonb_build_object('title', v_old.title, 'description', v_old.description,
        'category', v_old.category, 'priority', v_old.priority, 'enabled', v_old.enabled)));
  return v;
end;
$$;

-- Restore an earlier version: its configuration and exactly its instructions
-- become active again, as a NEW version (history is never rewritten).
create function public.admin_ai_behavior_restore(p_target integer, p_version integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings := app.ai_behavior_lock(p_version);
  t public.ai_behavior_versions;
  v integer;
begin
  select * into t from public.ai_behavior_versions where version = p_target;
  if t.version is null then raise exception using errcode = 'HX007', message = 'Version not found.'; end if;
  if t.version = s.version then return s.version; end if;
  update public.platform_ai_settings set config = t.config where id;
  -- (pg-safeupdate refuses a DELETE without WHERE for API sessions.)
  delete from public.ai_global_instructions where true;
  insert into public.ai_global_instructions (id, title, description, category, priority, enabled,
                                             created_at, updated_at, created_by, updated_by)
  select (e ->> 'id')::uuid, e ->> 'title', e ->> 'description', e ->> 'category',
         (e ->> 'priority')::smallint, (e ->> 'enabled')::boolean,
         coalesce((e ->> 'created_at')::timestamptz, now()), now(), auth.uid(), auth.uid()
    from jsonb_array_elements(t.instructions) e;
  v := app.ai_behavior_commit('Restored version ' || t.version, t.version);
  perform app.admin_audit(null, 'ai.behavior_restored', 'ai_behavior', v::text,
    jsonb_build_object('version', v, 'previous_version', s.version, 'restored_from', t.version,
                       'changes', app.ai_behavior_changes(s.config, t.config)));
  return v;
end;
$$;

-- The previous single-text editor is replaced by the functions above.
drop function public.admin_save_global_ai_behavior(text, integer);

revoke all on function
  public.admin_ai_behavior_save(jsonb, integer, boolean),
  public.admin_ai_instruction_save(uuid, jsonb, integer),
  public.admin_ai_instruction_set_enabled(uuid, boolean, integer),
  public.admin_ai_instruction_delete(uuid, integer),
  public.admin_ai_behavior_restore(integer, integer)
from public, anon;
grant execute on function
  public.admin_ai_behavior_save(jsonb, integer, boolean),
  public.admin_ai_instruction_save(uuid, jsonb, integer),
  public.admin_ai_instruction_set_enabled(uuid, boolean, integer),
  public.admin_ai_instruction_delete(uuid, integer),
  public.admin_ai_behavior_restore(integer, integer)
to authenticated;

-------------------------------------------------------------------------------
-- Access: platform admins (with MFA) read; the AI worker reads; nobody writes
-- except through the functions above. Support staff and businesses see nothing.
-------------------------------------------------------------------------------
drop policy platform_ai_settings_staff on public.platform_ai_settings;
create policy platform_ai_settings_admin on public.platform_ai_settings for select to authenticated
  using (app.is_platform_admin());

alter table public.ai_global_instructions enable row level security;
revoke all on public.ai_global_instructions from anon, authenticated;
grant select on public.ai_global_instructions to authenticated, helixa_worker;
create policy ai_global_instructions_admin on public.ai_global_instructions for select to authenticated
  using (app.is_platform_admin());
create policy ai_global_instructions_worker on public.ai_global_instructions for select to helixa_worker
  using (true);

alter table public.ai_behavior_versions enable row level security;
revoke all on public.ai_behavior_versions from anon, authenticated;
grant select on public.ai_behavior_versions to authenticated;
create policy ai_behavior_versions_admin on public.ai_behavior_versions for select to authenticated
  using (app.is_platform_admin());
