-- Rollback for 20261231100000_global_ai_behavior.sql (run manually, AFTER rolling
-- back 20261231200000_ai_photo_offers, then:
-- delete from supabase_migrations.schema_migrations where version = '20261231100000';).
-- Goes back to the single-text Global AI Behavior: the enabled custom
-- instructions are joined (highest priority first) into that text, at most
-- 4000 characters. Structured settings and the version history are lost.
begin;
update public.platform_ai_settings
   set instructions = left(coalesce((
         select string_agg(i.title || ': ' || i.description, E'\n' order by i.priority desc, i.updated_at desc)
           from public.ai_global_instructions i where i.enabled), ''), 4000)
 where id;

drop function if exists public.admin_ai_behavior_restore(integer, integer);
drop function if exists public.admin_ai_instruction_delete(uuid, integer);
drop function if exists public.admin_ai_instruction_set_enabled(uuid, boolean, integer);
drop function if exists public.admin_ai_instruction_save(uuid, jsonb, integer);
drop function if exists public.admin_ai_behavior_save(jsonb, integer, boolean);
drop function if exists app.ai_behavior_changes(jsonb, jsonb);
drop function if exists app.ai_behavior_commit(text, integer);
drop function if exists app.ai_behavior_lock(integer);
drop function if exists app.ai_instructions_json();
drop table if exists public.ai_behavior_versions;
drop function if exists app.ai_behavior_block_change();
drop table if exists public.ai_global_instructions;
alter table public.platform_ai_settings drop constraint if exists platform_ai_settings_config_shape;
alter table public.platform_ai_settings drop column if exists config;
drop function if exists app.ai_behavior_shape_ok(jsonb);

drop policy if exists platform_ai_settings_admin on public.platform_ai_settings;
create policy platform_ai_settings_staff on public.platform_ai_settings for select to authenticated
  using (app.is_platform_staff());

create function public.admin_save_global_ai_behavior(p_instructions text, p_version integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.platform_ai_settings;
  v_text text := btrim(coalesce(p_instructions, ''));
begin
  perform app.require_platform_admin();
  if char_length(v_text) > 4000 then
    raise exception using errcode = '22023', message = 'At most 4000 characters.';
  end if;
  select * into s from public.platform_ai_settings where id for update;
  if s.version <> p_version then
    raise exception using errcode = 'HX072', message = 'Someone else changed it. Reload and try again.';
  end if;
  if s.instructions = v_text then return s.version; end if;
  update public.platform_ai_settings
     set instructions = v_text, version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id;
  perform app.admin_audit(null, 'ai.global_behavior_updated', 'platform_ai_settings', 'global',
    jsonb_build_object('version', s.version + 1,
                       'changes', jsonb_build_object('instructions',
                         jsonb_build_object('from', s.instructions, 'to', v_text))));
  return s.version + 1;
end;
$$;
revoke all on function public.admin_save_global_ai_behavior(text, integer) from public, anon;
grant execute on function public.admin_save_global_ai_behavior(text, integer) to authenticated;
commit;
