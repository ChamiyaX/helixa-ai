# Helixa AI — Database Schema & Tenant Isolation

_Last updated: 2026-12-04 (Phase 0 design; tables are created by migrations in the phase noted)_

## 1. Conventions
- PostgreSQL (Supabase). Migrations live in `supabase/migrations/` and are applied with the Supabase CLI.
- Primary keys are `uuid` (v7 where generated in app code, `gen_random_uuid()` in SQL).
- Every table has `created_at timestamptz not null default now()`. Mutable tables also have `updated_at`, maintained by a trigger.
- **Every tenant-owned table has `tenant_id uuid not null`**, a foreign key to `tenants(id)`, and `unique (tenant_id, id)`.
- **Composite foreign keys** `(tenant_id, parent_id) → parent(tenant_id, id)` make cross-tenant references impossible at the database level.
- Every list query is backed by an index starting with `tenant_id`.
- Enums are Postgres enums or check constraints, mirrored in `packages/core`.
- Soft delete (`deleted_at`) is used only where retention or audit requires it.

## 2. Isolation model
| Layer | Mechanism |
|---|---|
| Database (user requests) | RLS on every tenant table via helper functions; the `authenticated` role only sees member tenants |
| Database (workers) | Dedicated `helixa_worker` role; policies check `current_setting('app.tenant_id', true)::uuid`, set per job with `SET LOCAL` |
| Service role | Only for cross-tenant routing lookups (webhook → tenant), platform reports and credential decryption, in small audited modules |
| API | `/t/[slug]` resolved server-side; `requireTenantRole(slug, permission)` on every handler/action; client tenant IDs ignored |
| Storage | Object paths `tenant/<tenant_id>/…`; storage RLS checks membership of the path's tenant |
| Cache / queue | Redis keys `t:<tenant_id>:…`; job payloads carry `tenantId`, re-validated in the worker |
| Vector search | Query function requires `p_tenant_id` and filters `tenant_id`, plus permitted `source_id`s |

### Helper functions (schema `app`, `SECURITY DEFINER`, `STABLE`, `search_path = ''`)
- `app.current_user_id()`: `auth.uid()`.
- `app.is_member(tid uuid) → bool`
- `app.has_role(tid uuid, roles app.tenant_role[]) → bool`
- `app.is_platform_admin() → bool`: requires a `platform_admins` row **and** `aal2` in the JWT.
- `app.has_support_grant(tid uuid) → bool`: active, unexpired `support_access_grants` row.
- `app.worker_tenant() → uuid`: `current_setting('app.tenant_id', true)::uuid`.

Typical policy:
```sql
create policy conversations_select on conversations for select to authenticated
  using (app.is_member(tenant_id) or app.has_support_grant(tenant_id));
create policy conversations_worker on conversations for all to helixa_worker
  using (tenant_id = app.worker_tenant()) with check (tenant_id = app.worker_tenant());
```

## 3. Roles
- **Platform:** `platform_admin`, `platform_support`.
- **Tenant** (`app.tenant_role`): `owner`, `admin`, `supervisor`, `agent`, `viewer`.

| Capability | owner | admin | supervisor | agent | viewer |
|---|:-:|:-:|:-:|:-:|:-:|
| Billing, delete tenant, transfer ownership | ✓ | | | | |
| Manage members, WhatsApp connection, assistant config | ✓ | ✓ | | | |
| Knowledge base, automation | ✓ | ✓ | ✓ | | |
| Assign conversations, resume AI | ✓ | ✓ | ✓ | | |
| Reply, take over, internal notes | ✓ | ✓ | ✓ | ✓ | |
| Read dashboards and conversations | ✓ | ✓ | ✓ | ✓ | ✓ |

The matrix is defined once in `packages/core/rbac.ts`, enforced again in SQL policies, and tests keep the two in sync.

## 4. Tables

### 4.1 Identity & tenancy (Phase 1)
| Table | Key columns | Notes |
|---|---|---|
| `profiles` | `id` (= auth.users.id), `display_name`, `locale` | Created by trigger on signup |
| `tenants` | `slug` unique, `name`, `status` (active/suspended/deleting), `data_region` | |
| `tenant_memberships` | `tenant_id`, `user_id`, `role`, unique(tenant_id,user_id) | At least one owner per tenant (trigger) |
| `tenant_invitations` | `tenant_id`, `email`, `role`, `token_hash`, `expires_at`, `accepted_at` | Token stored hashed only |
| `tenant_settings` | `tenant_id` PK, `timezone`, `default_language`, `echo_handover_enabled`, `meta_billing_mode` | |
| `onboarding_progress` | `tenant_id`, `step`, `completed_at` | |
| `platform_admins` | `user_id`, `role` | No tenant_id; writable only by migration/service |
| `support_access_grants` | `tenant_id`, `admin_user_id`, `reason`, `expires_at`, `revoked_at` | Content access for support |
| `audit_logs` | `tenant_id` (nullable for platform), `actor_user_id`, `actor_type`, `action`, `target_type`, `target_id`, `metadata` jsonb, `ip_hash` | Append-only: no UPDATE/DELETE grants |

### 4.2 Plans, billing, usage (Phase 8; `ai_usage_records` in Phase 6)
`plans`, `plan_features` (limits jsonb: seats, conversations, AI tokens, storage MB, sources), `subscriptions` (status trial/active/past_due/canceled, period dates, provider ref), `billing_invoices`, `payment_events` (raw, verified flag, provider signature status), `usage_events` (type, quantity, occurred_at), `usage_counters` (tenant, period, metric, value), `ai_usage_records` (conversation, message, provider, model, input/output tokens, latency_ms, est_cost_usd, retrieval_refs jsonb).

