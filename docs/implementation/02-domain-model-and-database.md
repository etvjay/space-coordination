# 02 — Domain Model and Database Implementation

## 1. Persistence rule

Use relational current state plus append-only domain events. Do not implement full event sourcing for the MVP. A command must update the current row(s), append the event and create any outbox record inside one transaction.

All identifiers are UUIDs. All timestamps are `timestamptz` in UTC. Large document bodies and artifact binaries live in private object storage, not in event payloads.

## 2. Entity map

```text
Tenant / Organization
  └── Goal Space
       ├── Goal memberships
       ├── Acceptance criteria (versioned)
       ├── Source Spaces
       │    ├── Memberships
       │    ├── Mandates
       │    ├── Tasks
       │    │    ├── Dependencies
       │    │    ├── Executions
       │    │    └── Artifacts
       │    │         └── Artifact Versions
       │    │              ├── Evidence
       │    │              ├── Verification Runs
       │    │              └── Acceptance Decisions
       │    └── Coordination Requests
       │         └── Coordination Responses
       ├── Documents / Document Pages
       ├── Domain Events
       └── Event Outbox
```

## 3. Core tables

| Table | Purpose | Important constraints |
|---|---|---|
| `organizations` | Tenant namespace | Owner and slug/name metadata. |
| `principals` | Human or agent identity | Human maps to auth user; agent has no login session by default. |
| `goal_spaces` | Shared objective | Status and criteria revision are explicit. |
| `source_spaces` | Independent workstream | Belongs to one goal; optional parent must belong to same goal. |
| `memberships` | Principal/role in goal or source space | Unique active membership per scope/principal. |
| `mandates` | Bounded authority | Explicit allowed operations, resource limits, expiry and revocation. |
| `tasks` | Assigned work unit | Has source space, assignee, mandate and criteria. |
| `dependencies` | Prerequisite relation | Required dependency may block task; no cycles. |
| `coordination_requests` | Cross-space request | Explicit requester, recipient, type and lifecycle. |
| `coordination_responses` | Request response history | Immutable response records; request state changes separately. |
| `documents` | Uploaded source document | Private object key, hash, extraction status. |
| `document_pages` | Normalized extracted PDF page text | Page number is one-based and unique per document. |
| `executions` | Model/worker attempt | Provider, model, status, trace, usage and error classification. |
| `artifacts` | Logical contribution | Owned by source space and task. |
| `artifact_versions` | Immutable contribution version | Hash, storage reference, content type, provenance. |
| `evidence` | Citation or check supporting a criterion | Links artifact version to document/page/quote or a reproducible check. |
| `verification_runs` | Deterministic evaluation | References exact artifact version and check-set revision. |
| `acceptance_decisions` | Human/policy decision | References exact artifact version and reviewer. |
| `domain_events` | Append-only domain history | Ordered cursor, trace/correlation/causation ids. |
| `event_outbox` | Reliable event publication | Retryable delivery status separate from immutable event. |
| `idempotency_keys` | Duplicate command protection | Key scoped to principal, method and route/operation. |

## 4. Key state machines

### Goal Space

`draft → active → completed`  
`active → paused` and `active/paused → archived` only by authorized owner policy.

Do not mark completed just because every current task is complete. Re-evaluate the current goal criteria and accepted contributions.

### Source Space

`draft → active → paused → active → archived`

A space may be `blocked` as a derived operational condition. Avoid mixing lifecycle state (`active`) with health (`blocked`).

### Task

`draft → ready → in_progress → submitted → completed`

Additional transitions: `ready/in_progress → blocked`, `blocked → ready`, `in_progress → canceled`. A task can be completed only after its execution work ends and any required task-level condition is met. Artifact acceptance is separate.

### Coordination Request

`open → acknowledged → in_progress → resolved`

Alternates: `open/acknowledged/in_progress → declined | canceled | expired`; `in_progress → disputed`; `disputed → in_progress | resolved`.

A notification delivered or message read is not acknowledgement. The requester or an authorized resolver confirms resolution.

### Artifact Version

`draft → submitted → under_review → accepted`

Alternate review outcomes: `revision_requested` or `rejected`. A new edit creates a new version; do not mutate submitted content. An old accepted version remains historically accepted, but a new version may become the current contribution after its own review.

### Verification Run

Terminal results: `passed`, `failed`, `inconclusive`, `error`. Never coerce an inconclusive or error result to passed.

## 5. Mandate model

