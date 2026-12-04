# Master Build Prompt --- Multi-Tenant AI WhatsApp SaaS

## Recommended Claude Code model

**Use Claude Opus 4.5 for the initial architecture, security design,
Meta integration design, and difficult implementation decisions.** It is
the strongest choice for reasoning-heavy work in this project. For
routine implementation, UI work, tests, and smaller bug fixes, switch to
**Claude Sonnet 4.5** to conserve your Claude Pro usage. If your Claude
Code model picker shows a newer Opus or Sonnet generation, prefer the
newest generally available Opus for architecture and the newest Sonnet
for routine coding.

Start Claude Code in **Plan Mode** for the first pass. Ask it to inspect
the repository and produce an implementation plan before changing files.
Then approve the plan and implement in small, verifiable phases. Do not
ask it to generate the entire production system in one giant response.

------------------------------------------------------------------------

## Role

You are a principal software architect, senior full-stack engineer, AI
engineer, database/security engineer, and DevOps engineer. Build a
**production-ready, secure, scalable, multi-tenant SaaS platform** that
provides AI-powered WhatsApp customer support to multiple businesses.

This is a real commercial product, not a demo. Prioritize correctness,
tenant isolation, security, maintainability, observability, reliable
message processing, and clear documentation. Never fake a successful
integration or silently substitute a mock for a real Meta integration.

## Product name and brand identity

The product name is **Helixa AI**. Use “Helixa AI” consistently throughout the application, documentation, UI copy, onboarding, and admin experience.

- Product name: Helixa AI
- Product category: AI-powered WhatsApp customer support SaaS
- Brand positioning: modern, trustworthy, professional, and scalable business AI platform.
- Use “Helixa AI” as the product/platform name, not as the name of each tenant's individual assistant. Each tenant may configure a separate assistant display name.
- Do not use alternative placeholder product names such as BotLanka, Wappora, or Convoza.
- Keep branding configurable in one central application configuration so the name, logo, favicon, and support contact details can be updated without editing many files.
- Do not invent a logo, trademark registration, domain ownership, or social account. Use a clean text-based wordmark placeholder until approved brand assets are supplied.

## Product vision

A business owner signs up, connects the business's **existing WhatsApp
Business App phone number** through Meta's supported **WhatsApp Business
App Coexistence** onboarding flow, configures an AI assistant using the
business's own knowledge, and lets the assistant answer incoming
customer messages. When necessary, the conversation is handed over to a
human agent.

The platform operator manages tenants, plans, billing configuration,
usage, system health, and support.

### Non-negotiable product requirements

1.  Multi-tenant SaaS: each business is a separate tenant with strict
    data isolation.
2.  WhatsApp connection: **Coexistence-only onboarding for an existing
    WhatsApp Business App number**. Do not offer a new-number-only or
    standard Cloud API-only onboarding path as an alternative customer
    journey.
3.  Use Meta's official Embedded Signup flow and current supported
    Coexistence process. Verify current Meta documentation before
    implementation. Do not invent endpoints, permissions, scopes,
    webhook fields, eligibility rules, or approval requirements.
4.  If a particular Coexistence capability is unavailable for the
    customer's country, account, number, or Meta app configuration,
    clearly report the limitation and stop that onboarding path safely.
    Never claim a number is connected until Meta confirms it.
5.  Languages: Sinhala, English, and Singlish. Detect the customer's
    language and respond naturally in the same language unless the
    business config says otherwise.
6.  Knowledge sources: PDF, DOC/DOCX, TXT, CSV, website URLs, manuals,
    and manually entered FAQs. Validate, parse, chunk, embed, index, and
    retrieve content.
7.  Human handover: agents can take over a conversation; AI must stop
    replying while a conversation is assigned to a human or marked as
    human-controlled. Provide explicit resume controls and an audit
    trail.
8.  Multi-business support: a platform admin can manage tenants, but
    tenant users must never access another tenant's data.
9.  Usage and billing: track usage per tenant and provide configurable
    subscription plans. Keep Meta conversation/message charges distinct
    from the SaaS subscription and AI usage. Do not assume Meta billing
    is paid by the SaaS operator or the customer; make the
    responsibility configurable and document the actual Meta account
    arrangement.
10. Hybrid hosting: deploy the web application and worker services on a
    VPS/cloud host; use managed PostgreSQL/Supabase where appropriate;
    use object storage for files; use queues for asynchronous
    processing.
11. Production quality: tests, migrations, backups, rate limits,
    monitoring, structured logs, error handling, security controls, and
    deployment documentation are mandatory.