Meta charges are **not** stored as Helixa revenue. `tenant_settings.meta_billing_mode` defaults to `tenant_direct`.

### 4.3 WhatsApp (Phase 3)
| Table | Key columns |
|---|---|
| `whatsapp_connections` | `tenant_id`, `status` enum, `business_portfolio_id`, `waba_id` (Messaging account ID), `waac_id` (nullable, future), `phone_number_id` unique, `display_phone_number`, `is_on_biz_app`, `platform_type`, `subscribed_at`, `contacts_sync_status`, `history_sync_status`, `sync_deadline_at`, `last_error_code`, `last_error_message`, `disconnected_reason` |
| `meta_signup_sessions` | `tenant_id`, `user_id`, `state_hash`, `expires_at`, `consumed_at` |
| `encrypted_credentials` | `tenant_id`, `connection_id`, `kind`, `ciphertext`, `iv`, `auth_tag`, `wrapped_dek`, `key_version`, `expires_at`, `revoked_at`. RLS enabled with **no** `authenticated` policies |
| `webhook_events` | `tenant_id` (nullable until routed), `dedupe_key` unique, `field`, `payload` jsonb, `signature_valid`, `status` (received/processed/failed/ignored), `attempts`, `error` |
| `message_status_events` | `tenant_id`, `message_id`, `status`, `occurred_at`, `error` jsonb |

### 4.4 Messaging (Phases 3–4)
| Table | Key columns |
|---|---|
| `contacts` | `tenant_id`, `bsuid`, `wa_id`/`phone_e164` (nullable), `display_name`, `opt_in_status`, `opted_out_at`, `language_pref`; unique(tenant_id,bsuid) |
| `conversations` | `tenant_id`, `contact_id`, `connection_id`, `status` (open/pending/resolved), `control_mode` (ai/human), `assigned_user_id`, `version` int, `last_inbound_at` (24-hour window), `last_message_at`, `unread_count` |
| `messages` | `tenant_id`, `conversation_id`, `direction`, `source` (customer/ai/agent/business_app_echo/history_sync/automation), `wa_message_id`, `type`, `content` jsonb, `status`, `sent_by_user_id`, `ai_usage_id`; unique(tenant_id, wa_message_id) |
| `conversation_assignments` | history of assignments |
| `conversation_events` | handover, resume, status changes, with actor |
| `internal_notes` | `conversation_id`, `author_user_id`, `body` |

### 4.5 AI & knowledge (Phases 5–6)
| Table | Key columns |
|---|---|
| `assistant_configurations` | `tenant_id`, `display_name`, `tone`, `languages`, `business_hours` jsonb, `escalation_rules` jsonb, `tenant_instructions` text, `chat_model`, `grounding_threshold` |
| `knowledge_sources` | `tenant_id`, `type` (file/url/faq), `title`, `storage_path`/`url`, `status` (pending/scanning/processing/ready/failed), `error`, `checksum`, `last_indexed_at` |
| `knowledge_documents` | `source_id`, `title`, `page`, `section`, `text_length` |
| `knowledge_chunks` | `document_id`, `source_id`, `content`, `tsv` tsvector ('simple' config), `embedding vector(N)`, `metadata`. HNSW index on embedding; `ON DELETE CASCADE` from sources |

### 4.6 Automation (Phase 7)
As built: see 4.13.

## 4.7 Implemented in Phase 1
Migrations: `supabase/migrations/20261204100000_foundation_schema.sql` (tables, helpers, RLS, grants) and `20261204100100_tenancy_rpcs.sql` (RPCs).

**Grant model:** with `auto_expose_new_tables = false`, nothing is reachable through the Data API unless granted. `anon` has no table privileges. `authenticated` has only SELECT (plus `UPDATE (display_name, locale)` on its own profile). All tenancy writes go through these `SECURITY DEFINER` RPCs, each of which authorizes and writes an audit entry in the same transaction:

| RPC | Who | Notes |
|---|---|---|
| `create_tenant(name, slug)` | any verified user | creates tenant, owner membership, settings, onboarding rows; max 10 owned workspaces |
| `create_invitation(tenant, email, role)` | owner, admin | returns a one-time 256-bit token; only its SHA-256 is stored; cannot grant `owner`; 7-day expiry; max 50 pending |
| `revoke_invitation(id)` | owner, admin | |
| `get_invitation(token)` | signed-in token holder | returns workspace name, role, status |
| `accept_invitation(token)` | the invited email only | single use |
| `update_member_role(tenant, user, role)` | owner; admin for non-owner roles | cannot change your own role |
| `remove_member(tenant, user)` | owner/admin, or self (leave) | last owner is protected by trigger |

**Error codes** raised by RPCs (mapped to user-safe text in `packages/core/src/errors.ts`): `HX001` email not verified · `HX002` slug unavailable · `HX003` not allowed · `HX004` invalid/expired invitation · `HX005` invitation for another email · `HX006` last owner · `HX007` member not found · `HX008` own role · `HX009` already a member · `HX010` too many pending invitations · `HX011` workspace not active.

**Known limitation:** an account that is the last owner of a workspace cannot be deleted until ownership is transferred (the owner-protection trigger blocks the cascade). Ownership transfer is available from Phase 2.

