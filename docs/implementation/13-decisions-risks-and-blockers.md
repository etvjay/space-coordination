# 13 — Decisions, Risks and Blockers

## 1. Fixed product decisions

| ID | Decision | Implementation consequence |
|---|---|---|
| D-001 | Product is a coordination and assurance layer for human-agent work. | Do not build a generic agent chat or task board. |
| D-002 | Goal Space is the shared objective boundary. | Owns criteria, accepted contributions and closure. |
| D-003 | Source Space is a responsibility/context/contribution boundary. | Multiple principals can work in one Source Space. |
| D-004 | Contributor identity is separate from execution session. | A human/agent principal may join multiple spaces under separate permissions. |
| D-005 | Mandates represent bounded machine-enforced authority. | Permission checks happen server-side before work or mutations. |
| D-006 | Execution plane and coordination control plane are separated. | Model/runtime does not write authoritative state directly. |
| D-007 | Coordination requests have explicit lifecycle. | Message delivery/read does not equal acknowledgement or resolution. |
| D-008 | Artifact versions are immutable after submission. | Revisions create new version ids; reviews link to exact version. |
| D-009 | Verification and acceptance are distinct. | Human acceptance remains final for vendor recommendation. |
| D-010 | Space View is causal coordination diagnostics. | Build traces/dependency effects, not a decorative activity feed. |
| D-011 | Current state plus append-only event ledger. | No full event-sourcing framework required. |
| D-012 | Fireworks Nexus build-time use is distinct from app Fireworks inference. | Keep separate setup, credentials and evidence. |
| D-013 | MVP demonstrates one Fireworks runtime only. | Do not claim cross-runtime interoperability. |
| D-014 | Demo is a fictional vendor evidence workflow. | Withheld retention addendum must arrive through a real human action. |

## 2. Unresolved implementation facts

These are not reasons to delay repository inspection. Check the actual project and available accounts first.

| ID | Fact to verify | Resolution source |
|---|---|---|
| B-001 | Which repository, branch and project path is intended? | User-provided repository/environment and Git remote. |
| B-002 | Does the existing repo already have a chosen stack? | Package manifest, docs, code and deployment files. |
| B-003 | Which database/auth/storage are configured and usable? | Existing environment variable names and provider project. |
| B-004 | Which host is available and how long can its functions run? | Existing deployment project and current provider docs/account. |
| B-005 | Which durable job mechanism is already present? | Repository, host configuration and credentials. |
| B-006 | Is the participant approved for the buildathon from their build location? | Registration status and latest organizer eligibility instructions. |
| B-007 | Which Nexus model option did the participant register for? | Nexus account and HackerSquad registration. |
| B-008 | Is the desired application model available to the API key? | `nexus model list` for CLI and one server-side API smoke test for app inference. |
| B-009 | Is the exact named Fireworks API model permitted/available in the relevant region/account? | Fireworks dashboard/API response and current docs. |
| B-010 | Does the public deployment have a working worker and realtime channel? | Remote end-to-end test. |

## 3. Product/market risks

### R-001: Existing tools may already solve the target team's workflow

Mitigation: use the vendor-evaluation workflow to demonstrate non-code artifact coordination and evidence provenance, but interview actual operators. Do not claim superiority over Factory or project-management products without comparative evidence.

### R-002: Coordination layer becomes a thin wrapper around tasks and chat

Mitigation: make mandates, controlled publication, exact artifact-version references, dependency state and acceptance provenance mandatory parts of the domain model.

### R-003: Source Space is only a renamed project folder

Mitigation: enforce responsibility, context and contribution boundaries in the backend. If the only difference is UI grouping, the core thesis is unproven.

### R-004: Space View duplicates generic observability

Mitigation: show domain causal traces connecting request, dependency, artifact version, verification and acceptance. Use OpenTelemetry for lower-level execution telemetry rather than duplicating it.

### R-005: Evidence display creates false confidence

Mitigation: be explicit about structural quote checks versus factual truth, authenticity, legal interpretation and compliance assurance. Keep final decision human-owned.

### R-006: Cross-runtime positioning exceeds implementation

Mitigation: state clearly that only Fireworks-backed execution ships in MVP. External runtime adapter is an interface/future capability unless a second runtime is actually integrated.

### R-007: Buildathon scope overwhelms the deadline

Mitigation: prioritize the complete vertical slice. Defer A2A, external adapters, advanced metrics, PDF export and deep hierarchy.

### R-008: Provider/worker reliability blocks the live demo

Mitigation: test live Fireworks and worker in the target deployment early. Keep a development mock for automated tests, but never silently substitute mock data in the live demo.

## 4. Stop/redirect conditions

- If there is no actual multi-contributor coordination problem in target-user discovery, narrow to a workflow where evidence, cross-team dependencies and acceptance demonstrably hurt.
- If existing tools already deliver the same outcome with acceptable effort, do not invent a protocol layer solely for novelty.
- If a secure permission boundary cannot be enforced, do not enable cross-space document access.
- If the API/model cannot produce schema-valid evidence with source references, reduce the model's task to extraction/summarization and keep evidence binding deterministic/human-confirmed.
- If worker reliability cannot be established on the selected host, change the host/worker strategy rather than pretending an unawaited serverless process is durable.
- If the buildathon account/region/model eligibility is not confirmed, raise the blocker and contact organizers. Do not infer eligibility.

## 5. Criteria for changing a decision

A decision may be changed when:

1. repository ground truth proves the proposed approach conflicts with a working system;
2. primary provider documentation disproves an assumed capability;
3. a security/test result demonstrates an invariant cannot be enforced with the current design;
4. an end-to-end test demonstrates a simpler approach meets all requirements;
5. target-user evidence invalidates the problem or beachhead.

Record the old decision, new decision, evidence and migration impact. Do not silently drift the architecture.