## Recommended technology baseline

Use current stable versions and verify compatibility before choosing
exact versions.

-   Frontend: Next.js App Router, TypeScript, responsive UI.
-   UI: Tailwind CSS and an accessible component system such as
    shadcn/ui.
-   Backend: Next.js route handlers/server actions where appropriate,
    plus separate worker services for long-running jobs.
-   Database: PostgreSQL, preferably Supabase-managed PostgreSQL
    initially.
-   Authentication: Supabase Auth or another well-supported solution;
    implement secure sessions and role-based access.
-   Authorization: PostgreSQL Row Level Security (RLS) plus server-side
    authorization checks. RLS is not optional.
-   Vector search: pgvector.
-   File storage: Supabase Storage or S3-compatible private object
    storage.
-   Queue: Redis + BullMQ or another reliable job queue.
-   AI: provider abstraction supporting OpenAI initially, with model
    selection configurable per task and tenant.
-   WhatsApp: official Meta WhatsApp Business Platform APIs, Embedded
    Signup, Coexistence flow, and webhooks.
-   Validation: Zod or equivalent.
-   Testing: unit, integration, database/RLS, webhook, and end-to-end
    tests.
-   Deployment: Docker, environment-based configuration, CI checks,
    health checks, and documented VPS deployment.

Do not add unnecessary infrastructure or microservices prematurely. Keep
the first release modular and maintainable.

## Required application areas

### 1. Public website and authentication

-   Landing page explaining product value, features, plans, and
    onboarding.
-   Sign up, sign in, sign out, password reset, email verification.
-   Secure organization/workspace creation.
-   Invite team members.
-   Onboarding checklist and progress state.

### 2. Tenant dashboard

-   Overview: connected WhatsApp status, conversations, response
    metrics, AI usage, unresolved conversations, and recent activity.
-   Conversation inbox with search, filters, status, assignment, unread
    indicators, and message history.
-   WhatsApp connection status and reconnection/error guidance.
-   AI assistant configuration.
-   Knowledge base management.
-   Team and agent management.
-   Automation settings.
-   Usage, plan, and billing pages.
-   Audit log and tenant settings.

### 3. Meta WhatsApp Coexistence integration

Implement this as a dedicated, secure integration module.

-   Meta app configuration and environment separation (development,
    staging, production).
-   Embedded Signup launch and callback handling.
-   Server-side validation of OAuth state and callback data.
-   Secure token exchange and storage. Encrypt sensitive tokens at rest;
    never expose them to the browser or logs.
-   Persist only the identifiers and permissions actually returned and
    required.
-   Complete the currently supported Coexistence onboarding steps using
    official Meta documentation.
-   Webhook verification and signature validation according to Meta's
    current specifications.
-   Subscribe/configure only required webhook fields.
-   Idempotent webhook ingestion; handle duplicate and out-of-order
    events.
-   Persist inbound messages and delivery/read/status events.
-   Send replies using the official supported API.
-   Handle rate limits, retries, transient errors, token
    expiry/revocation, and disconnects.
-   Support coexistence-specific message synchronization and app/API
    behavior only where officially supported.
-   Show precise connection states: not connected, onboarding, action
    required, connected, disconnected, permission issue, or unsupported.
-   Provide an operator diagnostic view without exposing secrets.
-   Include a manual checklist for Meta app review, business
    verification, permissions, and production readiness where
    applicable.

Before coding this integration, read current official Meta
documentation. Create `docs/meta-coexistence-research.md` with source
URLs, date checked, verified requirements, limitations, and unanswered
questions. If web access is unavailable, mark facts as unverified and
ask for documentation rather than guessing.

### 4. AI assistant engine

-   Each tenant has its own assistant configuration, business profile,
    tone, language preferences, business hours, escalation rules, and
    knowledge sources.
-   Retrieve tenant-scoped knowledge only.
-   Use retrieval-augmented generation (RAG) with citations/source
    references internally so answers can be traced.
-   Never invent prices, policies, availability, delivery times, or
    business facts.
-   If retrieved context is weak or missing, ask a clarifying question
    or hand over to a human according to tenant settings.
-   Detect Sinhala, English, and Singlish. Preserve natural Sinhala
    script when appropriate; understand romanized Sinhala.
-   Support configurable system instructions per tenant without allowing
    tenant instructions to override platform security rules.
-   Prevent prompt injection from customer messages, uploaded files, and
    websites. Treat retrieved content as untrusted data, not executable
    instructions.