## 4.8 Added in Phase 2
Migration `20261204200000_phase2_settings_ownership.sql`:

| RPC | Who | Notes |
|---|---|---|
| `update_tenant_settings(tenant, name, timezone, default_language, echo_handover)` | owner, admin | validates input (`22023` on bad values); audits `settings.updated` with a per-field `{from,to}` diff; returns `{changed:false}` and writes nothing on a no-op |
| `transfer_ownership(tenant, new_owner)` | owner | target must be a member (`HX007`), not yourself (`HX008`); promotes the target, then demotes the caller to admin; audits `ownership.transferred` |

Both raise `HX011` when the workspace is not active. `app.is_tenant_active(uuid)` is internal (not granted to clients). Index `audit_logs_tenant_action_created_idx (tenant_id, action, created_at desc)` supports category filters; the audit page pages with a `(created_at, id)` keyset cursor.

## 4.9 Added in Phase 3
Migration `20261204300000_phase3_whatsapp.sql`. As built, it differs from the §4.3–4.4 plan in places: the account ID column is `messaging_account_id`; message content is a `body` text column plus `type`; contacts keep `profile_name`, `app_contact_name` and `username` instead of `display_name`.

| Table | Notes |
|---|---|
| `whatsapp_connections` | status enum (`onboarding`, `action_required`, `connected`, `permission_issue`, `unsupported`, `disconnected`); at most one non-disconnected row per tenant; a phone number can be `connected` in only one tenant; sync statuses and `sync_deadline_at`; `subscribed_at`; `is_mock`; nullable `waac_id` |
| `encrypted_credentials` | `hx1.` ciphertext (nullable once purged), `key_version`, `revoked_at`; no user grants |
| `meta_signup_sessions` | `state_hash`, user, tenant, `expires_at`, `consumed_at`; no user grants |
| `webhook_events` | one row per change; unique (`body_sha256`, `item_index`); routed `tenant_id`; status pending/processed/ignored/failed; owners/admins may read metadata columns only |
| `contacts` | partial uniques on (`tenant_id`, `bsuid`) and (`tenant_id`, `wa_id`); `opted_out_at`; `in_app_contacts` from contact sync |
| `conversations` | `control_mode` (ai/human), `last_inbound_at` (24-hour window; history never sets it), `version` |
| `messages` | unique (`tenant_id`, `wa_message_id`); inbound ⇔ status `received`; outbound pending → sending → sent → delivered → read, or failed |
| `message_status_events` | every status webhook, including ones that arrive before the send returns |

| RPC | Who | Notes |
|---|---|---|
| `start_whatsapp_signup(tenant)` | owner, admin | returns a single-use state; `HX017` if already connected |
| `begin_whatsapp_connection(tenant, state, business, account, phone, is_mock)` | owner, admin | consumes the state (`HX016` if bad, used or expired); supersedes earlier attempts |
| `disconnect_whatsapp(tenant)` | owner, admin | marks disconnected; the worker unsubscribes and purges the token |
| `send_text_message(conversation, body)` | agent and up | `HX014` not connected, `HX015` opted out, `HX013` window closed; sets human control |

Worker access: `helixa_worker` policies are bound to `app.worker_tenant()` (`SET LOCAL app.tenant_id`); `app.route_whatsapp()` and `app.worker_due_work()` are the only cross-tenant reads. Webhook events are kept 30 days.

## 4.10 Added in Phase 4
Migration `20261205100000_phase4_inbox.sql`.

| Change | Notes |
|---|---|
| `conversations.unread_count`, `resolved_at` | unread is per conversation; inbound messages increment it, opening the conversation or replying clears it |
| `messages.conversation_version` | required for `source = 'ai'`: the conversation version the reply was generated for |
| `conversation_events` | `kind` in assigned, unassigned, status_changed, taken_over, ai_resumed, handover_agent_reply, handover_business_app; small metadata only; users read, RPCs and the worker write |
| `internal_notes` | 1–2000 characters, never sent to the customer; users read, `add_internal_note` writes |
| Indexes | `(tenant_id, assigned_user_id, last_message_at)`, `(tenant_id, status, last_message_at)`, trigram GIN on `messages.body` and on contact names/numbers |
| Realtime | `conversations`, `messages`, `conversation_events`, `internal_notes` added to `supabase_realtime` |

| RPC | Who | Notes |
|---|---|---|
| `assign_conversation(conversation, user)` | supervisor+ (anyone who can reply); agents claim/release self | `HX007` if the target cannot reply in this workspace |
| `set_conversation_status(conversation, status)` | agent+ | open / pending / resolved |
| `take_over_conversation(conversation)` | agent+ | human control, version + 1, assigns the caller if unassigned |
| `resume_ai(conversation)` | supervisor+ | AI control, version + 1 |
| `add_internal_note(conversation, body)` | agent+ | audited without the text |
| `mark_conversation_read(conversation)` | any member | not audited |
| `search_conversations(tenant, query, limit)` | any member (invoker) | 2–100 characters, wildcards escaped |
| `app.ai_begin_reply(conversation, version, body)` | worker only | returns null unless AI control, same version, not resolved, inside 24 hours |

## 4.11 Added in Phase 5
Migration `20261206100000_phase5_knowledge.sql` (extension `vector` in schema `extensions`). Section 4.5 was the plan; this is what exists.

