-- Phase 7: automation.
--   * automation_settings: master switch, welcome and out-of-hours replies, business
--     hours (workspace time zone), when the AI may answer, lead capture questions,
--     follow-ups. Everything is OFF by default: nothing is sent until a manager
--     turns it on.
--   * keyword_rules: reply / hand over / start lead capture on keywords.
--   * leads: structured answers captured on WhatsApp (one capture at a time per
--     conversation).
--   * contact_consents: append-only ledger of opt-outs, opt-ins and follow-up
--     consent (who, how, evidence). contacts carry the current state.
--   * whatsapp_templates: message templates synced from Meta (created and approved
--     in WhatsApp Manager, never here).
--   * scheduled_messages: follow-ups. Text only inside the 24-hour window; outside
--     it only an APPROVED template, and only with recorded consent. Re-checked at
--     send time; cancelled by opt-out and (optionally) by the customer replying.
--   * automation_runs: dedupe ledger. A unique key per decision makes every
--     automation idempotent under retries and duplicate jobs.
--   * STOP / START are always honoured, even with automation off.

-------------------------------------------------------------------------------
-- Validation helpers (also used by CHECK constraints)
-------------------------------------------------------------------------------
-- {"mon": [["09:00","18:00"]], …}: weekday keys only, ≤4 ranges a day, open < close.
create function app.valid_business_hours(p jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  d record;
  r jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then return false; end if;
  for d in select key, value from jsonb_each(p) loop
    if d.key not in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun') then return false; end if;
    if jsonb_typeof(d.value) <> 'array' or jsonb_array_length(d.value) > 4 then return false; end if;
    for r in select value from jsonb_array_elements(d.value) loop
      if jsonb_typeof(r) <> 'array' or jsonb_array_length(r) <> 2
         or jsonb_typeof(r -> 0) <> 'string' or jsonb_typeof(r -> 1) <> 'string'
         or (r ->> 0) !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
         or (r ->> 1) !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
         or (r ->> 0) >= (r ->> 1) then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end;
$$;

-- [{key, label, question, type, options[], required}], ≤10, unique keys.
create function app.valid_lead_fields(p jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  f jsonb;
  v_keys text[] := '{}';
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 10 then return false; end if;
  for f in select value from jsonb_array_elements(p) loop
    if jsonb_typeof(f) <> 'object'
       or coalesce(f ->> 'key', '') !~ '^[a-z][a-z0-9_]{0,39}$'
       or char_length(coalesce(f ->> 'label', '')) not between 1 and 60
       or char_length(coalesce(f ->> 'question', '')) not between 1 and 300
       or coalesce(f ->> 'type', '') not in ('text', 'phone', 'email', 'number', 'choice')
       or jsonb_typeof(f -> 'options') is distinct from 'array'
       or jsonb_array_length(f -> 'options') > 10
       or jsonb_typeof(f -> 'required') is distinct from 'boolean'
       or ((f ->> 'type') = 'choice' and jsonb_array_length(f -> 'options') < 2)
       or (f ->> 'key') = any (v_keys) then
      return false;
    end if;
    v_keys := array_append(v_keys, f ->> 'key');
  end loop;
  return true;
end;
$$;

-------------------------------------------------------------------------------
-- automation_settings
-------------------------------------------------------------------------------
create table public.automation_settings (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  -- Master switch for welcome, out-of-hours, keyword, lead and follow-up automation.
  -- (Opt-out handling does not depend on it.)
  enabled boolean not null default false,
  welcome_enabled boolean not null default false,
  welcome_message text not null default '' check (char_length(welcome_message) <= 1000),
  out_of_hours_enabled boolean not null default false,
  out_of_hours_message text not null default '' check (char_length(out_of_hours_message) <= 1000),
  business_hours jsonb not null default
    '{"mon":[["09:00","18:00"]],"tue":[["09:00","18:00"]],"wed":[["09:00","18:00"]],"thu":[["09:00","18:00"]],"fri":[["09:00","18:00"]],"sat":[["09:00","13:00"]],"sun":[]}'::jsonb
    check (app.valid_business_hours(business_hours)),
  -- Whole local dates the business is closed (holidays, Poya days).
  closures date[] not null default '{}' check (cardinality(closures) <= 100),
  -- When the assistant (if enabled) may answer: always, only when closed, only when open.
  ai_active_when text not null default 'always'
    check (ai_active_when in ('always', 'outside_hours', 'business_hours')),
  lead_capture_enabled boolean not null default false,
  lead_fields jsonb not null default '[]'::jsonb check (app.valid_lead_fields(lead_fields)),
  lead_intro text not null default '' check (char_length(lead_intro) <= 500),
  lead_done_message text not null default '' check (char_length(lead_done_message) <= 500),
  -- Ask for consent to follow up at the end of a lead capture.
  lead_ask_consent boolean not null default true,
  followups_enabled boolean not null default false,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not welcome_enabled or char_length(btrim(welcome_message)) > 0),
  check (not out_of_hours_enabled or char_length(btrim(out_of_hours_message)) > 0),
  check (not lead_capture_enabled or jsonb_array_length(lead_fields) > 0)
);
create trigger automation_settings_set_updated_at before update on public.automation_settings
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- keyword_rules
-------------------------------------------------------------------------------
create table public.keyword_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  keywords text[] not null check (cardinality(keywords) between 1 and 20),
  action text not null check (action in ('reply', 'handover', 'reply_and_handover', 'start_lead')),
  reply text not null default '' check (char_length(reply) <= 1000),
  enabled boolean not null default true,
  -- Lower runs first; the first matching rule wins.
  position integer not null default 0 check (position between 0 and 1000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (action not in ('reply', 'reply_and_handover') or char_length(btrim(reply)) > 0),
  unique (tenant_id, id)
);
create index keyword_rules_tenant on public.keyword_rules (tenant_id, position, created_at);
create trigger keyword_rules_set_updated_at before update on public.keyword_rules
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- leads
-------------------------------------------------------------------------------
create table public.leads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  contact_id uuid not null,
  conversation_id uuid,
  status text not null default 'new' check (status in ('new', 'qualified', 'won', 'lost')),
  -- {field_key: answer}. Customer text, capped.
  answers jsonb not null default '{}'::jsonb
    check (jsonb_typeof(answers) = 'object' and pg_column_size(answers) <= 16384),
  -- The questions as they were when the capture started (settings may change).
  fields jsonb not null default '[]'::jsonb check (app.valid_lead_fields(fields)),
  capture_status text not null default 'collecting'
    check (capture_status in ('collecting', 'awaiting_consent', 'complete', 'abandoned')),
  capture_step integer not null default 0 check (capture_step between 0 and 10),
  invalid_attempts integer not null default 0 check (invalid_attempts between 0 and 10),
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id) on delete cascade,
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id)
    on delete set null (conversation_id)
);
create unique index leads_one_active_capture on public.leads (tenant_id, conversation_id)
  where capture_status in ('collecting', 'awaiting_consent');
