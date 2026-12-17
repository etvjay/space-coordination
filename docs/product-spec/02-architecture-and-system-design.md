# 02 — Architecture and System Design

**Version:** 0.2  
**Status:** Proposed architecture for MVP and extensible product direction

## 1. Architecture objective

Build a small coordination control plane that governs work performed in Source Spaces without becoming the runtime for every agent. The control plane owns responsibility, permissions, dependencies, publication, acceptance and durable coordination history. Execution adapters invoke and observe external or internal workers.

The central architectural rule is:

**The execution system may perform work; only the coordination service may authorize, publish, verify, accept and integrate that work.**

## 2. Two-plane model

### Coordination control plane

Owns:

- Goal Spaces and Source Spaces;
- principals, memberships and mandates;
- tasks, dependencies and coordination requests;
- context grants and artifact publication;
- evidence, verification and acceptance decisions;
- durable domain events;
- Space View projections and live updates.

### Execution plane

Contains:

- Fireworks-backed model tasks;
- deterministic workers and validators;
- human actions through the application UI;
- future external agent runtimes through adapters;
- tools exposed to agents under a mandate.

The execution plane reports results. It does not get direct write access to the control-plane database.

## 3. Logical architecture

```text
Web application
  ├─ Goal Space and Source Space views
  ├─ Coordination inbox and contribution review
  └─ Space View (topology, trace, health)
          │
          ▼
Coordination API / application service
  ├─ Goal and Space domain
  ├─ Membership and Mandate authorization
  ├─ Tasks and Dependencies
  ├─ Coordination Requests
  ├─ Artifact and Evidence registry
  ├─ Verification and Acceptance
  └─ Event query / live stream
          │
          ├──────────────► Relational database
          │                 ├─ current domain state
          │                 ├─ append-only coordination events
          │                 ├─ idempotency records
          │                 └─ transactional outbox
          │
          ├──────────────► Artifact object storage
          │
          ▼
Background worker / dispatcher
  ├─ Fireworks model executor
  ├─ Deterministic verification executor
  └─ Future runtime adapters (A2A, Factory, custom runtimes)
          │
          ▼
External model/runtime/tool APIs
```

## 4. MVP deployment shape

Recommended shape:

- one modular backend application;
- one relational database;
- one object store for uploaded and generated artifacts;
- one background worker/queue for model calls and deterministic checks;
- server-sent events (SSE) for Space View updates;
- one web application.

Do not introduce microservices, a separate event broker, a vector database, Kubernetes or a custom workflow engine solely to mirror the conceptual architecture. Use a durable jobs/queue mechanism available in the chosen hosting/database stack.

The exact framework, database provider, hosting and authentication provider remain implementation choices to validate against the actual repository and available credentials. The domain boundaries must not depend on a specific vendor.

## 5. Authoritative state and event history

Use relational tables as the authoritative current state. In the same transaction as a meaningful state mutation, append a domain event and/or write an outbox record. A background dispatcher publishes committed events to live clients and derived projections.

This is not full event sourcing:

- current Goal/Space/Task/Request/Artifact state is stored directly;
- the event record provides durable history, causal trace reconstruction and projection inputs;
- projections can be rebuilt from durable records;
- application commands validate state and authority before committing.

Do not rely on an in-memory event bus or transient websocket message as the only record of a coordination transition.

## 6. Domain modules

| Module | Owns |
|---|---|
| Goal | Goal Space definition, criteria, status and closure |
| Space | Source Space, parent relation, local context policy and lifecycle |
| Identity and Mandate | Principal, membership, roles, scoped permissions, limits and revocation |
| Work | Tasks, assignments, Work Sessions and dependencies |
| Coordination | Requests, acknowledgements, responses, handoffs and escalations |
| Contribution | Artifacts, immutable versions, evidence and source references |
| Assurance | Deterministic checks, review findings and acceptance decisions |
| Runtime | Adapter registry, executions, callback validation and usage metadata |
| Telemetry | Domain event storage, OpenTelemetry correlation, projections and SSE |

## 7. Source Space isolation and context policy

A Source Space is a logical responsibility and information boundary. It does not require one dedicated server or VM per space in the MVP.

### Default read policy