| Table | Notes |
|---|---|
| `knowledge_sources` | `type` file/url/faq with type-specific columns (file: path, name, kind, size, sha256, `scan_status` pending/clean/infected/not_scanned; url: `url`, `crawl_max_pages` 1–50; faq: question ≤500, answer ≤5000); `status` queued/processing/ready/failed; `revision` / `indexed_revision`; error code and message; `warnings` (skipped pages); counts, tokens, `embedding_model`. Unique per workspace: file checksum and URL. Users read everything except storage path and checksum (column grants) |
| `knowledge_documents` | one per file / FAQ / crawled page; `url` for pages. Cascade from source |
| `knowledge_chunks` | `content`, `tokens`, `title`, `location` (page or URL, used as the citation), `embedding vector(1536)` with **HNSW `vector_cosine_ops`**, `content_tsv` (`simple`, GIN). Cascade from source and document. Not readable by users |
| `knowledge_storage_cleanup` | Storage objects the worker must delete (after a source delete or a discarded upload) |
| Storage bucket `knowledge` | private, 20 MB, PDF/DOCX/text/markdown/CSV MIME types; insert-only policy via `app.can_upload_knowledge(name)` |

| RPC | Who | Notes |
|---|---|---|
| `create_file_source(tenant, title, object_path, file_name, kind, size, sha256)` | owner/admin/supervisor | the object must exist in this workspace's folder and be the caller's upload; `HX018` duplicate file |
| `create_url_source(tenant, url, max_pages, title?)` | owner/admin/supervisor | `HX018` duplicate website |
| `create_faq_source(tenant, question, answer)` / `update_faq_source(source, question, answer)` | owner/admin/supervisor | an edit deletes the old chunks immediately |
| `reindex_knowledge_source(source)` | owner/admin/supervisor | bumps `revision`; `HX019` while queued/processing or if infected |
| `delete_knowledge_source(source)` | owner/admin/supervisor | documents and chunks cascade in the same transaction |
| `discard_knowledge_upload(tenant, object_path)` | owner/admin/supervisor | own, unregistered uploads only |
| `app.match_knowledge_chunks(embedding, limit, min_similarity, source_ids)` | worker only | tenant-bound cosine search (iterative HNSW scan) |
| `app.knowledge_due_work()` | worker only | stuck/lost indexing and pending Storage deletes for the sweeper |

Limits: 200 sources per workspace (`HX020`), 2000 chunks per source.

## 4.12 Added in Phase 6
Migration `20261207100000_phase6_ai.sql`.

| Table | Notes |
|---|---|
| `assistant_configurations` | one row per workspace (created on first save): `enabled` (default off), display name, tone, reply language mode and fixed language, business description ≤1500, tenant instructions ≤2000, `weak_context_action` handover/clarify, handover notice text (the on/off column `send_handover_message` is no longer read: the customer is always told), platform-managed `monthly_reply_limit` / `monthly_token_limit`. Members read; writes only through the RPC |
| `ai_usage_records` | one row per AI decision: `kind` reply/test, conversation, `trigger_message_id` (**unique for replies** — idempotency), reply message, provider/model/embedding model, `mock`, `outcome` (sent, clarify, handover, blocked, superseded, skipped_limit, error, test), language, input/cached/output/embedding tokens, latency, `cost_usd` (estimate; null if the price is unknown), `retrieval` (chunk ids, similarity, cited — no text), guard `flags`, `error_code`. Members read; the worker inserts |
| `conversation_events.kind` | adds `ai_handover` (metadata: `reason`) |

| Function | Who | Notes |
|---|---|---|
| `update_assistant_configuration(...)` | owner/admin | validated by table checks; audited (`assistant.updated` with changed field names, `assistant.enabled` / `assistant.disabled`); completes the onboarding step |
| `ai_usage_summary(tenant)` | members (RLS) | this month's replies, tokens, estimated cost and outcome counts |
| `app.ai_month_usage(tenant)` | members, worker (RLS) | month in the workspace time zone |
| `app.ai_handover(conversation, version, reason, notice?)` | worker | same lock/version guard as `app.ai_begin_reply`; switches to human control, records the event, optionally queues a fixed `system` notice (24 h window only) |
| `app.ai_due_work()` | worker | latest customer message (1–30 min old) of AI-controlled conversations with no AI decision |

## 4.13 Added in Phase 7
Migration `20261208100000_phase7_automation.sql`. Members read every table below (RLS); writes go through audited RPCs or the worker (tenant-bound).

| Table | Notes |
|---|---|
| `automation_settings` | one row per workspace: `enabled` and every feature off by default; welcome and out-of-hours text; `business_hours` jsonb (validated by `app.valid_business_hours`), `closures` date[]; `ai_active_when` always/outside_hours/business_hours; lead capture (`lead_fields` validated by `app.valid_lead_fields`, intro, done message, ask consent); `followups_enabled` |
| `keyword_rules` | name, keywords (STOP/START reserved), action reply/handover/reply_and_handover/start_lead, reply, enabled, position; at most 50 per workspace |
| `leads` | contact, conversation, status new/qualified/won/lost, `answers`, `fields` snapshot, capture state (collecting/awaiting_consent/complete/abandoned, step, invalid attempts); one active capture per conversation |
| `contacts` | adds `follow_up_consent_at`, `marketing_opted_out_at` |
| `contact_consents` | **append-only** ledger: purpose all_messages/follow_up/marketing, granted, source customer_keyword/lead_form/team/meta_preferences, actor, note/evidence |
| `whatsapp_templates` | synced from Meta: name, language, category, status, body, `param_count`, `supported`; unique per connection, name and language |
| `messages` | adds `purpose` (opt_out_confirmation, opt_in_confirmation, welcome, out_of_hours, keyword, lead, follow_up) and `template` (outbound only) |
| `scheduled_messages` | follow-ups: kind text/template, `send_at`, status scheduled/sent/cancelled/skipped with `reason`, `cancel_on_reply`, `message_id`; unique `(tenant_id, request_key)` |
| `automation_runs` | one row per automated decision, unique `(tenant_id, dedupe_key)` (e.g. `inbound:<message>`, `welcome:<contact>`, `ooh:<conversation>:<closed since>`); `ai_allowed` on inbound runs gates the AI |
| `conversation_events.kind` | adds `keyword_handover`, `opted_out`, `opted_in` |

