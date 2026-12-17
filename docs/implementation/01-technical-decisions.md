# 01 — Technical Decisions and Stack Selection

**Decision style:** repository-first, default-second. These choices are a reference implementation path, not permission to replace a working stack.

## 1. Decisions that are already fixed

| Area | Decision |
|---|---|
| Architecture | Modular monolith with a coordination control plane and separate execution adapters. |
| Authoritative state | Relational database current state plus append-only domain events and an outbox. Not full event sourcing. |
| File storage | Private object storage; immutable submitted artifact versions. |
| Model calls | Server-side Fireworks API through a provider adapter. |
| Buildathon tooling | Use Fireworks Nexus from the selected local coding agent and preserve genuine usage evidence. |
| Authorization | Backend-enforced membership, mandate and capability checks. |
| Space View | Derived from durable coordination events and domain relationships. |
| Acceptance | Authorized human or explicit deterministic policy. Default demo uses human final acceptance. |
| Interoperability | Use A2A/MCP/OpenTelemetry where appropriate; do not implement them again. |
| MVP scope | One real Fireworks executor, one real human path, explicit cross-space request, deterministic evidence validation and live/refreshable Space View. |

## 2. Repository-first stack selection

The implementation agent must inspect the repository before selecting any stack. If these capabilities already exist and work, reuse them:

- framework and routing;
- database and migrations;
- authentication;
- private file storage;
- background job infrastructure;
- deployment platform;
- UI component and testing system.

Do not introduce a second database, auth provider or frontend framework simply because the reference stack below is familiar.

## 3. Recommended default for a blank repository

| Concern | Default | Reason / constraint |
|---|---|---|
| Application | Next.js App Router + TypeScript | One app for screens, authenticated API routes and deployment. |
| UI | Existing design system; otherwise Tailwind CSS and a small accessible component set | Build clear operational surfaces, not a custom component framework. |
| Database | Supabase PostgreSQL | Relational constraints, transactions and managed operations. |
| Auth | Supabase Auth | Human identity and sessions. Agent identities remain application principals, not fake user sessions. |
| Object storage | Private Supabase Storage bucket | Original documents and generated artifacts stay private. |
| DB access | Server-only Supabase client/service role plus explicit authorization service | Browser must not receive service-role credentials. |
| Schema management | SQL migrations in version control | Keep constraints and RLS policy changes reviewable. |
| Runtime validation | Zod or existing equivalent | Validate all incoming commands and model outputs at runtime. |
| Background execution | Existing durable queue if present. If none, choose one after inspecting host limits. | Long model calls should not depend on a fragile browser request. |
| Live updates | Supabase Realtime or SSE, backed by durable event cursor and catch-up query | Live transport is not the source of truth. |
| Tests | Existing test stack; otherwise Vitest + Playwright | Unit/domain tests plus end-to-end browser proof. |
| Hosting | Existing configured host; otherwise Vercel for Next.js + Supabase | Do not assume accounts or credentials exist. |

### Worker decision rule

Choose exactly one MVP execution mechanism after repository/host inspection:

1. **Existing queue/worker:** reuse it.
2. **Serverless host:** use an existing durable job provider or a minimal supported provider integration. Verify retries, timeout, idempotency and deployed callback delivery.
3. **Persistent Node host:** a Postgres-backed queue and separate worker process are acceptable.
4. **No worker can be configured in the build window:** implement a clearly bounded synchronous demo call only if the host supports its timeout and the call reliably completes. Record this as a demo constraint, not durable production execution.

Do not use fire-and-forget promises after returning an HTTP response. They may be terminated by serverless runtimes.

### Live update decision rule

- Prefer an existing managed realtime transport.
- If using SSE, the server must support stream duration and authorization; every reconnect must fetch persisted events after the last durable cursor.
- If using Supabase Realtime, subscribe to inserts on `domain_events`, authorize the channel, and run `GET events?after=<cursor>` on initial load and every reconnect.
- A browser event buffer is never the durable event store.

## 4. Architecture decision records

### ADR-001: Modular monolith

**Decision:** One application deployment and clear module boundaries.  
**Reason:** The MVP requires transactionally consistent coordination state. Microservices would add network failure modes without adding product value.  
**Revisit when:** independent scaling, team ownership or compliance boundaries justify service separation.

### ADR-002: Relational current state + append-only events

**Decision:** Store authoritative current objects in relational tables and append events in the same transaction.  
**Reason:** Straightforward queries and state validation plus inspectable history. Avoid a full event-sourcing framework.  
**Invariant:** A domain mutation and its durable event/outbox record commit atomically.

### ADR-003: Runtime-neutral interface, one shipped runtime

**Decision:** Define an adapter interface; ship Fireworks and deterministic adapters only.  
**Reason:** A stable seam helps future integration without falsely claiming cross-runtime support now.

### ADR-004: Fireworks named model for application calls

**Decision:** Configure a concrete model resource identifier in `FIREWORKS_MODEL`. Do not assume the general chat-completions endpoint accepts Nexus `auto`.  
**Reason:** The Fireworks serverless quickstart shows named model resources and the OpenAI-compatible API.  
**Revisit when:** an explicitly documented app-runtime router is selected and tested.

### ADR-005: Evidence structure before trust claims

**Decision:** The demo checks existence, provenance, document/page anchors and quotation presence. A human accepts the finding.  
**Reason:** These checks are reproducible and honest. They do not prove the cited statement is true.

### ADR-006: No global health score in MVP

**Decision:** Display raw counts, states and explicit latency measures.  
**Reason:** A small demonstration dataset cannot support an opaque productivity/health score.

## 5. Required environment variable names

Use `reference-implementation/.env.example`. Never commit secret values.

Core:

- `NEXT_PUBLIC_APP_URL`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (server only)
- `FIREWORKS_API_KEY` (server only)
- `FIREWORKS_MODEL`

Optional according to selected infrastructure:

- `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`, or existing queue credentials;
- object-storage configuration if not Supabase Storage;
- error reporting and telemetry credentials.

## 6. Dependency policy

Before adding a dependency:

1. Check whether the repository already has an equivalent.
2. Check current compatibility with the installed Node/runtime/framework versions.
3. Prefer maintained official SDKs over handwritten protocol clients.
4. Add only what a concrete implementation slice needs.
5. Record why it exists and how it is tested.

Do not add vector search, Redis, Kafka, Kubernetes, a separate agent orchestration framework or a workflow engine unless the inspected repository already uses it or the MVP cannot be implemented without it.

## 7. Exact decisions to record after reconnaissance

The implementation agent must update `docs/implementation/decisions.md` with:

- selected stack and version evidence;
- database and migration mechanism;
- authentication/session verification path;
- storage provider and private access pattern;
- execution queue/worker mechanism and timeout limit;
- live event transport and reconnect strategy;
- deployment target and its execution constraints;
- Fireworks model id confirmed available to the configured account;
- any deviations from this handoff and why.