- Source Space members can read their local tasks, drafts and permitted context.
- Goal-level objective, criteria and published decisions can be read by spaces where access is granted.
- Other spaces' unpublished drafts and transcripts are not visible by default.
- An artifact version becomes visible to a receiving space when explicitly published or shared under a grant.
- Public status/metadata can be exposed without exposing private content.

### Enforcement

The API performs authorization for every read/write. Model prompts are assembled only from authorized references. Do not rely on prompt instructions such as “do not reveal this document” as an access control mechanism.

The same principal may be a member of more than one space, but it receives separately evaluated permissions in each space.

## 8. Mandate enforcement

Before an agent execution starts, the control plane validates:

1. principal membership and active status;
2. active mandate and scope match;
3. task assignment and allowed operation;
4. context references are within scope;
5. requested model, runtime and tools are allowlisted;
6. budget and expiry constraints;
7. required approval gates have been satisfied.

Tool calls that have side effects must be mediated by backend tool wrappers that repeat authorization checks. The agent cannot bypass a mandate by asking the model to perform an action outside the available tool set.

Revocation prevents new operations. For running tasks, the runtime adapter receives a cancellation request where supported; the resulting cancellation/uncertain state is recorded.

## 9. Runtime adapter model

An adapter connects the control plane to an execution system. The adapter must not own Goal Space or acceptance state.

### Adapter responsibilities

- validate that it can execute the requested task type;
- receive a task envelope with scoped context references and output requirements;
- start or resume execution;
- return an external execution id;
- report progress, blockages, completion or failure;
- return artifact references and usage metadata;
- support cancellation where the provider/runtime supports it;
- authenticate callbacks and deduplicate repeated deliveries.

### MVP adapters

1. **Fireworks executor:** a thin worker that assembles authorized context, calls a named Fireworks-hosted model, validates the result and creates a draft artifact.
2. **Deterministic executor:** checks schema, evidence references and required criteria without using a model.
3. **Human contributor path:** a person responds to a coordination request, uploads a source document or submits an artifact through the UI.

A generic external runtime adapter is an architectural seam, not a shipped feature. A2A or Factory integration must not be claimed until a real adapter can launch work, receive results and preserve the internal contract.

## 10. Fireworks: two distinct integration paths

### 10.1 Build-time Nexus use (required by the buildathon)

Use Fireworks Nexus to connect the coding agent used to build the submitted project. Nexus Auto selects among configured model providers inside supported coding/co-work tools. Record the actual coding-agent/Nexus usage and keep required proof from each registered builder account.

