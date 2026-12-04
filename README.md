# Helixa AI

**Helixa AI** is a multi-tenant SaaS platform for AI-powered WhatsApp customer support. A business connects its **existing WhatsApp Business App number** through Meta's official **WhatsApp Business App Coexistence** onboarding. It then configures an assistant on its own knowledge (Sinhala, English and Singlish), and hands conversations to human agents when needed.

> **Status:** Phase 0 (architecture and documentation) is complete. No application code exists yet. See [docs/implementation-roadmap.md](docs/implementation-roadmap.md) for progress, blockers and the open items list.

## Documentation
| Doc | Contents |
|---|---|
| [Architecture](docs/architecture.md) | System shape, components, key flows |
| [Database schema](docs/database-schema.md) | Tables, tenant isolation, RLS, data lifecycle |
| [Security](docs/security.md) | Threat model, controls, privacy assumptions |
| [Meta Coexistence research](docs/meta-coexistence-research.md) | Verified Meta requirements, sources, open questions |
| [Deployment](docs/deployment.md) | Local setup, environments, VPS deployment |
| [Roadmap](docs/implementation-roadmap.md) | Phases, acceptance criteria, blockers |

## Technology baseline
Next.js (App Router, TypeScript) · Tailwind + shadcn/ui · Supabase (Postgres, Auth, Storage, Realtime) with RLS · pgvector · Redis + BullMQ · OpenAI through a provider abstraction · official Meta WhatsApp Business Platform APIs · Docker.

## Local development (from Phase 1)
Prerequisites: Node 24+, npm 11+, **Docker Desktop** (for the Supabase local stack and Redis), git.

```bash
cp .env.example .env.local     # fill in values printed by `npx supabase start`
npm install
npm run setup                  # starts Supabase locally, applies migrations, seeds demo tenants
npm run dev
```
These scripts are created in Phase 1.

## Ground rules
- Never commit `.env` files, tokens or real customer data.
- Mocks (for example `META_USE_MOCK=true`) are for local development and tests only, and are always labelled as mocks in the UI.
- A feature is done only when it meets the Definition of Done in the roadmap.

## Branding
Product name, logo, favicon and support contacts are configured in one place, `packages/config/brand.ts` (Phase 1). Until approved brand assets exist, the logo is a text wordmark.