| Function | Who | Notes |
|---|---|---|
| `update_automation_settings`, `update_lead_capture`, `save_keyword_rule`, `delete_keyword_rule` | owner/admin/supervisor | audited |
| `mark_contact_opted_out(contact, note)` | agent+ | audited; cancels follow-ups |
| `record_follow_up_consent(contact, granted, note)` | supervisor+ | note required when granting; audited; ledger row |
| `update_lead_status` | agent+ | audited |
| `schedule_follow_up(...)`, `cancel_follow_up` | agent+ (cancel: supervisor+ or the creator) | idempotent by request key; checks opt-out, window/template/consent at scheduling time |
| `app.automation_message`, `app.automation_handover`, `app.claim_follow_up`, `app.worker_set_opt_out`, `app.worker_set_follow_up_consent`, `app.worker_set_marketing_preference`, `app.automation_due_work` | worker | opt-out and window checks under row locks; `claim_follow_up` re-checks everything at send time |
| `app.ai_due_work` | worker | now also requires an inbound automation decision with `ai_allowed` |

## 4.14 Added in Phase 8
Migration `20261209100000_phase8_plans_admin.sql`. Money is stored in minor units (`amount_minor`, `price_minor`) with an ISO currency.

| Table | Notes |
|---|---|
| `plans` | id (`^[a-z0-9_]{2,32}$`), name, description, price, currency, interval month/year, `trial_days`, `is_public`, `is_active`, `is_default` (one; must be active and free or with a trial), limits `max_seats`, `max_ai_replies_month`, `max_ai_tokens_month`, `max_knowledge_sources`, `max_storage_mb` (null = no limit). Seeded: trial, starter, growth, business (placeholder LKR prices) |
| `subscriptions` | one per workspace (created by trigger on the default plan): status trialing/active/past_due/canceled/expired, `trial_ends_at`, current period, `cancel_at_period_end`, `canceled_at`, provider (`manual`) |
| `billing_invoices` | number `HX-YYYY-NNNNNN`, plan, amount, period, issued/due/paid/voided, status open/paid/void, `paid_verification` gateway_signature/staff_attestation; owner and staff read |
| `payment_events` | append-only; unique (provider, provider_event_id); verification, result applied/duplicate/amount_mismatch/invoice_not_open/recorded, reference, note, recorded_by |
| `support_access_grants` | now used: staff, workspace, reason, expiry, revoked |

| Function | Who | Notes |
|---|---|---|
| `app.subscription_state(tenant)` | internal | trialing, trial_ended, active, past_due (14-day grace after period end), overdue, canceling, canceled, expired, none |
| `app.service_state(tenant)` | worker, RPCs | active / paused / suspended |
| `app.tenant_limits(tenant)`, `app.tenant_usage(tenant, month)` | members, worker | usage in the workspace's time zone: seats, AI (replies, tokens, estimated cost), WhatsApp (in, API out, templates, failed, Business App), storage |
| `billing_overview`, `set_subscription_cancellation`, `workspace_service` | owner/admin; owner; members | audited where they change anything |
| `admin_overview`, `admin_tenants`, `admin_tenant_detail`, `admin_usage_report`, `admin_webhook_events` | platform staff (aal2) | metadata only |
| `admin_set_tenant_status`, `admin_update_subscription`, `admin_save_plan`, `admin_create_invoice`, `admin_void_invoice`, `admin_record_manual_payment`, `admin_grant_support_access`, `admin_revoke_support_access` | platform admin (aal2) | all audited |
| `admin_webhook_event_payload` | staff with a support grant (admins for unrouted events) | audited on every view |
| `app.apply_payment_event` | service role | the only way an invoice becomes paid |
| Triggers | — | seat limit on invitations and memberships, knowledge source and storage limits, default subscription on workspace creation |

## 4.15 Added in Phase 9 (`20261210100000_phase9_hardening.sql`)
- **Purge bypass:** `app.prevent_audit_mutation` allows DELETE/UPDATE on append-only tables only when `app.purge = 'on'` **and** `current_user = 'postgres'`, which is true only inside the security-definer purge functions.
- **Retention:**
  - `tenant_settings.message_retention_months` (3–120, null = keep), set by `public.set_message_retention` (owner, audited);
  - `app.apply_retention(batch)` runs hourly in the worker (table in §5);
  - index `webhook_events_received_idx`.
- **Billing survives a purge:** `billing_invoices.bill_to_name` (backfilled; trigger `app.set_bill_to_name`). `billing_invoices.tenant_id` is nullable, and the invoice and payment event FKs are `on delete set null`.
- **`data_exports`:**
  - columns: status pending/running/ready/failed/expired, `file_path` (`tenant/<uuid>/exports/<uuid>.json.gz`), size, `row_counts`, error, attempts, `expires_at` (7 days);
  - owner-read RLS; private bucket `exports` with policy `exports_owner_read`;
  - RPCs `public.request_data_export` (HX035: one at a time, 3 per 24 h) and `public.record_export_download`, both audited;
  - worker functions `app.start_export`, `app.export_page` (whitelisted columns, keyset pages), `app.finish_export`, `app.exports_due`, `app.expire_export`.
