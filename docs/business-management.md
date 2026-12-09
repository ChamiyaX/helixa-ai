# Centralized Business Management

Platform admins can find any business, see its state at a glance, and manage
its data (profile, products, inventory, customers, orders, knowledge and
WhatsApp). Business users keep seeing only their own business, and every
change is audited.

## 1. Design in one paragraph

No second admin copy of the business modules exists. To change a business, a
platform admin opens a **management session**: a self-service, time-boxed
(1–12 h) and reasoned grant (`support_access_grants.access_level = 'manage'`).
While the session is live and the admin's sign-in has two-step verification
(aal2), the database helpers `app.is_member`, `app.has_role` and
`app.member_role` treat that admin as an **admin** (never owner) of that one
business. The existing workspace UI (`/t/<slug>/…`), its server actions, its RPCs
and its RLS policies then do the work, with their existing validation and
audit. Owner-only powers (data export, ownership transfer, workspace deletion
by the owner) are never granted. Ending the session, or letting it expire,
removes access at once. A session without aal2 gives nothing.

## 2. Roles and permissions

| Who | Business data | Business Management list | Global AI Behavior | Audit logs |
|---|---|---|---|---|
| Platform admin (`platform_admins.role = 'platform_admin'`, aal2) | Only during a management session, as business admin | Yes, plus suspend, activate and delete | Edit | All businesses |
| Platform support (`platform_support`) | No (read-only support grants are unchanged) | View only | Read only | All businesses |
| Business owner, admin, supervisor, agent or viewer | Own business only, by role (unchanged) | No (404) | No (404) | Own business (owner and admin) |

All checks run in Postgres (`SECURITY DEFINER` RPCs and RLS). The web app never
trusts a business ID from the browser: server actions take the tenant from the
URL slug, resolved by `getTenantContext` → `public.my_workspace_access`, and
the RPC checks access again.

## 3. Where things are

| Spec module | Where |
|---|---|
| Business list (§2) | `/admin/businesses`: search by name, address, ID, owner, email or phone; filter by status and WhatsApp state; 25 per page; View, Manage, Edit, Suspend/Activate and Delete |
| Business overview | `/admin/businesses/<id>`: stats, profile, team, WhatsApp connections and errors, session controls, status, deletion |
| A. Profile | `/t/<slug>/orders/settings`: store settings plus the "Business profile" card (category, address, website, social links) |
| B. Products | `/t/<slug>/products`: create, edit, archive, **delete** (refused while in open orders or reserved stock; past orders keep their snapshots) |
| C. Inventory | `/t/<slug>/products/<id>`: stock adjustments (audited with before and after) |
| D. Customers | `/t/<slug>/customers/<id>`: details, orders, **conversations** |
| E. Orders | `/t/<slug>/orders`: status, cancel, payments (status changes audited) |
| F. Knowledge | `/t/<slug>/knowledge`: files, website, FAQs and **typed text** (new `text` type; editing removes the old chunks immediately) |
| G. WhatsApp | `/t/<slug>/whatsapp` (unchanged; Baileys and the Cloud API untouched) |
| Global AI Behavior | `/admin/ai-behavior` |
| Audit logs | `/admin/audit` (platform) and `/t/<slug>/audit` (business) |

## 4. Global AI Behavior

The platform had no Global AI Behavior before this work; it is new. One text
(≤ 4000 characters, `public.platform_ai_settings`, a single row) is shared by
every business assistant. Prompt order, highest priority first:

1. Platform rules (`HX-PLATFORM-RULES`, in code, cannot be overridden)
2. Global AI Behavior (`HX-GLOBAL-BEHAVIOR`)
3. The business's own section (`HX-BUSINESS-SECTION`) and its knowledge,
   including a verified "business details" passage built from the business profile
4. The conversation

Section markers inside the global or business text are neutralised, so neither
can impersonate a higher section. Saves use an optimistic version check
(`HX072` when stale) and are admin-audited with the old and new text.

## 5. Audit log

- `audit_logs` stays append-only. New column `actor_role` holds the member's role,
  or `platform_admin` for a managing admin, whose entries also get
  `actor_type = 'platform_admin'`.
- A `BEFORE INSERT` trigger (`app.audit_redact`) replaces the values of keys
  that look like secrets (password, token, secret, api_key, …) with `[redacted]`,
  whatever the caller passes.
- Changes are recorded as `{"changes": {field: {from, to}}}`. Customer edits
  record field names only. Product descriptions record only that they changed.
- New actions: `support.manage_started`, `support.manage_ended`,
  `store.profile_updated`, `product.created`, `product.updated`,
  `product.deleted`, `inventory.adjusted`, `customer.updated`,
  `order.status_changed`, `order.cancelled`, `ai.global_behavior_updated`.
- `public.admin_audit_search(...)` (staff only) filters by business, actor type,
  module (the action prefix), text and dates, with keyset paging.

## 6. Safe deletion and data integrity

- Product delete: `HX071` while the product is in an open order or stock is
  reserved. Archive is offered instead.
- Business delete: an immediate deletion is refused with `HX073` while
  orders are open. The 14-day scheduled deletion stays available and can be
  cancelled. The reason and the number of open orders are audited.
- Every destructive form needs explicit confirmation, either typing the
  address or a second "Yes, delete permanently" step.

## 7. Migrations and rollback

| Migration | Rollback (manual) |
|---|---|
| `20261230100000_business_management_access.sql`: management sessions, access helpers, `actor_role`, redaction, audit search | `supabase/rollbacks/20261230100000_business_management_access.down.sql` |
| `20261230200000_business_management_dashboard.sql`: profile columns on `stores`, `admin_businesses`, `admin_business_overview` | `supabase/rollbacks/20261230200000_business_management_dashboard.down.sql` |
| `20261230300000_business_management_modules.sql`: profile save, product delete, audited product, stock and customer changes, order status audit, text knowledge, Global AI Behavior | `supabase/rollbacks/20261230300000_business_management_modules.down.sql` |
| `20261230400000_business_management_safe_deletion.sql`: open-orders guard on business deletion | `supabase/rollbacks/20261230400000_business_management_safe_deletion.down.sql` |

Run rollbacks newest first, then delete each version from
`supabase_migrations.schema_migrations`. Each rollback file was dry-run inside
a rolled-back transaction against the migrated database. Rolling back part 3
deletes typed-text knowledge entries and the global instructions. Rolling back
part 2 drops the profile columns.

No new environment variables, queues or services.

## 8. Tests

- `supabase/tests/database/26_business_management.test.sql` (pgTAP) covers:
  - isolation between businesses
  - sessions: start, validate, end, aal2, support staff and owner-only powers
  - audit attribution and redaction
  - the list and the overview
  - profile, product, knowledge and order rules with their audit
  - chatbot retrieval isolation
  - Global AI Behavior permissions and version check
  - safe deletion
- `apps/web/tests/e2e/business-management.spec.ts` covers:
  - business users get 404s
  - list search
  - a full management session, a change, and the audit trail seen by the platform and the business
  - access removed after the session ends
  - the Global AI Behavior editor
- Unit tests: prompt layering (`packages/ai/src/engine.test.ts`) and the
  business-details passage (`apps/worker/src/processors/ai-reply.test.ts`).