create index leads_tenant_created on public.leads (tenant_id, created_at desc);
create trigger leads_set_updated_at before update on public.leads
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- Consent: current state on contacts, history in contact_consents
-------------------------------------------------------------------------------
alter table public.contacts
  -- The customer agreed to follow-up messages (outside the 24-hour window).
  add column follow_up_consent_at timestamptz,
  -- Meta user_preferences webhook: the customer stopped marketing messages.
  add column marketing_opted_out_at timestamptz;

create table public.contact_consents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  contact_id uuid not null,
  -- all_messages: STOP / START. follow_up: follow-up consent. marketing: Meta preferences.
  purpose text not null check (purpose in ('all_messages', 'follow_up', 'marketing')),
  granted boolean not null,
  source text not null check (source in ('customer_keyword', 'lead_form', 'team', 'meta_preferences')),
  -- How it was obtained (a message id, or the team member's note). No message text.
  evidence text check (char_length(evidence) <= 500),
  actor_user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id) on delete cascade
);
create index contact_consents_contact on public.contact_consents (tenant_id, contact_id, created_at desc);
create trigger contact_consents_no_update before update on public.contact_consents
  for each row execute function app.prevent_audit_mutation();

-------------------------------------------------------------------------------
-- whatsapp_templates (synced from Meta)
-------------------------------------------------------------------------------
create table public.whatsapp_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  connection_id uuid not null,
  meta_template_id text check (char_length(meta_template_id) <= 64),
  name text not null check (name ~ '^[a-z0-9_]+$' and char_length(name) <= 512),
  language text not null check (language ~ '^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,8})?$'),
  category text not null check (category in ('UTILITY', 'MARKETING', 'AUTHENTICATION', 'UNKNOWN')),
  status text not null check (status ~ '^[A-Z_]{1,32}$'),
  body text not null default '' check (char_length(body) <= 1024),
  -- Positional {{n}} parameters in the body.
  param_count integer not null default 0 check (param_count between 0 and 20),
  -- Header media, button or named parameters we cannot fill: not usable for follow-ups.
  supported boolean not null default true,
  synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, connection_id, name, language),
  foreign key (tenant_id, connection_id) references public.whatsapp_connections (tenant_id, id) on delete cascade
);

-------------------------------------------------------------------------------
-- Outbound messages: why it was sent, and template sends
-------------------------------------------------------------------------------
alter table public.messages
  add column purpose text check (purpose in (
    'opt_out_confirmation', 'opt_in_confirmation', 'welcome', 'out_of_hours', 'keyword', 'lead', 'follow_up'
  )),
  -- {name, language, params[]} for type 'template'.
  add column template jsonb check (template is null or (
    jsonb_typeof(template) = 'object' and pg_column_size(template) <= 4096
  )),
  add constraint messages_template_outbound check (template is null or (type = 'template' and direction = 'outbound'));
create index messages_inbound_recent on public.messages (created_at)
  where direction = 'inbound' and source = 'customer';

-------------------------------------------------------------------------------
-- scheduled_messages (follow-ups)
-------------------------------------------------------------------------------
create table public.scheduled_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  conversation_id uuid not null,
  contact_id uuid not null,
  kind text not null check (kind in ('text', 'template')),
  -- Text to send, or the rendered template body (for display).
  body text not null check (char_length(body) between 1 and 4096),
  template_id uuid,
  template_params text[] not null default '{}' check (cardinality(template_params) <= 20),
  send_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'sent', 'cancelled', 'skipped')),
  -- Why it was cancelled or skipped (CUSTOMER_REPLIED, OPTED_OUT, WINDOW_CLOSED, NO_CONSENT, …).
  reason text check (char_length(reason) <= 64),
  cancel_on_reply boolean not null default true,
  -- The outbound message created at send time.
  message_id uuid,
  -- Client idempotency key: the same request never schedules twice.
  request_key text not null check (char_length(request_key) between 8 and 64),
  created_by uuid references auth.users (id) on delete set null,
  cancelled_by uuid references auth.users (id) on delete set null,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, request_key),
  -- A template deleted in Meta leaves template_id null (the send is then skipped).
  constraint scheduled_messages_template_check check (kind = 'template' or template_id is null),
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id) on delete cascade,
  foreign key (tenant_id, contact_id) references public.contacts (tenant_id, id) on delete cascade,
  foreign key (tenant_id, template_id) references public.whatsapp_templates (tenant_id, id) on delete set null (template_id)
);
create index scheduled_messages_due on public.scheduled_messages (send_at) where status = 'scheduled';
create index scheduled_messages_conversation on public.scheduled_messages (tenant_id, conversation_id, send_at);
create trigger scheduled_messages_set_updated_at before update on public.scheduled_messages
  for each row execute function app.set_updated_at();

