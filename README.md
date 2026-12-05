# Helixa AI

**Helixa AI** is a multi-tenant SaaS platform for AI-powered WhatsApp customer support. A business connects its **existing WhatsApp Business App number** through Meta's official **WhatsApp Business App Coexistence** onboarding. It then configures an assistant on its own knowledge (Sinhala, English and Singlish), and hands conversations to human agents when needed.

> **Status:** Phases 1–2 (auth, workspaces, roles, RLS, dashboard, audit log), 4 (team inbox), 5 (knowledge base), 6 (AI engine), 7 (automation: business hours, welcome and out-of-hours replies, keyword rules, lead questions, consented follow-ups, STOP/START, templates) 8 (plans and limits, trials, invoices with staff-recorded payments, usage and billing pages, platform admin area with two-step verification) and 9 (rate limits, data export, workspace deletion, customer erasure, retention, alerts, Docker deployment, runbooks, load test and restore drill) are done locally. Online payments wait for a gateway choice. Phase 3 (WhatsApp coexistence) is **complete except live verification**. WhatsApp runs against a clearly labelled **local mock**, and AI against a labelled **mock** model, until the Meta setup and an OpenAI key exist. See [docs/implementation-roadmap.md](docs/implementation-roadmap.md) for progress, blockers and open items.

## Documentation
| Doc | Contents |
|---|---|
| [Architecture](docs/architecture.md) | System shape, components, key flows |
| [Database schema](docs/database-schema.md) | Tables, tenant isolation, RLS, data lifecycle |
| [Security](docs/security.md) | Threat model, controls, privacy assumptions |
| [Meta Coexistence research](docs/meta-coexistence-research.md) | Verified Meta requirements, sources, open questions |
| [Deployment](docs/deployment.md) | Local setup, environments, VPS deployment |
| [Roadmap](docs/implementation-roadmap.md) | Phases, acceptance criteria, blockers |
| [Runbooks](docs/runbooks/README.md) | Deploy, rollback, incidents, secret rotation, backup/restore drill, load test, data requests |

## Technology baseline
Next.js (App Router, TypeScript) · Tailwind + shadcn/ui · Supabase (Postgres, Auth, Storage, Realtime) with RLS · pgvector · Redis + BullMQ · OpenAI through a provider abstraction · official Meta WhatsApp Business Platform APIs · Docker.

## Local development
Prerequisites: Node 24+, npm 11+, **Docker Desktop** running, git.

```bash
npm install
npm run setup     # starts Supabase + Redis and writes local-only apps/web/.env.local and apps/worker/.env.local
npm run dev       # web on http://localhost:3000 + the background worker
```

Locally, WhatsApp, embeddings and the AI assistant run against clearly labelled **mocks** (`META_USE_MOCK=true`, `AI_USE_MOCK=true`), so nothing is sent to Meta or OpenAI. The mock assistant quotes your knowledge; it is not an AI model and does not translate.

| What | Where |
|---|---|
| App | http://localhost:3000 |
| Local email inbox (confirmations, resets) | http://127.0.0.1:54324 |
| Supabase Studio | http://127.0.0.1:54323 |
| Seeded logins (local only) | `owner@acme.test`, `admin@acme.test`, `supervisor@acme.test`, `agent@acme.test`, `viewer@acme.test`, `owner@beta.test`, platform admin `platform@helixa.test` (needs the seeded authenticator: see docs/deployment.md §2f), password `HelixaDev2026!` |

### Commands
| Command | Purpose |
|---|---|
| `npm run lint` / `npm run typecheck` / `npm test` | Static checks and unit tests (all workspaces) |
| `npm run db:test` | pgTAP database tests (RLS, isolation, RPC authorization) |
| `npm run test:integration` | API-level isolation tests (web) and the worker pipeline tests, against local Supabase |
| `npm run test:e2e` | Playwright end-to-end tests (starts the web app and the worker) |
| `npm run db:reset` | Recreate the local database from migrations + seed |
| `npm run db:types` | Regenerate `apps/web/src/lib/database.types.ts` after a migration |
| `npm run setup -- --with-clamav` | Also start the local ClamAV malware scanner (optional) |
| `npm run eval -w @helixa/ai` | AI evaluation set (Sinhala/English/Singlish Q&A); uses OpenAI when `OPENAI_API_KEY` is set, else the mock |
| `npx tsx scripts/load/webhook-burst.ts` | Load test: signed webhook burst + AI queue against the local stack (docs/runbooks/load-test.md) |
| `bash scripts/drill/restore-drill.sh` | Backup and restore drill into a throwaway local stack (docs/runbooks/restore-drill.md) |
| `npm run format` | Prettier |

### Repository layout
```
apps/web            Next.js app (App Router), incl. the Meta webhook route
apps/worker         BullMQ worker: webhooks, WhatsApp connect/sync/send (holds the KEK), knowledge indexing, AI replies
packages/config     brand config + env validation
packages/core       RBAC matrix, Zod schemas, safe redirects, error mapping
packages/crypto     envelope encryption, key rotation, log redaction
packages/ai         chat + embeddings (OpenAI adapters + LOCAL MOCKs), language detection, prompts, grounding guard, eval set
packages/ingest     file detection, parsers, chunker, SSRF-safe crawler, ClamAV client
packages/jobs       typed BullMQ queues, job IDs and queue counts
packages/billing    payment provider interface (manual provider), money formatting, subscription states
packages/meta       webhook verification/parsing, Graph client, state machine, LOCAL MOCK
supabase/           config, migrations, seed, pgTAP tests, email templates
scripts/setup.mjs   local setup
scripts/load        webhook burst load test (local only)
scripts/drill       backup/restore drill and storage policy capture
docker-compose.yml  local Redis
deploy/             production Compose stack, Caddyfile, env templates (Dockerfiles live in apps/web and apps/worker)
docs/               architecture, schema, security, Meta research, deployment, roadmap, runbooks/
```

## Ground rules
- Never commit `.env` files, tokens or real customer data.
- Mocks (for example `META_USE_MOCK=true`) are for local development and tests only, and are always labelled as mocks in the UI.
- A feature is done only when it meets the Definition of Done in the roadmap.

## Branding
Product name, logo, favicon and support contacts are configured in one place, [packages/config/src/brand.ts](packages/config/src/brand.ts). Until approved brand assets exist, the logo is a text wordmark.
