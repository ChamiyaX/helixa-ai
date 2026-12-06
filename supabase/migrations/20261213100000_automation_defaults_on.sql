-- Automation on by default (product decision, 2026-12-06).
--
-- New workspaces start with automation, the welcome message, the out-of-hours
-- message, lead questions, follow-ups and the AI assistant switched on, and a
-- new WhatsApp Web (Baileys) link starts with automated replies on. Existing
-- workspaces and live links are switched on once by this migration (audited).
-- Owners can still turn any of these off. Unchanged: STOP/START opt-out, the
-- 24-hour window, follow-ups needing an approved template and recorded
-- consent, and every limit.

-------------------------------------------------------------------------------
-- Column defaults
-------------------------------------------------------------------------------
alter table public.automation_settings
  alter column enabled set default true,
  alter column welcome_enabled set default true,
  alter column welcome_message set default
    'Hi {{customer_name}}, welcome to {{business_name}}! How can we help you today?',
  alter column out_of_hours_enabled set default true,
  alter column out_of_hours_message set default
    'Thanks for your message! We''re closed right now and will reply {{next_opening}}.',
  alter column lead_capture_enabled set default true,
  alter column lead_fields set default
    '[{"key":"name","label":"Name","question":"May I have your name, please?","type":"text","options":[],"required":true},
      {"key":"need","label":"Looking for","question":"What are you looking for?","type":"text","options":[],"required":false}]'::jsonb,
  alter column lead_intro set default 'Before we continue, a couple of quick questions.',
  alter column lead_done_message set default 'Thank you! Our team will get back to you soon.',
  alter column followups_enabled set default true;

alter table public.assistant_configurations alter column enabled set default true;

-------------------------------------------------------------------------------
-- New workspaces get both settings rows at creation
-------------------------------------------------------------------------------
create function app.create_default_automation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.automation_settings (tenant_id) values (new.id) on conflict (tenant_id) do nothing;
  insert into public.assistant_configurations (tenant_id) values (new.id) on conflict (tenant_id) do nothing;
  return new;
end;
$$;
revoke all on function app.create_default_automation() from public;
create trigger tenants_default_automation after insert on public.tenants
  for each row execute function app.create_default_automation();

-------------------------------------------------------------------------------
-- New WhatsApp Web links start with automated replies on
-------------------------------------------------------------------------------
create function app.baileys_automation_default()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.provider = 'baileys' and new.status <> 'disconnected' then
    new.automation_enabled := true;
  end if;
  return new;
end;
$$;
create trigger whatsapp_connections_baileys_automation_default
  before insert on public.whatsapp_connections
  for each row execute function app.baileys_automation_default();

-------------------------------------------------------------------------------
-- Existing workspaces: switch on once (keeps texts the owner already wrote)
-------------------------------------------------------------------------------
insert into public.automation_settings (tenant_id)
select t.id from public.tenants t on conflict (tenant_id) do nothing;
insert into public.assistant_configurations (tenant_id)
select t.id from public.tenants t on conflict (tenant_id) do nothing;

update public.automation_settings s
   set enabled = true,
       welcome_enabled = true,
       welcome_message = case when btrim(welcome_message) = ''
         then 'Hi {{customer_name}}, welcome to {{business_name}}! How can we help you today?'
         else welcome_message end,
       out_of_hours_enabled = true,
       out_of_hours_message = case when btrim(out_of_hours_message) = ''
         then 'Thanks for your message! We''re closed right now and will reply {{next_opening}}.'
         else out_of_hours_message end,
       lead_fields = case when jsonb_array_length(lead_fields) = 0
         then '[{"key":"name","label":"Name","question":"May I have your name, please?","type":"text","options":[],"required":true},
                {"key":"need","label":"Looking for","question":"What are you looking for?","type":"text","options":[],"required":false}]'::jsonb
         else lead_fields end,
       lead_intro = case when btrim(lead_intro) = ''
         then 'Before we continue, a couple of quick questions.' else lead_intro end,
       lead_done_message = case when btrim(lead_done_message) = ''
         then 'Thank you! Our team will get back to you soon.' else lead_done_message end,
       lead_capture_enabled = true,
       followups_enabled = true;

update public.assistant_configurations set enabled = true where not enabled;

update public.whatsapp_connections set automation_enabled = true
 where provider = 'baileys' and status <> 'disconnected' and not automation_enabled;

-- One audit entry per workspace for the one-off switch.
insert into public.audit_logs (tenant_id, actor_type, action, target_type, target_id, metadata)
select t.id, 'system', 'automation.defaults_on', 'tenant', t.id::text,
       jsonb_build_object('reason', 'platform_default_2026_12_06')
  from public.tenants t;
