# Decisions and Open Questions

**Version:** 0.2  
**Date:** 17 December 2026  
**Status:** Living decision register

## 1. Accepted decisions carried forward

| ID | Decision | Consequence |
|---|---|---|
| D-001 | Goal Space is the shared objective boundary. | Goal definition, criteria and accepted outcome live at this level. |
| D-002 | Source Space is a bounded workstream, not a person or agent. | Multiple authorized contributors can participate in one space. |
| D-003 | Source Spaces have isolated working boundaries and controlled publication interfaces. | Drafts do not silently alter other spaces or the parent outcome. |
| D-004 | Contributors have Work Sessions within Source Spaces. | A session is not the shared source of truth. |
| D-005 | Humans and agents are represented as principals. | Membership and permissions are assigned by identity and scope. |
| D-006 | Mandates bound responsibility and authority. | Agents do not inherit unrestricted access from the Goal Space. |
| D-007 | Delegation is explicit and bounded. | Child spaces receive narrowed authority; MVP depth is limited. |
| D-008 | Coordination is an explicit typed operation. | Requests, acknowledgements, responses and resolution are durable objects. |
| D-009 | Draft, submission, verification, acceptance and integration are separate. | Producing output is not the same as contributing accepted work. |
| D-010 | Submitted artifact versions are immutable. | Reviews and evidence refer to exact versions. |
| D-011 | Space View is first-class and event-backed. | Instrument meaningful operations from the beginning. |
| D-012 | Verification combines deterministic checks, human judgment and advisory model review. | A model is not the sole judge of its own output. |
| D-013 | The architecture is modular, not microservice-first. | One application, database, object store and worker are sufficient for MVP. |

## 2. Revised decisions in v0.2

| ID | Decision | Consequence |
|---|---|---|
| R-001 | Position the product as a coordination and assurance layer for work across humans, agents and independent execution systems. | Avoid generic “multi-agent platform” positioning. |
| R-002 | The primary problem is the coordination and assurance gap between independent execution and a shared outcome. | Product must connect ownership, handoffs, dependencies, artifact versions, evidence and acceptance. |
| R-003 | Source Space is a responsibility, context and contribution boundary. | It is not a container per contributor or an agent session. |
| R-004 | The coordination control plane is separate from execution runtimes. | Runtimes perform tasks; the control plane authorizes, records, publishes, verifies and accepts. |
| R-005 | The product should be runtime-neutral by architecture, but MVP support must be stated honestly. | No claim of universal interoperability until adapters are implemented and tested. |
| R-006 | A2A is the preferred future agent-to-agent interoperability reference, not a replacement for the internal coordination model. | Map A2A tasks/messages/artifacts into internal objects; retain internal durable events and acceptance. |
| R-007 | MCP is for tool/resource access; OpenTelemetry is for low-level runtime telemetry. | Do not reinvent either standard. |
| R-008 | Space View is a coordination diagnostic surface, not generic agent telemetry. | Show causal traces and downstream dependency effects, not only token counts and activity. |
| R-009 | The buildathon demonstration changes from payment API coding to fictional vendor evaluation. | Demonstrate non-code contributions, evidence gaps, cross-space requests and human acceptance. |
| R-010 | Fireworks build-time Nexus use and in-product Fireworks inference are distinct. | Nexus CLI proves meaningful build-time use; the app uses a documented Fireworks inference API with a named model unless a separate routing API is verified. |
| R-011 | The buildathon MVP demonstrates one Fireworks-backed executor, human contributions and deterministic checks. | Cross-runtime federation remains a roadmap capability, not a demo claim. |
| R-012 | The final vendor decision remains human-owned. | AI extracts and reviews evidence; it does not certify or autonomously approve the vendor. |

## 3. Proposed implementation defaults

| ID | Default | Rationale |
|---|---|---|
| P-001 | Relational current state + append-only domain events + transactional outbox. | Durable history without full event sourcing. |
| P-002 | SSE with durable event cursor for Space View. | Simple one-way live updates with replay on reconnect. |
| P-003 | Object storage for input documents and immutable artifact versions. | Keep large binaries outside relational rows. |
| P-004 | One background worker for model calls and deterministic verification. | Avoid microservices and unnecessary orchestration infrastructure. |
| P-005 | Fireworks inference adapter uses a named model id via server-side API key. | The documented chat-completions API accepts a model name; do not assume a generic `model:auto` app endpoint. |
| P-006 | No direct model mutation of acceptance/mandate state. | Preserve authority boundaries. |
| P-007 | Metric definitions are explicit; no aggregate health score in MVP. | Avoid misleading metrics on a tiny event sample. |
| P-008 | Fictional vendor sample documents, including one withheld addendum supplied during the demo. | Creates a real evidence gap without using sensitive customer data. |

## 4. Superseded or changed assumptions from v0.1

- The payment API integration is no longer the preferred demonstration because it over-indexes on coding-agent workstreams and weakens the product's differentiation story.
- “Space View” is not differentiated merely by showing live agent activity. The focus is causal coordination diagnosis tied to dependencies, artifacts and acceptance.
- “Cross-runtime” is a target architectural property, not an MVP capability unless more than one runtime adapter is actually implemented.
- Fireworks Nexus Auto is used through the coding-agent/co-work environment for build-time development. Do not assume the public Fireworks inference API accepts `model: "auto"` for application traffic. Use a named model id in the documented inference API unless Fireworks provides a verified separate app-runtime routing contract.
- The product is not yet a public coordination protocol. The internal API and event contract must be proven before standardization claims.

## 5. Unresolved implementation decisions

| ID | Question | Resolve before |
|---|---|---|
| O-001 | Which repository and frontend/backend stack will host the project? | Bootstrap |
| O-002 | Which database, object storage and job mechanism are already available? | Persistence implementation |
| O-003 | Which exact Fireworks model is available to the registered Nexus/API account and suitable for document extraction? | First live model call |
| O-004 | What document parsing library/service will extract text and page anchors from PDFs? | Vendor demo ingestion |
| O-005 | What authentication is sufficient for a public demo while keeping model credentials server-side? | Deployment |
| O-006 | Can the demo host stream SSE reliably, or is a polling fallback needed? | Space View implementation |
| O-007 | Which sample document set and source references will be used? | Demo data preparation |
| O-008 | Is any external A2A runtime adapter feasible within the remaining build period? | Only if core loop is already complete |
| O-009 | What is the target user's current toolchain and measurable coordination cost? | Market validation |
| O-010 | Does the intended builder location/model option meet Fireworks event eligibility and access requirements? | Submission |

## 6. Explicit non-decisions

Do not silently assume:

- Factory or any competitor lacks a capability not contradicted by current documentation;
- A Source Space must have one dedicated virtual machine;
- the MVP supports arbitrary external agents;
- A2A messages are a durable internal event ledger;
- OpenTelemetry traces prove contribution acceptance;
- a source citation proves the cited claim is true;
- a model can certify a vendor or accept its own artifact;
- a `model: "auto"` parameter is supported by Fireworks' general inference endpoint;
- the demo's fictional vendor assessment is a real compliance opinion;
- a good demo proves market demand or a defensible moat.

## 7. Decision rule

1. Preserve the accepted domain boundaries and authorization invariants.
2. Use existing standards and products where they remove work without removing the product's core value.
3. Build the full lifecycle for one narrow problem before adding more agent types.
4. Prefer a real, inspectable end-to-end flow over a broad but simulated integration story.
5. Clearly label hypotheses, future capabilities, fixtures and mock behavior.
6. If target users can solve the problem adequately with existing products, narrow the use case or stop rather than manufacture differentiation.