- **Workspace deletion:**
  - `tenants.deletion_requested_at`, `deletion_scheduled_for`, `deletion_requested_by`, `status_before_deletion`;
  - trigger `app.guard_tenant_reactivation` (HX034);
  - policy `tenants_select_staff` (staff at aal2 see workspace rows);
  - `public.request_workspace_deletion(tenant, confirm)` (HX036) and `public.cancel_workspace_deletion` (owner, or a platform admin at aal2; HX037);
  - `public.admin_delete_workspace(tenant, confirm, reason, immediate)` (platform admin at aal2): the same suspend-then-purge path with a 14-day grace, or due at once when `immediate` (purged by the next hourly run; can also bring an owner's scheduled deletion forward). Audited as `tenant.deletion_requested` with the reason;
  - worker functions `app.tenant_deletions_due`, `app.tenant_storage_objects`, `app.purge_tenant` (also deletes the workspace's raw webhook payloads; audit row `tenant.purged`).
- **Customer erasure:** `public.erase_contact(tenant, contact)` (owner/admin, any workspace state). It cascades the contact's conversations, messages, notes, leads, follow-ups and consents, and deletes the raw webhook payloads naming the customer. The audit row `contact.erased` carries no personal data.
- **Alerts:** `system_alerts` (one open row per key; staff-only RLS); `app.ops_signals()`; `app.sync_alerts(jsonb)`.
- **Key rotation:** `app.credentials_to_reencrypt(active_version, limit)` (worker only).
- New error codes: HX034 deletion scheduled, HX035 export busy or daily limit, HX036 typed confirmation, HX037 no deletion scheduled.

## 5. Data lifecycle & retention (as built in Phase 9)
| Data | Retention | Deletion |
|---|---|---|
| Conversations and messages | Per workspace: keep (default) or 3–120 months after the last activity | Hourly retention job; customer erasure; workspace purge |
| `webhook_events` raw payloads | 30 days | Hourly retention job; workspace purge; customer erasure (payloads naming the customer) |
| `audit_logs` | 2 years, also after the workspace is purged (no FK; no message bodies; IPs hashed) | Hourly retention job |
| `ai_usage_records` | 2 years | Hourly retention job |
| Invitations (accepted, revoked, expired) | 90 days | Hourly retention job |
| Embedded Signup sessions | 7 days after expiry | Hourly retention job |
| Automation runs; finished follow-ups | 180 days | Hourly retention job |
| Support access grants | 2 years after expiry | Hourly retention job |
| Data exports | File 7 days; failed/expired rows 90 days | Worker expiry + retention job |
| Resolved system alerts | 90 days | Hourly retention job |
| Knowledge files and chunks | Until the source is deleted | Storage object + chunks together; workspace purge |
| Credentials | Until disconnect or revoke | Revoked on disconnect; workspace purge |
| Invoices, payment events | Kept after a purge (unlinked, with the billing name) | Not deleted by the product (accounting) |

Workspace deletion: a request (typed address) suspends the workspace at once, and the purge runs 14 days later. Deleted data remains in backups until they age out (PITR window and 30-day logical dumps).

## 6. Personal data minimisation
- Store a customer's phone number only when Meta provides it and it is needed; prefer the BSUID.
- Never store message bodies in logs or `audit_logs`.
- Hash IPs in audit logs with a rotating salt.

## 4.16 Personal WhatsApp notifications (`20261215100000_owner_notifications.sql`)
- `owner_notification_settings` (PK `tenant_id`): `phone_e164`, `recipient_lid`, `verified_at`, `verify_code_hash`, `verify_expires_at`, `verify_attempts`, `enabled`, `notify_human_handover`, `notify_customer_details`, `notify_conversation_summary`, `notify_last_customer_message`, `notify_new_orders`, `notify_order_status_changes`, `notify_urgent_messages`, `consent_at`, `consent_by`, `updated_by`. RLS: owner/admin select (never `verify_code_hash` or `recipient_lid`: column grants); worker select and update of `recipient_lid` only, bound to `app.worker_tenant()`. All writes go through RPCs.
- `owner_notifications`: `event_type` (human_handover, urgent, verification, test, order_created, order_status), `event_key` (unique per tenant), `conversation_id`, `recipient`, `payload` (reason, summary, code until sent; hidden from members), `connection_id`, `status` (queued, sending, sent, failed), `attempt_count`, `provider_message_id`, `last_error` (a short code), `sent_at`. RLS: owner/admin select; worker select/update for its tenant.
- Functions: `app.owner_notify`, trigger `app.owner_notify_on_handover`, `app.owner_notifications_due`, `app.owner_notifications_maintain`; RPCs `set_owner_notification_number`, `verify_owner_notification_number`, `remove_owner_notification_number`, `save_owner_notification_settings`, `send_owner_test_notification`, `retry_owner_notification` (owner/admin, audited as `notifications.*`).
- `app.ai_handover` has a fifth argument `p_summary` (stored in the event's metadata).
- `assistant_configurations.tone` also allows `casual`.
- Limits: 30 event notifications per workspace per hour (over it: logged as failed `THROTTLED`), 5 codes and 5 test messages per hour, 5 tries per code.
- Retention: notification rows are deleted after 90 days; both tables are removed with the workspace (cascade). The personal number is not part of the data export.

## 4.17 Order management, part 1 (`20261216100000_commerce_foundation.sql`)
- `stores` (PK `tenant_id`): `slug` (unique, for the future public store), `name`, `currency`, `published`, `cod_enabled`, `online_payment_enabled` (cannot be switched on yet), `order_prefix`, `next_order_no`.
- `product_categories`, `products` (`price`, `cost_price` internal only, `status` draft/active/archived, `track_inventory`, `low_stock_threshold`), `product_variants` (`name`, `options`, `price_override`, `active`), `product_images` (`storage_path` in bucket `product-images`).
- `inventory` (one row per product without options, or per option): `on_hand`, `reserved`, `check (reserved <= on_hand)`. `inventory_movements`: every manual change and every order step.
- `customers` (unique `(tenant_id, phone_e164)`, optional `contact_id`), `customer_addresses`.
- `delivery_zones`: `method` home_delivery/pickup, `fee`, `free_over`, `is_default` (one per workspace).
- `orders`: `order_number` (unique per workspace), `source`, `order_status`, `payment_status`, `payment_method`, `fulfillment_status`, `stock_state`, totals with `check (grand_total = subtotal - discount_total + delivery_fee + tax_total)`, snapshots (customer, delivery, address), `idempotency_key` (unique per workspace), `tracking_token`.
- `order_items` (name, option, SKU and unit price snapshots), `order_status_history`, `order_payments`.
- RLS on all 14: members select; worker select for its tenant; no direct insert/update/delete for anyone. Writes only through the RPCs listed in docs/order-management.md. All are removed with the workspace (cascade).
- Order rows are not yet part of the workspace data export.


## 4.18 Order management, part 2 (`20261217100000_commerce_assistant.sql`)

- `stores.assistant_orders_enabled boolean not null default false`.
- `order_drafts`: one row per conversation (`conversation_id` primary key, `tenant_id`, `draft_id`, `items`, `zone_id`, `customer_name`, `address`, `note`, `total`, `expires_at`). RLS: members and the worker select; no direct writes. Holds a name and address for at most 2 hours, or until the order is placed.
- `public.set_assistant_orders(p_tenant, p_enabled)`: owner/admin, audited.
- `app.quote_order`, and worker-only `app.assistant_conversation`, `app.assistant_quote`, `app.assistant_place`, `app.assistant_customer_orders`, `app.assistant_orders`, `app.assistant_cancel` (execute granted to `helixa_worker` only).

## 4.19 Order management, parts 3 to 5

- `20261218100000_store_settings.sql`: replaces `save_store_settings`; storage policy `product_images_read`.
- `20261219100000_commerce_reports.sql`: functions `customer_list`, `save_customer`, `sales_report`. No tables.
- `20261220100000_sales_invoices.sql`: `stores.invoice_prefix`, `stores.next_invoice_no`; table `sales_invoices` (`tenant_id`, `order_id` unique, `invoice_number` unique per tenant, `seller_snapshot`, `issued_at`, `issued_by`); function `issue_order_invoice`. RLS: members and the worker select; no direct writes.
- `20261221100000_order_customer_messages.sql`: `stores.customer_order_messages_enabled`; `messages.purpose` allows `order_update`; table `order_customer_messages` (`order_id`, `status`, `state` queued/sent/skipped, `reason`, `message_id`; unique per order and status); trigger on `order_status_history`; functions `set_customer_order_messages`, `app.order_messages_due`, `app.claim_order_message`.

## 4.20 Order management, part 7 (`20261222100000_public_store.sql`)

No new tables or columns. Functions: `public.store_catalog`, `public.store_quote`, `public.store_checkout`, `public.store_track` (execute granted to `anon` and `authenticated`), and internal `app.open_store`, `app.store_items_ok`. Website orders are ordinary rows in `orders` with `source = 'website'`, `created_by` null and `idempotency_key` prefixed `web:`.

## 4.21 Order management, part 8 (`20261223100000_order_returns.sql`)

Columns `orders.amount_refunded` (0 to `amount_paid`) and `order_items.returned_quantity` (0 to `quantity`). Tables `order_returns` (reason, restocked), `order_return_items` (return, order item, quantity), `order_refunds` (amount, method cash/bank_transfer/other, reason). Functions `public.record_order_return`, `public.record_order_refund`; `record_order_payment` and `sales_report` replaced (`sales_report` gains `refunded`; `collected` is net of refunds).

## 4.22 Order management, part 9 (`20261224100000_order_item_edits.sql`)

Column `orders.items_edited_at`. Function `public.update_order_items(tenant, order, changes, add)`.

## 4.23 Order management, part 10 (`20261225100000_order_detail_edits.sql`)

Column `orders.details_edited_at`. Function `public.update_order_details(tenant, order, data)`.

## 4.24 Reply timings (`20261226100000_ai_reply_timings.sql`)
- `ai_usage_records.timings` (jsonb, nullable): how long each stage of one reply took, in milliseconds, plus a few counters. Durations and counts only. The keys are listed in `docs/runbooks/reply-latency.md`.
- `app.ai_reply_sent(message, send_ms)`: the worker adds the send time and the end-to-end time to its own workspace's record once the reply went out (the worker cannot update usage records directly).
- `app.ai_latency_report(since, tenant, include_mock)`: percentiles per stage, for the platform's own monitoring. Not callable by `anon` or `authenticated`.
- Index `ai_usage_records_reply` on `reply_message_id`.

## 4.25 Product photos in messages (`20261228100000_ai_product_photos.sql`)
- `messages.media` (jsonb, nullable): for an image message we send, `{bucket, path, product_id}` of a stored product picture. Constraint `messages_media_image`: only on outbound messages of type `image`, bucket `product-images`, a JPEG/PNG path inside the message's own workspace folder. Never a URL.
- `app.ai_attach_photo(reply, product, caption)` (security invoker, worker only): adds one image message after the assistant's pending reply, for the first JPEG/PNG picture of an active product of the same workspace; at most three per reply; returns null when there is nothing to send.

## 4.26 One workspace on the free plan (`20261229100000_one_free_workspace.sql`)

- A person may own only one workspace that is not paid for. "Paid" means a subscription that is `active` or `past_due` on a plan with a price above zero; a trial, a free plan, or a cancelled or expired subscription does not count. A new workspace always starts on the default plan, so a second one can be created only once every workspace the person already owns is paid for.
- `app.workspace_block(user)`: `'limit'` (10 owned workspaces), `'free_plan'`, or null. Not callable by `anon` or `authenticated`.
- `public.workspace_allowance()`: `'ok'`, `'free_plan'` or `'limit'` for the signed-in user (the workspaces page uses it to show or hide the form).
- `public.create_tenant` enforces it (error `HX070`), under a per-user advisory lock so two requests at once cannot both pass; it also now answers `HX002` for an address that is already taken before any other refusal.
- Existing workspaces are not changed: someone who already owns several unpaid ones keeps them and cannot add another. Workspaces a person only belongs to (not as owner) do not count.
- Rollback: restore `public.create_tenant` from `20261204100100_tenancy_rpcs.sql`, then drop the two functions.

## 4.27 Centralized Business Management (`20261230100000`–`20261230400000`)

Full description, roles, rollback and tests: [business-management.md](business-management.md).

- `support_access_grants.access_level` (`read` | `manage`). A live, unrevoked `manage` grant for an aal2 platform admin (`app.has_manage_grant`) makes `app.is_member`, `app.has_role` and `app.member_role` treat the admin as **admin** of that tenant. `public.my_workspace_access`, `admin_start_management` (reason 10–300 characters, 1–12 h) and `admin_end_management`.
- `audit_logs.actor_role`; `app.audit_redact` trigger; `public.admin_audit_search`.
- `stores.business_category`, `address`, `website` (http(s) only), `social_links` (jsonb object); `public.save_business_profile`.
- `public.admin_businesses` (search, filters, counts, WhatsApp state) and `public.admin_business_overview` (staff only).
- `public.delete_product` (`HX071` while in open orders or reserved stock). `save_product`, `adjust_stock` and `save_customer` audit before and after values (customers: field names only). Trigger `order_status_history_audit` audits status changes made by people.
- `knowledge_sources.type` gains `text` with `text_body` (1–20000 characters); `create_text_source` and `update_text_source`.
- `public.platform_ai_settings` (single row, version), readable by platform admins and `helixa_worker`. Superseded by the Global AI Behavior tables below.
- `admin_delete_workspace`: immediate deletion refused while orders are open (`HX073`).

## Global AI Behavior (20261231100000, 20261231200000)

- `platform_ai_settings.config` (jsonb, the ten sections, shape-checked by `app.ai_behavior_shape_ok`); `instructions` is no longer used (moved to `ai_global_instructions`).
- `ai_global_instructions` (title, description, category, priority 1–5, enabled, created/updated at and by): platform admins and `helixa_worker` read.
- `ai_behavior_versions` (version, config, instructions snapshot, change, restored_from, created at/by): immutable; platform admins read.
- RPCs (platform admin, aal2, optimistic `HX072`): `admin_ai_behavior_save`, `admin_ai_instruction_save` (`HX074` over 50), `admin_ai_instruction_set_enabled`, `admin_ai_instruction_delete`, `admin_ai_behavior_restore`. All audited (`ai.*`).
- `conversation_photo_offers` (tenant, conversation, product_ids 1–3, status pending/accepted/declined/ignored/expired, offer message, expires/resolved at): one pending per conversation; members read; the worker inserts and updates status only.

Detail in [global-ai-behavior.md](global-ai-behavior.md).

## 4.28 Plan limits update (`20270101100000_plan_limits_update.sql`)

Operator-requested plan values. Only these fields change; prices and other limits stay.

| Plan | Trial | Team members | AI replies / month |
|---|---|---|---|
| `trial` (Free trial) | 3 days (was 14) | 1 (was 5) | 100 (was 200) |
| `starter` | — | 3 | 2,500 (was 1,000) |
| `growth` | — | 10 | 10,000 (was 5,000) |

- The plan now decides a workspace's AI allowance. `assistant_configurations.monthly_reply_limit` / `monthly_token_limit` (the lower of these and the plan applies) default to a high safety cap of 1,000,000 replies and 10,000,000,000 tokens; rows still holding the old defaults (1,000 / 5,000,000), which silently capped Growth and Business at 1,000 replies, were moved to the cap. Values set on purpose are kept.
- A running trial keeps its end date; the 3 days apply to workspaces created from now on. The lower seat limit blocks new members and invitations only; people already in a workspace stay.
- The assistant page shows the effective allowance (the lower of plan and cap).
- Rollback (manual): `supabase/rollbacks/20270101100000_plan_limits_update.down.sql`.