-------------------------------------------------------------------------------
-- automation_runs (dedupe ledger)
-------------------------------------------------------------------------------
create table public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  -- inbound:<msg>, welcome:<contact>, ooh:<conv>:<closed since>, kw:<rule>:<msg>,
  -- optout:<msg>, optin:<msg>, lead:<msg>, followup:<id>
  dedupe_key text not null check (char_length(dedupe_key) between 3 and 200),
  kind text not null check (kind in (
    'inbound', 'welcome', 'out_of_hours', 'keyword', 'opt_out', 'opt_in', 'lead', 'follow_up'
  )),
  conversation_id uuid,
  message_id uuid,
  outcome text not null check (char_length(outcome) <= 64),
  -- For kind 'inbound': may the AI answer this message?
  ai_allowed boolean,
  created_at timestamptz not null default clock_timestamp(),
  unique (tenant_id, dedupe_key),
  check ((kind = 'inbound') = (ai_allowed is not null))
);
create index automation_runs_tenant_created on public.automation_runs (tenant_id, created_at desc);

-------------------------------------------------------------------------------
-- conversation_events: automation handovers
-------------------------------------------------------------------------------
alter table public.conversation_events drop constraint conversation_events_kind_check;
alter table public.conversation_events add constraint conversation_events_kind_check check (kind in (
  'assigned', 'unassigned', 'status_changed', 'taken_over', 'ai_resumed',
  'handover_agent_reply', 'handover_business_app', 'ai_handover', 'keyword_handover', 'opted_out', 'opted_in'
));

-------------------------------------------------------------------------------
-- Row Level Security
-------------------------------------------------------------------------------
alter table public.automation_settings enable row level security;
alter table public.keyword_rules enable row level security;
alter table public.leads enable row level security;
alter table public.contact_consents enable row level security;
alter table public.whatsapp_templates enable row level security;
alter table public.scheduled_messages enable row level security;
alter table public.automation_runs enable row level security;

revoke all on public.automation_settings, public.keyword_rules, public.leads, public.contact_consents,
  public.whatsapp_templates, public.scheduled_messages, public.automation_runs from anon, authenticated;

-- Users: read-only (writes go through the audited RPCs below).
grant select on public.automation_settings, public.keyword_rules, public.leads, public.contact_consents,
  public.whatsapp_templates, public.scheduled_messages, public.automation_runs to authenticated;
create policy automation_settings_select on public.automation_settings for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy keyword_rules_select on public.keyword_rules for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy leads_select on public.leads for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy contact_consents_select on public.contact_consents for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy whatsapp_templates_select on public.whatsapp_templates for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy scheduled_messages_select on public.scheduled_messages for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy automation_runs_select on public.automation_runs for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));

-- Worker: bound to app.tenant_id.
grant select on public.automation_settings, public.keyword_rules to helixa_worker;
grant select, insert, update on public.leads, public.scheduled_messages to helixa_worker;
grant select, insert on public.contact_consents, public.automation_runs to helixa_worker;
grant select, insert, update, delete on public.whatsapp_templates to helixa_worker;
create policy automation_settings_worker on public.automation_settings for select to helixa_worker
  using (tenant_id = app.worker_tenant());
create policy keyword_rules_worker on public.keyword_rules for select to helixa_worker
  using (tenant_id = app.worker_tenant());
create policy leads_worker on public.leads for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy scheduled_messages_worker on public.scheduled_messages for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy contact_consents_worker on public.contact_consents for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy automation_runs_worker on public.automation_runs for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
create policy whatsapp_templates_worker on public.whatsapp_templates for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());

grant all on public.automation_settings, public.keyword_rules, public.leads, public.contact_consents,
  public.whatsapp_templates, public.scheduled_messages, public.automation_runs to service_role;