A mandate should contain machine-readable capability fields, not only a natural-language prompt:

```json
{
  "id": "uuid",
  "goal_id": "uuid",
  "source_space_id": "uuid",
  "subject_principal_id": "uuid",
  "issued_by_principal_id": "uuid",
  "scope": { "task_ids": ["uuid"], "artifact_types": ["vendor_findings"] },
  "allowed_operations": ["task.execute", "artifact.create", "artifact.submit"],
  "denied_operations": ["acceptance.decide", "mandate.issue", "goal.close"],
  "allowed_models": ["configured Fireworks model"],
  "allowed_tools": [],
  "resource_limits": { "max_executions": 3, "max_output_tokens": 4000 },
  "approval_gates": ["external_side_effects"],
  "expires_at": "ISO-8601",
  "status": "active"
}
```

Evaluate scope and allowed operations on every command. The prompt may describe the mandate but cannot enforce it.

## 6. Required integrity rules

- Every Source Space belongs to exactly one Goal Space.
- Parent Source Spaces, if supported, must belong to the same Goal Space. The MVP should limit this to one child level unless recursive delegation is already implemented safely.
- Every task belongs to its Source Space and Goal Space.
- A task assignee must have active membership in the relevant Source Space or an explicit assignment capability.
- Agent execution requires an active matching mandate.
- Required dependency graph must be acyclic.
- A dependency waiver requires an authorized human/policy actor and a reason.
- Submitted artifact versions are immutable and content-hashed.
- Verification and acceptance refer to exact artifact-version ids and criteria revisions.
- Evidence document/page references must resolve to real stored document pages.
- Events are append-only. Updates/deletes are denied at the database layer or through a dedicated database role. Goals/spaces with immutable event history are archived, not hard-deleted.
- Event payloads contain ids and compact state changes, never full private document contents, access tokens or hidden reasoning.
- Idempotency keys prevent duplicate command effects and duplicate acceptance/submission.

## 7. Recommended evidence representation

A finding should include one or more evidence references:

```json
{
  "criterion_id": "data_retention",
  "status": "supported | missing | conflicting | not_assessed",
  "finding": "The addendum states the retention period is 30 days after contract termination.",
  "evidence": [
    {
      "document_id": "uuid",
      "page_number": 4,
      "quote": "Customer Data will be deleted within 30 days...",
      "locator": "Section 8.2"
    }
  ],
  "limitations": []
}
```

The deterministic checker verifies:

1. document id belongs to the Goal Space and is readable by the task;
2. page number exists;
3. quoted text can be found in extracted page text after conservative normalization;
4. every mandatory criterion has a non-empty explicit status;
5. `supported` findings contain at least one valid evidence reference;
6. missing/conflicting criteria remain visibly unresolved rather than being auto-passed.

It does not prove that the quoted text is true, current, legally enforceable or correctly interpreted. A human must review the source and decide.

## 8. Query and indexing requirements

Create indexes for:

- all foreign-key columns used by list/detail queries;
- `goal_spaces(tenant_id, created_at)`;
- `source_spaces(goal_id, status)`;
- `tasks(source_space_id, status)`;
- `coordination_requests(target_space_id, state, created_at)`;
- `artifact_versions(artifact_id, version_number)`;
- `domain_events(goal_id, event_seq)`;
- `domain_events(trace_id, event_seq)`;
- `executions(task_id, created_at)`;
- `dependencies(dependent_task_id, state)`.

For small demo data, avoid premature materialized views. Space View can aggregate a bounded number of events and domain records with indexed queries.

## 9. Migration and seed policy

- Put schema changes in versioned SQL migrations.
- Do not manually edit production tables without a migration.
- Seed only clearly labelled fictional demo data.
- Make seed operations repeatable and idempotent.
- Do not seed fake final results that imply model work occurred. Initial state may contain documents, goals, spaces, users and tasks. The live demo must generate execution, coordination, evidence and acceptance events.
- Provide a reset script that archives the previous demo Goal Space and creates a fresh run-specific one; preserve append-only events and submitted artifact history. Alternatively, use a disposable isolated demo database that can be replaced as a whole.

## 10. Reference SQL

`reference-implementation/db/001_initial_schema.sql` is a PostgreSQL starting point. It deliberately enables RLS with no client policies, assuming all protected reads/writes go through authenticated server routes and server-side authorization. If the actual app uses direct browser database access, redesign and test RLS policies rather than disabling RLS or exposing the service-role key.