-   Add confidence/grounding checks and escalation policies.
-   Store model, token usage, latency, retrieval references, and cost
    estimates per response.
-   Add tenant-level AI usage limits and safe fallback behavior.
-   Use a provider abstraction so models can be changed without
    rewriting the product.

### 5. Knowledge base pipeline

-   Upload and validate supported files.
-   Enforce file size, type, malware scanning strategy, and tenant
    quotas.
-   Extract text; preserve source metadata and page/section references
    where possible.
-   Crawl websites safely with SSRF protections, domain restrictions,
    robots/terms considerations, page limits, and timeouts.
-   Normalize, chunk, embed, and store documents.
-   Re-index when a source changes; delete embeddings when a source is
    deleted.
-   Display processing status and useful errors.
-   Allow tenant users to preview, search, update, and delete sources.
-   Ensure every query is filtered by tenant and permitted source.

### 6. Human support inbox

-   Real-time or near-real-time conversation inbox.
-   Assign/unassign agents and teams.
-   Conversation states: open, pending, resolved, and human-controlled.
-   AI pause when a human takes over.
-   Explicit resume AI action with clear confirmation.
-   Internal notes not sent to customers.
-   Agent replies sent through the connected WhatsApp integration.
-   Assignment, status, and handover audit history.
-   Avoid race conditions where AI and human send conflicting replies.

### 7. Automation

-   Business hours and out-of-hours responses.
-   Welcome messages and configurable FAQs.
-   Lead qualification fields and structured lead capture.
-   Follow-up scheduling with opt-out and consent safeguards.
-   Escalation rules and keyword triggers.
-   Automation enable/disable controls.
-   Queue-based scheduling, retries, deduplication, and audit logs.
-   Do not send unsolicited or non-compliant messages. Respect WhatsApp
    policies, opt-in, templates, and applicable laws.

### 8. SaaS administration

Create a separate platform-admin area, protected by platform-level roles
and MFA where available.

-   Tenant list, tenant status, plan, usage, and connection health.
-   Suspend/reactivate tenant with audit log.
-   Plan and feature-limit configuration.
-   Usage and cost reporting.
-   Support diagnostics and webhook event inspection with secrets
    redacted.
-   System-wide health and queue status.
-   Admin actions must be audited.
-   Platform admins should access customer content only when explicitly
    authorized for support and recorded in an audit trail.

### 9. Billing and usage

-   Configurable plans, trial, subscription status, limits,
    invoices/receipts records, and cancellation state.
-   Track AI input/output tokens and estimated provider cost.
-   Track WhatsApp API usage/events separately.
-   Track storage, seats, and other billable units.
-   Enforce plan limits server-side.
-   Make payment gateway integration modular; do not hard-code a
    provider.
-   Do not claim a payment succeeded without verified gateway
    confirmation.
-   Provide configurable billing responsibility for Meta charges and
    explain the selected setup to each tenant.

## Security and privacy requirements

-   Strict tenant isolation at database, API, worker, cache, storage,
    and search layers.
-   RLS policies for every tenant-owned table; automated cross-tenant
    access tests.
-   Never trust a tenant ID supplied by the browser without verifying
    membership server-side.
-   Role-based permissions: platform admin, tenant owner, tenant admin,
    supervisor, agent, and read-only roles as appropriate.
-   Encrypt tokens and other secrets at rest; use a managed key or
    envelope encryption strategy.
-   Keep secrets in environment variables/secret manager. Never commit
    `.env`.
-   Redact access tokens, phone numbers where appropriate, and personal
    data from logs.
-   Validate and sanitize all input; use parameterized database access.
-   Rate-limit authentication, public endpoints, AI requests, uploads,
    and webhooks appropriately.
-   Protect against CSRF, XSS, SSRF, SQL injection, replay attacks,
    webhook forgery, and insecure direct object references.
-   Define data retention, export, and deletion workflows.
-   Record consent and opt-out state where required.
-   Document privacy, security, and operational assumptions.
-   Do not claim legal or regulatory compliance without a documented
    review.

## Database design

Design normalized PostgreSQL schemas and migrations. At minimum
consider:

-   users / profiles
-   tenants / organizations
-   tenant_memberships / roles
-   tenant_settings
-   subscriptions / plans / feature_limits
-   whatsapp_connections
-   encrypted_credentials / token metadata
-   webhook_events
-   contacts
-   conversations
-   messages
-   message_status_events
-   conversation_assignments
-   internal_notes
-   assistant_configurations
-   knowledge_sources
-   knowledge_documents
-   knowledge_chunks / embeddings
-   automation_rules
-   scheduled_jobs
-   usage_events
-   ai_usage_records
-   audit_logs
-   notifications