Build-time Nexus usage is not the same as an in-product agent runtime. The rules require meaningful Nexus use on the submitted project, a public repository, a working demo with a human speaker, and redacted usage proof. See the official [buildathon rules](https://ultra-fast-buildathon.fireworks.ai/rules).

### 10.2 In-product Fireworks inference

For the application runtime, use Fireworks' documented inference API with a specific Fireworks model identifier selected for the task. The documented chat-completions endpoint is:

`https://api.fireworks.ai/inference/v1/chat/completions`

Required configuration:

- `FIREWORKS_API_KEY` stored server-side;
- `FIREWORKS_MODEL` set to an available model resource name, e.g. `accounts/fireworks/models/<selected-model>`;
- request messages assembled from authorized context only;
- input and output limits;
- response validation before creating an artifact;
- timeout, retry and cancellation policy.

The public chat-completions API documentation requires a model name in the `model` field. Do not assume that `model: "auto"` is a supported general application endpoint merely because Nexus Auto exists in the CLI. Unless Fireworks documents and exposes a separate runtime routing API for the application, use a named model ID for in-product inference.

Suggested model responsibilities:

- extract requirements and claims from supplied documents;
- draft evidence-linked findings;
- identify missing evidence and contradictions;
- produce a structured review for human inspection;
- synthesize accepted contributions into a final dossier.

The model may propose findings and next actions. Backend policy decides whether a task can start, whether a dependency changes state, whether an artifact is submitted and whether something is accepted.

### 10.3 What to record

For each model execution, record where available:

- provider and model identifier;
- execution id and task id;
- Source Space and Goal Space;
- start/end timestamps and duration;
- token usage from the provider response;
- result status and parser/validation status;
- artifact ids generated;
- request id and trace id.

Do not store private chain-of-thought. Do not log full prompts or document contents by default. If prompt/output capture is later enabled for debugging, it must be opt-in, access-controlled and retention-limited.

## 11. Relationship to existing protocols and infrastructure

| Standard/system | Use it for | Do not use it for |
|---|---|---|
| A2A | Future agent-to-agent task/message/artifact interoperability | Goal/Source Space authority, contribution acceptance or internal durable audit ledger |
| MCP | Tool and resource access for agent runtimes | Goal-level coordination state or human approval authority |
| OpenTelemetry | Runtime spans, metrics and traces; correlate provider/model/tool calls | Authoritative business state transitions or immutable contribution acceptance |
| Durable job/workflow engine | Retryable background execution and long-running jobs when needed | Product ontology or user-facing assurance model |
| Internal coordination API | Goal, spaces, mandates, dependencies, requests, artifacts, evidence and acceptance | Replacing every external agent protocol |

A2A 1.0 supports communication and task/artifact exchange between independent agents. OpenTelemetry provides common semantic conventions for traces, metrics and logs. These standards should be adopted where they fit rather than reinvented.

A2A streaming updates should not be treated as the internal durable record. Persist the internal coordination events and use protocol messages as transport/interaction data.

## 12. Event and telemetry architecture

There are two related but distinct records:

### Domain coordination events

These record business-level facts such as a request being created, acknowledged, resolved, a contribution being submitted, a verification failing or an artifact being accepted.

They are persisted durably and are the source for reconstructing coordination history and Space View state.

### Runtime telemetry

OpenTelemetry spans and metrics record lower-level execution facts such as model invocation, tool call, database request and worker duration. They carry trace/correlation identifiers that link them to the domain event/task/execution.

Do not treat a low-level span as proof that a deliverable was accepted. Do not treat a domain event as a replacement for detailed runtime traces.

## 13. Space View projections

### Topology projection

Derived from Goal/Source Space relationships, tasks, coordination requests and declared dependencies. Edges must have a type and source record.

### Trace projection

Built from events sharing `trace_id`, `correlation_id`, `causation_id` or explicit linked object ids. It presents a human-readable sequence from request to response to artifact to verification/acceptance and downstream effect.

### Health projection

Calculates explicit metrics from persisted timestamps and status transitions. Each metric has a documented denominator, freshness and minimum sample size. The MVP must show raw counts and age for low-volume cases rather than implying statistical certainty.

### Required MVP metrics

- open coordination requests and age;
- acknowledgement and resolution latency;
- blocked task count and blocked duration;
- unresolved required dependencies;
- submitted / accepted / revision-requested artifact counts;
- deterministic check pass/fail/inconclusive counts;
- model invocation count and attributable tokens where available.

Avoid a composite health score until a validated model exists.

## 14. Live updates

Use SSE for the first version of Space View unless the chosen hosting stack makes another durable subscription mechanism simpler.

Requirements:

- events are persisted before being broadcast;
- each event has a stable cursor/id;
- clients reconnect using the last received event id;
- the API can replay events after a cursor;
- duplicate delivery is safe;
- clients refresh derived state after gaps or version mismatch.

## 15. Security and reliability

MVP minimum:

- server-side model credentials only;
- role/mandate checks on all protected operations;
- scoped context retrieval;
- immutable submitted artifact versions;
- event and callback deduplication;
- signed or authenticated runtime callbacks;
- upload type/size validation;
- no arbitrary URL fetching by agents in the demo unless explicitly allowlisted;
- human approval for final vendor decision;
- no direct model permission to set accepted status;
- visible distinction between actual, seeded and simulated records.

Production requirements later:

- robust tenant isolation and authorization tests;
- secret manager and credential rotation;
- per-tenant budgets and quotas;
- policy evaluation and audit exports;
- runtime sandboxing;
- retention/deletion policies;
- abuse monitoring and incident recovery;
- adapter conformance tests;
- security review and penetration testing.

## 16. MVP implementation order

1. Goal, Source Space and mandate schema.
2. Members, tasks and dependency model.
3. Coordination Request create/acknowledge/resolve APIs.
4. Artifact upload/version/submit and evidence references.
5. Fireworks server-side model executor.
6. Deterministic evidence-completeness checker.
7. Acceptance decision and integration record.
8. Event persistence, trace query and SSE.
9. Space View UI and demo polish.

This order preserves the authoritative data model before building visualization. Do not start with the topology animation.