-------------------------------------------------------------------------------
-- Internal: opt-out / opt-in and consent (state + ledger + side effects)
-------------------------------------------------------------------------------
create function app.apply_opt_out(
  p_tenant uuid, p_contact uuid, p_out boolean, p_source text, p_evidence text, p_actor uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_contact public.contacts;
begin
  select * into v_contact from public.contacts c
   where c.id = p_contact and c.tenant_id = p_tenant for update;
  if v_contact.id is null then return false; end if;
  -- Idempotent: nothing to change, nothing recorded.
  if (v_contact.opted_out_at is not null) = p_out then return false; end if;

  update public.contacts
     set opted_out_at = case when p_out then now() else null end
   where id = p_contact;
  insert into public.contact_consents (tenant_id, contact_id, purpose, granted, source, evidence, actor_user_id)
  values (p_tenant, p_contact, 'all_messages', not p_out, p_source, left(p_evidence, 500), p_actor);
  if p_out then
    update public.scheduled_messages
       set status = 'cancelled', reason = 'OPTED_OUT', processed_at = now()
     where tenant_id = p_tenant and contact_id = p_contact and status = 'scheduled';
    update public.leads
       set capture_status = 'abandoned'
     where tenant_id = p_tenant and contact_id = p_contact
       and capture_status in ('collecting', 'awaiting_consent');
  end if;
  insert into public.conversation_events (tenant_id, conversation_id, kind, actor_user_id, metadata)
  select p_tenant, cv.id, case when p_out then 'opted_out' else 'opted_in' end, p_actor,
         jsonb_build_object('source', p_source)
    from public.conversations cv
   where cv.tenant_id = p_tenant and cv.contact_id = p_contact
   order by cv.last_message_at desc nulls last
   limit 1;
  return true;
end;
$$;
revoke all on function app.apply_opt_out(uuid, uuid, boolean, text, text, uuid) from public, anon, authenticated;

create function app.apply_follow_up_consent(
  p_tenant uuid, p_contact uuid, p_granted boolean, p_source text, p_evidence text, p_actor uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_contact public.contacts;
begin
  select * into v_contact from public.contacts c
   where c.id = p_contact and c.tenant_id = p_tenant for update;
  if v_contact.id is null then return false; end if;
  if p_granted and v_contact.opted_out_at is not null then return false; end if;
  if (v_contact.follow_up_consent_at is not null) = p_granted then return false; end if;
  update public.contacts
     set follow_up_consent_at = case when p_granted then now() else null end
   where id = p_contact;
  insert into public.contact_consents (tenant_id, contact_id, purpose, granted, source, evidence, actor_user_id)
  values (p_tenant, p_contact, 'follow_up', p_granted, p_source, left(p_evidence, 500), p_actor);
  if not p_granted then
    -- Template follow-ups relied on the consent; text ones inside the window did not.
    update public.scheduled_messages
       set status = 'cancelled', reason = 'CONSENT_WITHDRAWN', processed_at = now()
     where tenant_id = p_tenant and contact_id = p_contact and status = 'scheduled' and kind = 'template';
  end if;
  return true;
end;
$$;
revoke all on function app.apply_follow_up_consent(uuid, uuid, boolean, text, text, uuid)
  from public, anon, authenticated;

-------------------------------------------------------------------------------
-- Worker wrappers (tenant-bound: the worker can only touch its own tenant)
-------------------------------------------------------------------------------
create function app.worker_set_opt_out(p_contact uuid, p_out boolean, p_source text, p_evidence text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if app.worker_tenant() is null then
    raise exception using errcode = '42501', message = 'No tenant bound.';
  end if;
  if p_source not in ('customer_keyword', 'meta_preferences') then
    raise exception using errcode = '22023', message = 'Unknown source.';
  end if;
  return app.apply_opt_out(app.worker_tenant(), p_contact, p_out, p_source, p_evidence);
end;
$$;
revoke all on function app.worker_set_opt_out(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function app.worker_set_opt_out(uuid, boolean, text, text) to helixa_worker;

create function app.worker_set_follow_up_consent(p_contact uuid, p_granted boolean, p_evidence text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if app.worker_tenant() is null then
    raise exception using errcode = '42501', message = 'No tenant bound.';
  end if;
  return app.apply_follow_up_consent(app.worker_tenant(), p_contact, p_granted, 'lead_form', p_evidence);
end;
$$;
revoke all on function app.worker_set_follow_up_consent(uuid, boolean, text) from public, anon, authenticated;
grant execute on function app.worker_set_follow_up_consent(uuid, boolean, text) to helixa_worker;

-- Meta user_preferences: marketing stop / resume (ledger + state; idempotent).
create function app.worker_set_marketing_preference(p_contact uuid, p_stopped boolean, p_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := app.worker_tenant();
  v_contact public.contacts;
begin
  if v_tenant is null then
    raise exception using errcode = '42501', message = 'No tenant bound.';
  end if;
  select * into v_contact from public.contacts c where c.id = p_contact and c.tenant_id = v_tenant for update;
  if v_contact.id is null or (v_contact.marketing_opted_out_at is not null) = p_stopped then return false; end if;
  update public.contacts set marketing_opted_out_at = case when p_stopped then coalesce(p_at, now()) end
   where id = p_contact;
  insert into public.contact_consents (tenant_id, contact_id, purpose, granted, source)
  values (v_tenant, p_contact, 'marketing', not p_stopped, 'meta_preferences');
  if p_stopped then
    update public.scheduled_messages f
       set status = 'cancelled', reason = 'MARKETING_OPTED_OUT', processed_at = now()
      from public.whatsapp_templates t
     where f.tenant_id = v_tenant and f.contact_id = p_contact and f.status = 'scheduled'
       and t.id = f.template_id and t.category = 'MARKETING';
  end if;
  return true;
end;
$$;
revoke all on function app.worker_set_marketing_preference(uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function app.worker_set_marketing_preference(uuid, boolean, timestamptz) to helixa_worker;

-------------------------------------------------------------------------------
-- Worker: queue an automated text (inside the 24-hour window only, never to an
-- opted-out contact except the opt-out confirmation itself). Returns null if not
-- allowed.
-------------------------------------------------------------------------------
create function app.automation_message(p_conversation uuid, p_body text, p_purpose text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conv public.conversations;
  v_opted_out timestamptz;
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
begin
  if p_purpose not in ('opt_out_confirmation', 'opt_in_confirmation', 'welcome', 'out_of_hours', 'keyword', 'lead') then
    raise exception using errcode = '22023', message = 'Unknown purpose.';
  end if;
  if char_length(v_body) not between 1 and 4096 then return null; end if;
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if v_conv.id is null
     or v_conv.last_inbound_at is null or v_conv.last_inbound_at < now() - interval '24 hours' then
    return null;
  end if;
  select ct.opted_out_at into v_opted_out from public.contacts ct where ct.id = v_conv.contact_id;
  if v_opted_out is not null and p_purpose <> 'opt_out_confirmation' then return null; end if;

  insert into public.messages (tenant_id, conversation_id, direction, source, type, body, status, purpose)
  values (v_conv.tenant_id, v_conv.id, 'outbound', 'system', 'text', v_body, 'pending', p_purpose)
  returning id into v_id;
  update public.conversations
     set last_message_at = now(), last_message_preview = left(v_body, 200)
   where id = v_conv.id;
  return v_id;
end;
$$;
revoke all on function app.automation_message(uuid, text, text) from public, anon, authenticated;
grant execute on function app.automation_message(uuid, text, text) to helixa_worker;

-- Worker: a keyword rule hands the conversation to the team (no-op if already human).
create function app.automation_handover(p_conversation uuid, p_rule uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conv public.conversations;
begin
  select * into v_conv from public.conversations c where c.id = p_conversation for update;
  if v_conv.id is null or v_conv.control_mode <> 'ai' then return false; end if;
  update public.conversations set control_mode = 'human', version = version + 1 where id = v_conv.id;
  insert into public.conversation_events (tenant_id, conversation_id, kind, metadata)
  values (v_conv.tenant_id, v_conv.id, 'keyword_handover', jsonb_build_object('rule_id', p_rule));
  return true;
end;
$$;
revoke all on function app.automation_handover(uuid, uuid) from public, anon, authenticated;
grant execute on function app.automation_handover(uuid, uuid) to helixa_worker;

-------------------------------------------------------------------------------
-- A customer reply cancels follow-ups marked cancel_on_reply.
-------------------------------------------------------------------------------
create function app.cancel_follow_ups_on_reply()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.scheduled_messages
     set status = 'cancelled', reason = 'CUSTOMER_REPLIED', processed_at = now()
   where tenant_id = new.tenant_id and conversation_id = new.conversation_id
     and status = 'scheduled' and cancel_on_reply;
  return null;
end;
$$;
create trigger messages_cancel_follow_ups after insert on public.messages
  for each row when (new.direction = 'inbound' and new.source = 'customer')
  execute function app.cancel_follow_ups_on_reply();

-------------------------------------------------------------------------------
-- Worker: send a due follow-up. Every rule is checked again at send time, under
-- the follow-up's row lock, so a follow-up is sent at most once and never after
-- an opt-out, a withdrawn consent, or a closed window.
-------------------------------------------------------------------------------
create function app.claim_follow_up(p_id uuid)
returns table (outcome text, message_id uuid)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_f public.scheduled_messages;
  v_conv public.conversations;
  v_contact public.contacts;
  v_settings public.automation_settings;
  v_tpl public.whatsapp_templates;
  v_reason text;
  v_msg uuid;
begin
  select * into v_f from public.scheduled_messages s where s.id = p_id for update;
  if v_f.id is null or v_f.status <> 'scheduled' then
    return query select 'noop'::text, null::uuid; return;
  end if;
  if v_f.send_at > now() + interval '30 seconds' then
    return query select 'not_due'::text, null::uuid; return;
  end if;
  select * into v_conv from public.conversations c where c.id = v_f.conversation_id for update;
  select * into v_contact from public.contacts ct where ct.id = v_f.contact_id;
  select * into v_settings from public.automation_settings a where a.tenant_id = v_f.tenant_id;
  if v_f.template_id is not null then
    select * into v_tpl from public.whatsapp_templates t where t.id = v_f.template_id;
  end if;

  v_reason := case
    when v_settings.tenant_id is null or not v_settings.enabled or not v_settings.followups_enabled then 'DISABLED'
    when v_contact.opted_out_at is not null then 'OPTED_OUT'
    when v_f.send_at < now() - interval '1 day' then 'STALE'
    when v_f.kind = 'text' and (v_conv.last_inbound_at is null
                                or v_conv.last_inbound_at < now() - interval '24 hours') then 'WINDOW_CLOSED'
    when v_f.kind = 'template' and v_tpl.id is null then 'TEMPLATE_DELETED'
    when v_f.kind = 'template' and (v_tpl.status <> 'APPROVED' or not v_tpl.supported
                                    or v_tpl.param_count <> cardinality(v_f.template_params)) then 'TEMPLATE_NOT_APPROVED'
    when v_f.kind = 'template' and v_contact.follow_up_consent_at is null then 'NO_CONSENT'
    when v_f.kind = 'template' and v_tpl.category = 'MARKETING'
         and v_contact.marketing_opted_out_at is not null then 'MARKETING_OPTED_OUT'
    else null
  end;
  if v_reason is not null then
    update public.scheduled_messages set status = 'skipped', reason = v_reason, processed_at = now()
     where id = v_f.id;
    insert into public.automation_runs (tenant_id, dedupe_key, kind, conversation_id, outcome)
    values (v_f.tenant_id, 'followup:' || v_f.id, 'follow_up', v_f.conversation_id, lower(v_reason))
    on conflict (tenant_id, dedupe_key) do nothing;
    return query select 'skipped:' || v_reason, null::uuid; return;
  end if;

  insert into public.messages
    (tenant_id, conversation_id, direction, source, type, body, status, purpose, template, sent_by_user_id)
  values (
    v_f.tenant_id, v_f.conversation_id, 'outbound', 'system',
    case when v_f.kind = 'template' then 'template' else 'text' end,
    v_f.body, 'pending', 'follow_up',
    case when v_f.kind = 'template' then jsonb_build_object(
      'name', v_tpl.name, 'language', v_tpl.language, 'params', to_jsonb(v_f.template_params)) end,
    v_f.created_by
  )
  returning id into v_msg;
  update public.scheduled_messages set status = 'sent', message_id = v_msg, processed_at = now()
   where id = v_f.id;
  update public.conversations
     set last_message_at = now(), last_message_preview = left(v_f.body, 200)
   where id = v_f.conversation_id;
  insert into public.automation_runs (tenant_id, dedupe_key, kind, conversation_id, message_id, outcome)
  values (v_f.tenant_id, 'followup:' || v_f.id, 'follow_up', v_f.conversation_id, v_msg, 'sent')
  on conflict (tenant_id, dedupe_key) do nothing;
  return query select 'sent'::text, v_msg;
end;
$$;
revoke all on function app.claim_follow_up(uuid) from public, anon, authenticated;
grant execute on function app.claim_follow_up(uuid) to helixa_worker;

-------------------------------------------------------------------------------
-- Sweepers
-------------------------------------------------------------------------------
-- Customer messages whose automation job was lost, and follow-ups that are due.
create function app.automation_due_work()
returns table (kind text, tenant_id uuid, ref_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  (select 'inbound'::text, m.tenant_id, m.id from public.messages m
    where m.direction = 'inbound' and m.source = 'customer'
      and m.created_at between now() - interval '30 minutes' and now() - interval '1 minute'
      and not exists (select 1 from public.automation_runs r
                       where r.tenant_id = m.tenant_id and r.dedupe_key = 'inbound:' || m.id::text)
    limit 300)
  union all
  (select 'followup'::text, f.tenant_id, f.id from public.scheduled_messages f
    where f.status = 'scheduled' and f.send_at <= now()
    order by f.send_at
    limit 300);
$$;
revoke all on function app.automation_due_work() from public, anon, authenticated;
grant execute on function app.automation_due_work() to helixa_worker, service_role;

-- AI sweeper: only messages the automation step cleared for the AI.
create or replace function app.ai_due_work()
returns table (tenant_id uuid, conversation_id uuid, message_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select c.tenant_id, c.id, m.id
    from public.conversations c
    join public.assistant_configurations a on a.tenant_id = c.tenant_id and a.enabled
    cross join lateral (
      select mm.id, mm.source from public.messages mm
       where mm.tenant_id = c.tenant_id and mm.conversation_id = c.id and mm.direction = 'inbound'
       order by mm.occurred_at desc, mm.created_at desc limit 1
    ) m
   where c.control_mode = 'ai' and c.status <> 'resolved'
     and c.last_inbound_at between now() - interval '30 minutes' and now() - interval '1 minute'
     and m.source = 'customer'
     and exists (select 1 from public.automation_runs r
                  where r.tenant_id = c.tenant_id and r.dedupe_key = 'inbound:' || m.id::text and r.ai_allowed)
     and not exists (select 1 from public.ai_usage_records u
                      where u.tenant_id = c.tenant_id and u.kind = 'reply' and u.trigger_message_id = m.id)
   limit 200;
$$;

-------------------------------------------------------------------------------
-- User RPCs: settings (automation.manage: owner, admin, supervisor)
-------------------------------------------------------------------------------
create function app.require_automation_manager(p_tenant uuid)
returns void
language plpgsql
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
revoke all on function app.require_automation_manager(uuid) from public, anon, authenticated;

create function public.update_automation_settings(
  p_tenant uuid,
  p_enabled boolean,
  p_welcome_enabled boolean,
  p_welcome_message text,
  p_out_of_hours_enabled boolean,
  p_out_of_hours_message text,
  p_ai_active_when text,
  p_business_hours jsonb,
  p_closures date[],
  p_followups_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before public.automation_settings;
  v_after public.automation_settings;
  v_changed text[] := '{}';
begin
  perform app.require_automation_manager(p_tenant);
  select * into v_before from public.automation_settings where tenant_id = p_tenant for update;

  insert into public.automation_settings as a (
    tenant_id, enabled, welcome_enabled, welcome_message, out_of_hours_enabled, out_of_hours_message,
    ai_active_when, business_hours, closures, followups_enabled, updated_by
  ) values (
    p_tenant, coalesce(p_enabled, false), coalesce(p_welcome_enabled, false), btrim(coalesce(p_welcome_message, '')),
    coalesce(p_out_of_hours_enabled, false), btrim(coalesce(p_out_of_hours_message, '')),
    p_ai_active_when, p_business_hours,
    coalesce((select array_agg(distinct d order by d) from unnest(p_closures) d where d is not null), '{}'),
    coalesce(p_followups_enabled, false), auth.uid()
  )
  on conflict (tenant_id) do update set
    enabled = excluded.enabled,
    welcome_enabled = excluded.welcome_enabled,
    welcome_message = excluded.welcome_message,
    out_of_hours_enabled = excluded.out_of_hours_enabled,
    out_of_hours_message = excluded.out_of_hours_message,
    ai_active_when = excluded.ai_active_when,
    business_hours = excluded.business_hours,
    closures = excluded.closures,
    followups_enabled = excluded.followups_enabled,
    updated_by = excluded.updated_by
  returning * into v_after;

  if v_before.tenant_id is null then
    v_changed := array['created'];
  else
    if v_before.welcome_enabled is distinct from v_after.welcome_enabled
       or v_before.welcome_message is distinct from v_after.welcome_message then
      v_changed := array_append(v_changed, 'welcome');
    end if;
    if v_before.out_of_hours_enabled is distinct from v_after.out_of_hours_enabled
       or v_before.out_of_hours_message is distinct from v_after.out_of_hours_message then
      v_changed := array_append(v_changed, 'out_of_hours');
    end if;
    if v_before.business_hours is distinct from v_after.business_hours
       or v_before.closures is distinct from v_after.closures then
      v_changed := array_append(v_changed, 'business_hours');
    end if;
    if v_before.ai_active_when is distinct from v_after.ai_active_when then
      v_changed := array_append(v_changed, 'ai_active_when');
    end if;
    if v_before.followups_enabled is distinct from v_after.followups_enabled then
      v_changed := array_append(v_changed, 'follow_ups');
    end if;
  end if;
  if cardinality(v_changed) > 0 then
    perform app.audit(p_tenant, 'automation.updated', 'automation', p_tenant::text,
                      jsonb_build_object('fields', to_jsonb(v_changed)));
  end if;
  if coalesce(v_before.enabled, false) is distinct from v_after.enabled then
    perform app.audit(p_tenant, case when v_after.enabled then 'automation.enabled' else 'automation.disabled' end,
                      'automation', p_tenant::text);
  end if;
end;
$$;

create function public.update_lead_capture(
  p_tenant uuid, p_enabled boolean, p_fields jsonb, p_intro text, p_done_message text, p_ask_consent boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_automation_manager(p_tenant);
  insert into public.automation_settings as a (
    tenant_id, lead_capture_enabled, lead_fields, lead_intro, lead_done_message, lead_ask_consent, updated_by
  ) values (
    p_tenant, coalesce(p_enabled, false), coalesce(p_fields, '[]'::jsonb), btrim(coalesce(p_intro, '')),
    btrim(coalesce(p_done_message, '')), coalesce(p_ask_consent, true), auth.uid()
  )
  on conflict (tenant_id) do update set
    lead_capture_enabled = excluded.lead_capture_enabled,
    lead_fields = excluded.lead_fields,
    lead_intro = excluded.lead_intro,
    lead_done_message = excluded.lead_done_message,
    lead_ask_consent = excluded.lead_ask_consent,
    updated_by = excluded.updated_by;
  perform app.audit(p_tenant, 'automation.lead_capture_updated', 'automation', p_tenant::text,
                    jsonb_build_object('enabled', coalesce(p_enabled, false),
                                       'questions', jsonb_array_length(coalesce(p_fields, '[]'::jsonb))));
end;
$$;

create function public.save_keyword_rule(
  p_tenant uuid, p_id uuid, p_name text, p_keywords text[], p_action text, p_reply text,
  p_enabled boolean, p_position integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_keywords text[];
begin
  perform app.require_automation_manager(p_tenant);
  select coalesce(array_agg(distinct btrim(k)), '{}') into v_keywords
    from unnest(p_keywords) k where btrim(coalesce(k, '')) <> '';
  if exists (select 1 from unnest(v_keywords) k where char_length(k) > 60
               or lower(k) in ('stop', 'stop all', 'unsubscribe', 'start', 'unstop', 'opt out', 'opt in')) then
    raise exception using errcode = '22023', message = 'Keywords must be 1–60 characters; STOP and START are reserved.';
  end if;

  if p_id is null then
    if (select count(*) from public.keyword_rules r where r.tenant_id = p_tenant) >= 50 then
      raise exception using errcode = 'HX021', message = 'Too many keyword rules.';
    end if;
    insert into public.keyword_rules (tenant_id, name, keywords, action, reply, enabled, position, created_by)
    values (p_tenant, btrim(p_name), v_keywords, p_action, btrim(coalesce(p_reply, '')),
            coalesce(p_enabled, true), coalesce(p_position, 0), auth.uid())
    returning id into v_id;
    perform app.audit(p_tenant, 'automation.rule_created', 'keyword_rule', v_id::text,
                      jsonb_build_object('action', p_action));
  else
    update public.keyword_rules
       set name = btrim(p_name), keywords = v_keywords, action = p_action, reply = btrim(coalesce(p_reply, '')),
           enabled = coalesce(p_enabled, true), position = coalesce(p_position, 0)
     where id = p_id and tenant_id = p_tenant
    returning id into v_id;
    if v_id is null then
      raise exception using errcode = 'HX003', message = 'Not allowed.';
    end if;
    perform app.audit(p_tenant, 'automation.rule_updated', 'keyword_rule', v_id::text,
                      jsonb_build_object('action', p_action, 'enabled', coalesce(p_enabled, true)));
  end if;
  return v_id;
end;
$$;

create function public.delete_keyword_rule(p_rule uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  select r.tenant_id into v_tenant from public.keyword_rules r where r.id = p_rule;
  if v_tenant is null then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  perform app.require_automation_manager(v_tenant);
  delete from public.keyword_rules where id = p_rule;
  perform app.audit(v_tenant, 'automation.rule_deleted', 'keyword_rule', p_rule::text);
end;
$$;

-------------------------------------------------------------------------------
-- User RPCs: contacts, consent, leads
-------------------------------------------------------------------------------
-- Any team member who can reply may record that a customer asked to stop (always
-- safe). Opting back in is the customer's own action (START), never the team's.
create function public.mark_contact_opted_out(p_contact uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  select c.tenant_id into v_tenant from public.contacts c where c.id = p_contact;
  if v_tenant is null or auth.uid() is null
     or not app.has_role(v_tenant, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(v_tenant) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  if app.apply_opt_out(v_tenant, p_contact, true, 'team', nullif(btrim(coalesce(p_note, '')), ''), auth.uid()) then
    perform app.audit(v_tenant, 'contact.opted_out', 'contact', p_contact::text);
  end if;
end;
$$;

-- Supervisors and up record (or withdraw) follow-up consent the customer gave
-- outside WhatsApp, with a note on how it was obtained.
create function public.record_follow_up_consent(p_contact uuid, p_granted boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_note text := btrim(coalesce(p_note, ''));
begin
  select c.tenant_id into v_tenant from public.contacts c where c.id = p_contact;
  if v_tenant is null then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  perform app.require_automation_manager(v_tenant);
  if p_granted and char_length(v_note) not between 5 and 500 then
    raise exception using errcode = '22023', message = 'Describe how the customer agreed (5–500 characters).';
  end if;
  if p_granted and exists (select 1 from public.contacts c where c.id = p_contact and c.opted_out_at is not null) then
    raise exception using errcode = 'HX015', message = 'This contact has opted out.';
  end if;
  if app.apply_follow_up_consent(v_tenant, p_contact, coalesce(p_granted, false), 'team',
                                 nullif(v_note, ''), auth.uid()) then
    perform app.audit(v_tenant, case when p_granted then 'contact.consent_recorded' else 'contact.consent_withdrawn' end,
                      'contact', p_contact::text);
  end if;
end;
$$;

create function public.update_lead_status(p_lead uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lead public.leads;
begin
  select * into v_lead from public.leads l where l.id = p_lead for update;
  if v_lead.id is null or auth.uid() is null
     or not app.has_role(v_lead.tenant_id, array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if not app.is_tenant_active(v_lead.tenant_id) then
    raise exception using errcode = 'HX011', message = 'Workspace is not active.';
  end if;
  if v_lead.status = p_status then return; end if;
  update public.leads set status = p_status, updated_by = auth.uid() where id = p_lead;
  perform app.audit(v_lead.tenant_id, 'lead.status_changed', 'lead', p_lead::text,
                    jsonb_build_object('from', v_lead.status, 'to', p_status));
end;
$$;

-------------------------------------------------------------------------------
-- User RPCs: follow-ups (anyone who can reply)
-------------------------------------------------------------------------------
create function public.schedule_follow_up(
  p_conversation uuid,
  p_send_at timestamptz,
  p_body text,
  p_template uuid,
  p_params text[],
  p_cancel_on_reply boolean,
  p_request_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conv public.conversations;
  v_contact public.contacts;
  v_tpl public.whatsapp_templates;
  v_body text := btrim(coalesce(p_body, ''));
  v_params text[] := coalesce(p_params, '{}');
  v_id uuid;
  i integer;
begin
  v_conv := app.lock_conversation_for(p_conversation,
    array['owner', 'admin', 'supervisor', 'agent']::public.tenant_role[]);

  -- Idempotent: the same request returns the follow-up it already created.
  select s.id into v_id from public.scheduled_messages s
   where s.tenant_id = v_conv.tenant_id and s.request_key = p_request_key;
  if v_id is not null then return v_id; end if;

  if not exists (select 1 from public.automation_settings a
                  where a.tenant_id = v_conv.tenant_id and a.enabled and a.followups_enabled) then
    raise exception using errcode = 'HX022', message = 'Follow-ups are turned off.';
  end if;
  select * into v_contact from public.contacts ct where ct.id = v_conv.contact_id;
  if v_contact.opted_out_at is not null then
    raise exception using errcode = 'HX015', message = 'This contact has opted out.';
  end if;
  if p_send_at is null or p_send_at < now() + interval '1 minute' or p_send_at > now() + interval '30 days' then
    raise exception using errcode = '22023', message = 'Pick a time between 1 minute and 30 days from now.';
  end if;
  if (select count(*) from public.scheduled_messages s
       where s.tenant_id = v_conv.tenant_id and s.conversation_id = v_conv.id and s.status = 'scheduled') >= 5 then
    raise exception using errcode = 'HX023', message = 'Too many scheduled follow-ups.';
  end if;

  if p_template is null then
    -- Free text is only allowed inside the customer service window.
    if char_length(v_body) not between 1 and 4096 then
      raise exception using errcode = '22023', message = 'Message must be 1–4096 characters.';
    end if;
    if v_conv.last_inbound_at is null or p_send_at > v_conv.last_inbound_at + interval '24 hours' then
      raise exception using errcode = 'HX013', message = 'Outside the 24-hour reply window.';
    end if;
  else
    select * into v_tpl from public.whatsapp_templates t
     where t.id = p_template and t.tenant_id = v_conv.tenant_id and t.connection_id = v_conv.connection_id;
    if v_tpl.id is null or v_tpl.status <> 'APPROVED' or not v_tpl.supported
       or v_tpl.category not in ('UTILITY', 'MARKETING') then
      raise exception using errcode = 'HX024', message = 'That template is not approved for use.';
    end if;
    if cardinality(v_params) <> v_tpl.param_count
       or exists (select 1 from unnest(v_params) x
                   where char_length(btrim(coalesce(x, ''))) not between 1 and 200 or x ~ '[\n\t]|\s{5,}') then
      raise exception using errcode = '22023', message = 'Fill in every template value (no line breaks).';
    end if;
    if v_contact.follow_up_consent_at is null then
      raise exception using errcode = 'HX025', message = 'No follow-up consent recorded.';
    end if;
    if v_tpl.category = 'MARKETING' and v_contact.marketing_opted_out_at is not null then
      raise exception using errcode = 'HX026', message = 'The customer stopped marketing messages.';
    end if;
    v_body := v_tpl.body;
    for i in 1 .. coalesce(array_length(v_params, 1), 0) loop
      v_body := replace(v_body, '{{' || i || '}}', btrim(v_params[i]));
    end loop;
    v_params := (select coalesce(array_agg(btrim(x) order by n), '{}') from unnest(v_params) with ordinality u(x, n));
  end if;

  insert into public.scheduled_messages (
    tenant_id, conversation_id, contact_id, kind, body, template_id, template_params, send_at,
    cancel_on_reply, request_key, created_by
  ) values (
    v_conv.tenant_id, v_conv.id, v_conv.contact_id, case when p_template is null then 'text' else 'template' end,
    left(v_body, 4096), p_template, case when p_template is null then '{}' else v_params end, p_send_at,
    coalesce(p_cancel_on_reply, true), p_request_key, v_uid
  )
  returning id into v_id;
  perform app.audit(v_conv.tenant_id, 'followup.scheduled', 'conversation', v_conv.id::text,
                    jsonb_build_object('follow_up_id', v_id, 'kind',
                                       case when p_template is null then 'text' else 'template' end,
                                       'send_at', p_send_at));
  return v_id;
end;
$$;

create function public.cancel_follow_up(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f public.scheduled_messages;
begin
  select * into v_f from public.scheduled_messages s where s.id = p_id for update;
  if v_f.id is null or auth.uid() is null
     or not (app.has_role(v_f.tenant_id, array['owner', 'admin', 'supervisor']::public.tenant_role[])
             or (v_f.created_by = auth.uid()
                 and app.has_role(v_f.tenant_id, array['agent']::public.tenant_role[]))) then
    raise exception using errcode = 'HX003', message = 'Not allowed.';
  end if;
  if v_f.status <> 'scheduled' then return; end if;
  update public.scheduled_messages
     set status = 'cancelled', reason = 'CANCELLED_BY_TEAM', cancelled_by = auth.uid(), processed_at = now()
   where id = p_id;
  perform app.audit(v_f.tenant_id, 'followup.cancelled', 'conversation', v_f.conversation_id::text,
                    jsonb_build_object('follow_up_id', p_id));
end;
$$;

revoke all on function
  public.update_automation_settings(uuid, boolean, boolean, text, boolean, text, text, jsonb, date[], boolean),
  public.update_lead_capture(uuid, boolean, jsonb, text, text, boolean),
  public.save_keyword_rule(uuid, uuid, text, text[], text, text, boolean, integer),
  public.delete_keyword_rule(uuid),
  public.mark_contact_opted_out(uuid, text),
  public.record_follow_up_consent(uuid, boolean, text),
  public.update_lead_status(uuid, text),
  public.schedule_follow_up(uuid, timestamptz, text, uuid, text[], boolean, text),
  public.cancel_follow_up(uuid)
from public, anon;
grant execute on function
  public.update_automation_settings(uuid, boolean, boolean, text, boolean, text, text, jsonb, date[], boolean),
  public.update_lead_capture(uuid, boolean, jsonb, text, text, boolean),
  public.save_keyword_rule(uuid, uuid, text, text[], text, text, boolean, integer),
  public.delete_keyword_rule(uuid),
  public.mark_contact_opted_out(uuid, text),
  public.record_follow_up_consent(uuid, boolean, text),
  public.update_lead_status(uuid, text),
  public.schedule_follow_up(uuid, timestamptz, text, uuid, text[], boolean, text),
  public.cancel_follow_up(uuid)
to authenticated;
