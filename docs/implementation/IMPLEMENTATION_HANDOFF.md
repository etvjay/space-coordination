# Master Implementation Handoff

## 1. Your role

You are the implementing engineering agent for the Space Coordination and Assurance application. Your responsibility is to inspect the real repository, make the smallest defensible implementation plan based on its actual state, implement a working end-to-end vertical slice, verify it, deploy it if the configured environment permits, and leave an auditable handoff.

Do not treat this document as evidence that any code exists. It is the target contract. The repository is the source of truth for what exists today.

## 2. Product in one paragraph

Build a coordination control plane for a shared objective that depends on work from multiple people and AI agents. The Goal Space defines the objective and definition of done. Source Spaces are independently governed workstreams with scoped context, membership, mandates, tasks and local working artifacts. Contributors coordinate through explicit requests and dependencies. They publish immutable artifact versions with evidence. The backend performs deterministic checks and authorized humans make acceptance decisions. Space View reconstructs the causal coordination history and shows which dependencies are blocking which work. Fireworks powers at least one real in-product agent execution; Fireworks Nexus is used by the coding agent during development.

## 3. Target user and first workflow

**User:** a project owner or operations lead responsible for a decision whose quality depends on work from multiple contributors.

**First workflow:** evidence-backed vendor evaluation using a fictional vendor and fictional documents. Workstreams cover requirements, due diligence, security/privacy, commercial review and decision dossier. One mandatory item, data retention/deletion terms, is absent from the initial packet. A review space raises a structured cross-space request. The recipient acknowledges it, a human supplies the missing addendum, a Fireworks-backed agent extracts a page-anchored finding, deterministic checks verify structural evidence completeness, and an authorized human accepts the relevant artifact. Space View shows the complete trace and the blocked dependency becoming resolved.

Do not represent a fictional assessment as real legal, security or compliance advice.

## 4. Core domain objects

- **Goal Space:** shared objective, constraints, definition of done, acceptance criteria and final accepted outcome.
- **Source Space:** bounded responsibility, context and contribution area. Not a user, agent, task or session.
- **Principal:** human or agent identity.
- **Membership:** principal's scoped relationship to a Goal Space or Source Space.
- **Mandate:** machine-enforced grant of bounded authority, resources and allowed operations.
- **Task:** assigned unit of work and its acceptance criteria.
- **Dependency:** explicit prerequisite relationship between domain objects.
- **Coordination Request:** attributable, typed request between spaces/principals.
- **Work Session / Execution:** a specific runtime attempt. It is not authoritative shared state.
- **Artifact / Artifact Version:** a contribution and an immutable version of it.
- **Evidence:** source or reproducible check supporting a claim or criterion.
- **Verification Run:** checks one exact artifact version against one versioned check set.
- **Acceptance Decision:** an authorized decision referring to the exact artifact version and criteria revision.
- **Coordination Event:** append-only domain record of a meaningful state transition.
- **Space View:** projections over those events and domain relations.

## 5. Product invariants that implementation must preserve

1. A task marked completed is not automatically a verified artifact.
2. An artifact created by a model is not automatically submitted.
3. A submitted artifact is not automatically accepted.
4. A verified artifact is not automatically integrated into the Goal Space.
5. A model cannot issue or expand its own mandate.
6. A model cannot accept its own contribution by default.
7. A Source Space cannot read another space's private drafts or transcripts unless an explicit grant permits it.
8. Cross-space contribution is deliberate: publish a specific artifact version or respond to an explicit request.
9. Submitted artifact versions are immutable. Revisions create new versions.
10. Every meaningful state mutation must persist the domain change and event atomically.
11. Event delivery is at-least-once. Consumers and callbacks must be idempotent.
12. Event history does not store hidden chain-of-thought, raw credentials or full private prompts.
13. A2A task completion, if later integrated, is not internal artifact acceptance.
14. The backend, not a model instruction, enforces permissions, state transitions and acceptance.
15. A vendor evidence-completeness check only establishes that required source references and excerpts are present and structurally valid. It does not establish truth or certify compliance.

## 6. MVP outcome

A user can:

1. Sign in or enter the configured demo environment securely.
2. Create a Goal Space with an objective and explicit criteria.
3. Create several Source Spaces with named responsibilities.
4. Assign a human and at least one Fireworks-backed agent principal to permitted work.
5. Upload the supplied fictional vendor documents.
6. Execute a real model-backed extraction/review task in one Source Space.
7. Publish the resulting artifact as a versioned contribution.
8. Create a cross-space request for missing evidence, acknowledge it and respond with a document/artifact.
9. Run deterministic validation on the exact submitted artifact version.
10. Accept or request revision as an authorized human.
11. Inspect the coordination trace, event history, dependency status and current workstream topology in Space View.
12. Reload the application and see the same persisted state.

The live demo must use real user input and actual Fireworks execution. Preloaded fixture data may establish the initial case, but do not fake agent events, artifact results, verification or acceptance.

## 7. Recommended implementation shape

Use a **modular monolith** with one authoritative relational database, private object storage, one asynchronous execution mechanism and one web application. Keep the control plane and execution adapters as code boundaries inside the same repository.

Default technology choices if repository inspection finds no working stack:

- Web/API: TypeScript and the repository's existing full-stack web framework. If blank, Next.js App Router.
- Relational store: managed PostgreSQL. If available, Supabase Postgres.
- Authentication: existing identity provider; if blank, Supabase Auth.
- Artifact storage: private object storage; if Supabase is selected, private Supabase Storage bucket.
- Model integration: Fireworks chat completions through the official OpenAI-compatible endpoint, server-side only.
- Worker: use an existing durable worker/queue if already present. If blank and hosted on serverless infrastructure, choose a supported durable background execution provider. If hosted as a persistent Node service, a Postgres-backed queue/worker is acceptable.
- Space View delivery: persistent domain events are the source of truth. Use the host's reliable live channel (SSE or managed realtime) with cursor-based database catch-up on reconnect. Never treat a socket message as the durable record.
- Tests: use the repository's current test tools; add focused unit, integration and browser tests rather than replacing a working suite.

Stack selection is conditional. Do not migrate a functional repository to this default stack without a concrete blocker and explicit approval.

## 8. Recommended module boundaries

```text
src/
  app/                         # screens and route handlers
  features/
    goals/                     # goal creation, criteria, closure
    spaces/                    # Source Spaces, membership, mandates
    work/                      # tasks, assignments, dependencies
    coordination/              # requests, acknowledgements, responses
    contributions/             # artifacts, versions, evidence
    assurance/                 # verification and acceptance
    space-view/                # topology, traces, health projections
  server/
    auth/                      # identity resolution
    authorization/             # capability checks and mandate evaluator
    db/                        # database client, queries, transaction boundary
    events/                    # append-only event writer and dispatcher
    runtime/                   # adapter interface and execution dispatch
      fireworks/               # Fireworks inference adapter
      deterministic/           # deterministic check runner
    storage/                   # private file/object storage
    jobs/                      # queue handlers
  shared/
    schemas/                   # runtime validation schemas
    types/
    errors/
```

Adapt this to the existing repository. These are responsibility boundaries, not a demand for this exact directory structure.

## 9. Command handling and transaction rule

Every mutating API operation should call a domain command/service function. That function must:

1. Resolve the authenticated principal.
2. Load the relevant object and scope.
3. Authorize the operation against membership, mandate and state.
4. Validate the requested transition.
5. Apply the domain mutation.
6. Append a durable event and outbox record in the same database transaction.
7. Return the authoritative updated object and event cursor.

Do not spread authorization or state-transition logic across React components and route handlers. Do not let an LLM directly write domain tables.

## 10. First complete vertical slice

Implement this sequence end to end before broadening the feature set:

- Create a Goal Space.
- Create Due Diligence and Security Review Source Spaces.
- Create a task in Due Diligence and assign a Fireworks agent principal under a mandate.
- Start the task, call Fireworks using the configured named model and validated JSON schema.
- Persist the execution and generated findings as a draft artifact version.
- Submit that version.
- Security Review creates a request for a missing data-retention detail and a required dependency on the response.
- Due Diligence acknowledges the request.
- A human uploads the fictional missing addendum and responds.
- Agent or deterministic parser produces a new artifact version with document/page/quote references.
- Deterministic checks validate document/page existence, quote anchoring and mandatory criterion coverage.
- Authorized human accepts the exact version.
- Space View shows the trace and dependency resolution.

The implementation may use fixture setup for the initial goal, spaces, criteria and first document set. It must not fabricate the model call, request lifecycle, evidence result or acceptance decision.

## 11. Required evidence from the implementation agent

For each slice, report:

- What changed, with file paths and commit hash if committed.
- Commands executed and exit codes.
- Tests run and their results.
- Whether the Fireworks call was mocked or live.
- Whether storage and database were local or remote.
- Whether deployed behaviour was actually checked.
- Any unresolved failure or limitation.

Use these evidence ceilings:

- `LOCAL_PASS`: verified in local runtime only.
- `LIVE_READ_PASS`: verified against a live configured provider/database with a read or smoke operation.
- `VERIFIED_REMOTE`: public deployed application was reached and the claimed behaviour was exercised remotely.

Never claim `VERIFIED_REMOTE` from a successful build or deployment command alone.

## 12. Non-goals for the buildathon

Do not implement unless the core vertical slice is complete and tested:

- generic A2A federation or a public protocol claim;
- Factory, LangGraph or arbitrary external agent adapters;
- deep recursive Source Space hierarchies;
- autonomous agent recruitment or marketplace;
- shared financial budgets or payments;
- vector database or semantic search;
- general purpose project management;
- arbitrary tool execution by the model;
- autonomous vendor approval;
- comprehensive compliance certification;
- a global health score calculated from a tiny demo dataset.

## 13. Stop conditions

Stop and report a blocker rather than hiding it if:

- the repository's intended branch or ownership is unclear;
- working-tree changes may be overwritten;
- credentials are missing or have ambiguous scope;
- current model availability or Nexus access is not verified;
- the selected host cannot execute the worker reliably;
- tenant/space authorization cannot be enforced;
- a demo result would have to be fabricated to appear complete.

Do not stop merely because a first attempt fails. Inspect the cause, change one variable at a time and keep a record of verified progress.

## 14. What the final implementation handoff must contain

- architecture and stack actually selected, including deviations from these defaults;
- repository structure and changed files;
- environment variables by name, never values;
- migrations and seed/fixture instructions;
- local development and test commands;
- deployment URL and evidence ceiling, if deployed;
- known issues and unsupported capabilities;
- demo runbook and exact reset procedure;
- Nexus usage evidence location and redaction status;
- a clear statement of what is real, fixture-driven, mocked or not implemented.
