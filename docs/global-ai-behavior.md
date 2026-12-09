# Global AI Behavior Management

One configuration, stored once, decides how every business's WhatsApp
assistant behaves. Only platform admins can see or change it. Businesses
cannot override it, and changes apply from the next reply with no restart.

## 1. Where things are

| What | Where |
|---|---|
| Settings (spec §1–9, §11): ten sections plus custom instructions, Save Changes, Reset to Defaults | `/admin/ai-behavior` |
| Custom Instructions Manager (§10): add, edit, delete, enable/disable, priority, search, category filter | `/admin/ai-behavior/instructions` |
| Preview & test (§12) | `/admin/ai-behavior/preview` |
| Version history and restore (§16) | `/admin/ai-behavior/history` |
| Audit entries (who, setting, from → to, version) | `/admin/audit?module=ai` |

Sign in as a platform admin with two-step verification (local seed:
`platform@helixa.test`). Support staff and business users get a 404, the nav
item is hidden from support staff, and the database's RLS returns them nothing.

## 2. Architecture

```
platform_ai_settings.config (jsonb, one row) ─┐
ai_global_instructions (rows)                 ├─► worker: activeBehavior(version) ─► compileBehavior()
ai_behavior_versions (immutable snapshots)    ┘        (cached by version)              │
                                                                                        ▼
                     decideReply() — the ONE reply pipeline (prompt → model → guard)
                     used by ai.reply (WhatsApp), ai.test (business test console), ai.preview
```

- **One service:** `packages/ai/src/behavior.ts`. It holds the schema
  (`behaviorConfigSchema`, strict zod), the defaults (`DEFAULT_BEHAVIOR`), the
  compiler from settings to prompt rules (`compileBehavior`), and the
  deterministic helpers applied in code: `resolvePhotoOffer`, `consentAnswer`,
  `isPhotoRequest`, `handoverTrigger`, `applyEmojiPolicy` and
  `claimsUnconfirmedAction`. No behaviour text is hard-coded anywhere else. The
  platform rules in `prompt.ts` keep only the protected core (grounding,
  safety, honesty, format).
- **No second pipeline:** the settings feed `decideReply` through
  `AssistantProfile.behavior`. The worker, the business test console and the
  admin preview all call it.