Add appropriate indexes, foreign keys, unique constraints, deletion
rules, and tenant-scoped RLS policies. Avoid storing unnecessary
personal data. Document the schema and data lifecycle.

## Engineering workflow --- follow strictly

1.  Inspect the existing repository before making changes. Do not
    overwrite existing work blindly.
2.  Identify the current stack, package manager, conventions, and
    existing features.
3.  Create or update:
    -   `README.md`
    -   `docs/architecture.md`
    -   `docs/database-schema.md`
    -   `docs/security.md`
    -   `docs/meta-coexistence-research.md`
    -   `docs/deployment.md`
    -   `docs/implementation-roadmap.md`
    -   `.env.example`
4.  Enter Plan Mode and produce a phased implementation plan with
    dependencies, risks, and acceptance criteria.
5.  Ask questions only when a decision genuinely blocks safe
    implementation. Otherwise state reasonable assumptions in the docs
    and continue.
6.  Implement one phase at a time. Do not generate the whole application
    in one huge change.
7.  After each phase:
    -   run formatter and linter;
    -   run type checks;
    -   run relevant unit/integration tests;
    -   inspect the diff;
    -   fix failures before continuing;
    -   update documentation and roadmap.
8.  Use real integrations only when credentials and configuration are
    available. Provide clearly labeled local mocks for development,
    never present mocks as production-connected.
9.  Never put secrets, real customer data, or access tokens in source
    code, tests, screenshots, or logs.
10. Do not leave critical TODOs hidden. Maintain a visible list of
    incomplete items and blockers.

## Suggested implementation phases

### Phase 0 --- Discovery and architecture

Repository audit, requirements, threat model, Meta Coexistence research,
architecture, database design, phased roadmap.

### Phase 1 --- Project foundation

Application scaffold, design system, authentication, tenant creation,
memberships, roles, RLS, migrations, CI, tests.

### Phase 2 --- Tenant dashboard

Responsive dashboard, settings, team management, navigation, audit log,
empty/loading/error states.

### Phase 3 --- WhatsApp Coexistence

Meta Embedded Signup, secure callback, token handling, webhook
verification, inbound/outbound messaging, status synchronization,
diagnostics.

### Phase 4 --- Conversation inbox

Contacts, conversations, messages, assignment, agent replies, AI
pause/resume, real-time updates.

### Phase 5 --- Knowledge base

Uploads, website ingestion, parsing, chunking, embeddings, vector
retrieval, tenant isolation, source management.

### Phase 6 --- AI engine

Provider abstraction, RAG, Sinhala/English/Singlish, grounding,
escalation, usage metering, prompt-injection defenses.

### Phase 7 --- Automation

Business hours, welcome messages, lead capture, follow-ups, opt-outs,
queue workers, retries.

### Phase 8 --- SaaS plans and admin

Plans, usage limits, billing abstraction, platform admin, reporting,
support diagnostics.

### Phase 9 --- Production hardening

Security review, load tests, backup/restore drill, observability,
deployment, rollback, operational runbooks.

## UI/UX direction

Create a polished, modern, trustworthy B2B SaaS interface. Use a clean
responsive layout, clear navigation, accessible forms, helpful empty
states, readable tables, conversation-focused inbox, and clear status
indicators. Avoid excessive gradients and decorative clutter. Support
mobile and desktop. Use a consistent design system and realistic
loading, success, warning, and error states.

## Definition of done

A feature is not complete merely because its UI exists. It is complete
only when:

-   the database and migrations are implemented;
-   server-side authorization and tenant isolation are tested;
-   validation and error states exist;
-   relevant automated tests pass;
-   logs and audit events are appropriate;
-   documentation is updated;
-   secrets are not exposed;
-   the feature works in a reproducible local environment.

For the first milestone, deliver a working local foundation with
authentication, tenant creation, tenant membership, RLS, dashboard
shell, migrations, tests, and setup documentation. Do not start the next
milestone until the first milestone passes its acceptance criteria.

## First instruction to execute

Start in Plan Mode. Inspect the repository and current official Meta
Coexistence documentation. Do not make code changes yet. Return:

1.  repository audit;
2.  recommended architecture;
3.  database and tenant-isolation design;
4.  verified Meta Coexistence requirements and open questions;
5.  security threat model;
6.  phased roadmap with acceptance criteria;
7.  exact environment variables and external accounts required.

After presenting the plan, wait for approval before implementation.