- **Priority order (§14),** in the prompt from highest to lowest:
  1. `HX-PLATFORM-RULES` (protected core)
  2. `HX-GLOBAL-BEHAVIOR` (settings, rules G1…)
  3. `HX-GLOBAL-INSTRUCTIONS` (enabled instructions, highest priority first, C1…)
  4. `HX-BUSINESS-SECTION` (the business's text and knowledge)
  5. The conversation

  Markers inside any text are neutralised, so no layer can impersonate a
  higher one.
- **Caching and no restart (§13):** each reply reads the configuration's
  `version` integer together with the business config, in the same round trip.
  The worker reloads the full configuration only when that version changes.
  A save bumps the version, so the next reply anywhere uses it.
- **Default fallback:** if the stored configuration is missing or invalid, the
  defaults are used and a warning is logged. If a read fails, the last good
  version is used.
- **Validation:** the server action validates with the strict schema, and the
  UI disables Save while anything is invalid. The SQL checks the shape: exactly
  the 10 section keys, all objects, at most 32 KB. An invalid configuration is
  never saved.

## 3. What is enforced in code (not only in the prompt)

| Rule | Where |
|---|---|
| **Image consent (§5).** Photos are offered, not sent, under "ask first". The offer is stored in `conversation_photo_offers`, so the customer's next message is the answer: a clear yes (Sinhala, Singlish or English) or an explicit request sends the photo without calling the model; a no declines; anything else leaves the offer ignored; an expired offer sends nothing. One open offer per chat, and a product is never offered twice in the same chat. | `ai-reply.ts` and `resolvePhotoOffer` |
| A photo is sent only for a product the reply is about, from the business's own catalog and storage folder | `reply.ts`, `app.ai_attach_photo` |
| A reply that claims an order, booking or payment the system did not make is blocked and handed over (`unverified_action_claim`) | `guard.ts` |
| Orders: quote first, then placed only after the customer confirms, by the database (unchanged) | `app.assistant_*` |
| Requests for a person, complaints and angry messages are handed over without calling the model (each switchable) | `handoverTrigger` |
| N clarifying questions in a row → handover (`repeated_unresolved`) | `ai-reply.ts` |
| The emoji limit is applied to every reply | `applyEmojiPolicy` |
| Summary for the team, owner notification, and assist after a handover (a business may only be stricter: switch it off or wait longer) | `ai-reply.ts` |
| Tenant isolation: knowledge, catalog and offers are read under the worker's RLS (`app.worker_tenant()`) | unchanged |

**Bookings:** Helixa has no booking or appointment system. The assistant
never confirms one (the guard blocks such a claim) and hands those chats to the
team.

## 4. Database

Migrations:

- `20261231100000_global_ai_behavior.sql`
  - `platform_ai_settings.config` (jsonb, shape-checked).
  - `ai_global_instructions`.
  - `ai_behavior_versions` (immutable).
  - Helpers `app.ai_behavior_lock` (admin, aal2, `HX072` when stale), `app.ai_behavior_commit` and `app.ai_behavior_changes`.
  - RPCs:
    - `admin_ai_behavior_save(config, version, reset)`
    - `admin_ai_instruction_save`
    - `admin_ai_instruction_set_enabled`
    - `admin_ai_instruction_delete` (`HX074` when over 50)
    - `admin_ai_behavior_restore(target, version)`
  - The old single text was migrated into one instruction, and `admin_save_global_ai_behavior` was dropped.
  - Rollback: `supabase/rollbacks/20261231100000_global_ai_behavior.down.sql`.
- `20261231200000_ai_photo_offers.sql`
  - `conversation_photo_offers`.
  - Members can read their own business's offers. The worker can read and insert offers, and can update only `status` and `resolved_at`, for its own tenant.
  - Rollback: `supabase/rollbacks/20261231200000_ai_photo_offers.down.sql`.

Audit actions:

- `ai.behavior_updated` and `ai.behavior_reset`, each recording `changes: {"section.field": {from, to}}` and the version.
- `ai.instruction_created`, `ai.instruction_updated`, `ai.instruction_enabled`, `ai.instruction_disabled` and `ai.instruction_deleted`, each with the before and after values.
- `ai.behavior_restored`.

Nothing is stored per business. The business columns `tone`, `reply_language_mode`, `fixed_language` and `weak_context_action` are kept, so the change is reversible, but the worker no longer reads them. The business Assistant page shows these settings as "Managed by Helixa".

## 5. Preview (safe test mode)

`/admin/ai-behavior/preview` sends an `ai.preview` job (queue `ai`). The
worker:

1. Reads the active behaviour.
2. Runs the same pre-model rules and `decideReply` against a built-in **sample business**, so no real business's knowledge is read.
3. Returns the decision, the photos it would send or offer, the steps it took and the applied settings and instructions.

It writes nothing: no message, order, conversation or usage record, and it
enqueues nothing. Scenarios: a new message, a pending photo offer, and after
an answer. Samples are provided in Sinhala, Singlish and English. Rate limit:
30 runs per admin every 10 minutes.

## 6. Environment variables

None added.

## 7. Tests

- `packages/ai/src/behavior.test.ts` and `preview.test.ts`: validation, fallback, layer order, priority, disabled instructions, the consent table in three languages, triggers, emoji, unverified claims, and the preview.
- `apps/worker/tests/orders.test.ts` (image consent, handover rules) and `global-behavior.test.ts`, covering spec §18 checks 1–7 and 10 against the real database.
- `supabase/tests/database/27_global_ai_behavior.test.sql`: storage, permissions (owner, support and aal1 are refused), validation, versions, CRUD, the worker's read-only access, audit, restore and the offers table.
- `apps/web/tests/e2e/global-ai-behavior.spec.ts`: business users are refused; settings (invalid values blocked, save, reset); instructions; preview; restore.
