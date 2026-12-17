# 01 — Functional Specification

**Version:** 0.2  
**Status:** Buildable functional baseline

## 1. Actors

| Actor | Description | Typical authority |
|---|---|---|
| Goal Owner | Accountable owner of the shared objective | Define goal, create spaces, delegate, set criteria, accept final outcome |
| Space Lead | Human responsible for one Source Space | Manage tasks, coordinate, submit work, request contributors |
| Human Contributor | Person working within a space | Execute assigned tasks, create artifacts, respond to requests within mandate |
| Agent Principal | Registered agent identity | Execute allowed tasks and call permitted tools under a mandate |
| Reviewer | Person or policy authorized to evaluate submissions | Run/review checks, request revisions, accept or reject within assigned scope |
| System Worker | Backend process | Execute deterministic checks, dispatch jobs, update derived state |
| Runtime Adapter | Connector to an external execution system | Start/observe/cancel execution within granted capability |

The same human may hold multiple roles in different spaces. An agent identity is not granted authority merely because it is a member of a Goal Space.

## 2. Domain objects

### 2.1 Goal Space

Required fields:

- `id`
- `tenant_id` or owner namespace
- `title`
- `objective`
- `constraints[]`
- `definition_of_done[]`
- `status`
- `owner_principal_id`
- `created_at`, `updated_at`

A Goal Space owns Source Spaces, shared decisions, goal-level dependencies, final accepted contributions and closure state.

### 2.2 Source Space

Required fields:

- `id`, `goal_id`, optional `parent_space_id`
- `name`, `purpose`, `responsibility_statement`
- `mandate_id`
- `status`
- `context_policy`
- `created_by`, `created_at`, `updated_at`

The Source Space is the logical boundary for responsibility and contribution. It may contain multiple human and agent members and many Work Sessions.

### 2.3 Principal

A principal is either `human` or `agent`. It has a stable internal identity and optional external identity mapping. Authentication credentials are stored in a separate secure mechanism and never copied into mandates, events or artifact metadata.

### 2.4 Membership

A membership connects a principal to a Goal Space or Source Space with a role and effective permissions. The backend evaluates permissions for every protected operation. UI visibility is not an authorization control.

### 2.5 Mandate

A mandate specifies:

- subject principal or delegated child Source Space;
- issuing principal;
- scope of responsibility;
- allowed actions;
- prohibited actions;
- context/resource access references;
- model/tool/runtime allowlist;
- execution or token/cost budget where supported;
- expiry and revocation state;
- approval gates;
- associated Goal Space and Source Space.

A mandate is explicit authorization. A natural-language brief may explain the task but does not replace machine-enforced permissions.

### 2.6 Task

A task is a unit of work within a Source Space. It has a title, objective, assignee(s), mandate reference, acceptance criteria, dependencies, status, due date where relevant, and linked artifacts.

A task being `completed` means its execution work has stopped. It does not automatically mean its artifact is verified or accepted.

### 2.7 Work Session

A Work Session is an execution context linked to a principal, Source Space and task. Session transcripts and scratch context are not automatically visible to other spaces. Shared state is published through defined artifacts and events.

### 2.8 Coordination Request

A typed request between a requester and a recipient. Required fields:

- request id;
- goal id;
- requester space and principal;
- target space and target principal (optional until assigned);
- request type;
- subject and description;
- required input/output;
- linked task and artifact version(s);
- due date or priority;
- state;
- trace/correlation identifiers;
- created, acknowledged and resolved timestamps.

Supported initial types: `clarification`, `input_required`, `artifact_request`, `review_request`, `handoff`, `dependency_resolution`, `escalation`.

### 2.9 Dependency

A directed relation stating that one task, artifact or acceptance criterion depends on another object. Dependencies must be explicit and typed. A dependency can be `required` or `informational`. Required dependencies can block downstream work; informational dependencies do not automatically block it.

### 2.10 Artifact and Artifact Version

An artifact is a logical contribution. Each submitted version is immutable and has:

- artifact id and version id;
- source space and task;
- media/content type;
- storage reference and content hash;
- creator principal;
- execution id where applicable;
- source references;
- creation and submission timestamps;
- version relationship (`supersedes`, `superseded_by`).

Edits after submission create a new version. A review decision always refers to a specific version.

### 2.11 Evidence

An evidence record links a claim or acceptance criterion to a concrete source: a document id plus page/section, a test report, an API response, a file hash, a human statement, or another verifiable reference. Evidence must identify its type and origin. A model-generated assertion without a source or reproducible check is not sufficient evidence for a factual claim.

### 2.12 Verification Run

A verification run evaluates one artifact version or Goal Space against a defined check set. It records check identity/version, input artifact versions, start/end time, result and machine-readable findings.

Results: `passed`, `failed`, `inconclusive`, `error`. A failed or inconclusive result must not be silently converted into passed.

### 2.13 Acceptance Decision

An acceptance decision is made by an authorized reviewer or an explicit deterministic policy. It refers to a specific artifact version or goal revision and records accepted/rejected/revision-requested, reviewer identity, criteria evaluated, reason and timestamp.

### 2.14 Coordination Event

A durable record of a meaningful domain operation. Events are append-only for audit and trace reconstruction. Current domain state is stored separately and updated transactionally; the MVP is not full event sourcing.

## 3. Provisioning a Source Space

Creating a Source Space must result in:

1. a stable Source Space identity and Goal Space relationship;
2. a responsibility statement and mandate;
3. a context policy defining what it can read and publish;
4. one or more authorized memberships;
5. allowed model, tool and runtime capability references;
6. resource/approval limits where applicable;
7. initial tasks and explicit dependencies;
8. an event record describing provisioning;
9. an empty local working area for drafts and sessions.

Provisioning must fail closed if the mandate or permission configuration is invalid. A Source Space must not inherit all parent content or tools by default.

## 4. Isolation and shared awareness

### Isolation

- Drafts and session working state are local to their Source Space/session by default.
- Another Source Space cannot mutate local state directly.
- Cross-space access requires an explicit publication, a granted read scope or a specific coordination response.
- Submitted artifact versions are immutable.
- The backend checks authorization on every read/write of protected objects.
- Credentials are resolved by the runtime adapter from a secret store; they are not included in model context by default.

### Shared awareness

Authorized participants can see goal-level summaries including:

- Source Space purpose and status;
- accountable lead and authorized contributors;
- tasks and dependencies;
- public/published artifacts and their review state;
- coordination requests and their status;
- relevant decisions and blockers;
- evidence and acceptance status.

Shared awareness does not mean access to private prompts, hidden reasoning, full session transcripts or unpublished drafts.

## 5. Core workflows

### 5.1 Create Goal Space

1. Owner provides objective, constraints and definition of done.
2. System validates that each criterion is specific enough to review.
3. Goal Space is created in `draft`.
4. Owner activates it.
5. `goal.created` and `goal.activated` events are recorded.

### 5.2 Create Source Space

1. Owner or authorized delegate defines responsibility and deliverables.
2. System checks that the scope belongs to the Goal Space and does not conflict with mandate constraints.
3. Owner assigns lead and contributors.
4. Owner issues a mandate with permissions and context policy.
5. Tasks and dependencies are created.
6. Source Space becomes active.

### 5.3 Assign and execute work

1. Authorized contributor claims/receives task.
2. System validates membership, mandate, tool/runtime access and budget.
3. Runtime adapter starts execution if the assignee is an agent.
4. System records execution started and associates it with a trace.
5. Agent emits progress/blocker/completion events through the adapter.
6. Agent output is stored as a draft artifact or execution result, not auto-accepted.

### 5.4 Cross-space coordination

1. A requester creates a typed Coordination Request.
2. System validates access and target visibility.
3. Request is persisted and a notification is dispatched.
4. Recipient acknowledges, declines or asks for clarification.
5. If it is a required dependency, affected tasks enter a blocked state until resolution or authorized waiver.
6. Recipient responds with a message and/or artifact version.
7. Requester resolves or disputes the response.
8. All state changes produce durable coordination events.

### 5.5 Submit a contribution

1. Contributor selects a draft artifact version.
2. System validates required metadata, content hash, task linkage and source references.
3. The version is frozen as submitted.
4. A review/verification request is created according to policy.
5. System records `artifact.submitted`.

### 5.6 Verify and review

1. Deterministic checks run against the submitted version and stated criteria.
2. A model-assisted reviewer may identify issues, missing evidence or contradictions.
3. Model review output is labelled advisory and stored as a review artifact.
4. An authorized human or explicit policy issues the acceptance decision.
5. Revision requests point to specific failed criteria and artifact version.

### 5.7 Integrate accepted contributions

1. System verifies the acceptance decision refers to the submitted version.
2. Accepted contribution becomes eligible for the Goal Space's accepted set.
3. Integration creates a new Goal Space revision or accepted-contribution record.
4. The integration event references the artifact version and acceptance decision.
5. Integration does not overwrite the original artifact.

### 5.8 Delegate to a child Source Space

1. Parent Source Space requests delegation.
2. The delegating principal must hold the delegation capability.
3. Child Source Space receives a narrowed mandate, not an automatic copy of all parent authority.
4. Parent remains accountable for the delegated deliverable unless explicitly reassigned.
5. Child output is submitted to the parent through the same artifact and acceptance mechanism.

MVP: support one child level only, or keep the data model ready but disable nested delegation in the UI if time is constrained.

## 6. State machines

### Goal Space

`draft → active → in_review → accepted → closed`

Alternative terminal state: `canceled`.

A Goal Space may be `at_risk` or `blocked` as derived health labels, not necessarily persisted lifecycle states.

### Source Space

`provisioning → active → in_review → completed → archived`

`blocked` is a derived operational condition from unresolved required dependencies. A Source Space can be active and temporarily blocked.

### Task

`draft → ready → in_progress → submitted → accepted`

Alternative transitions: `in_progress → blocked`; `blocked → ready/in_progress`; `submitted → revision_requested → in_progress`; terminal `rejected` or `canceled`.

Task completion and artifact acceptance are separate.

### Coordination Request

`open → acknowledged → in_progress → resolved`

Alternative: `declined`, `canceled`, `expired`, or `disputed`. `acknowledged` is an explicit recipient action, not a read receipt.

### Artifact Version

`draft → submitted → superseded`

Submission freezes the version. Revisions create a new version. Acceptance is a separate decision object.

### Verification Run

`queued → running → passed | failed | inconclusive | error`

### Mandate

`draft → active → revoked | expired`

Revocation prevents new actions. Already-running executions must be canceled or safely completed according to policy and recorded.

## 7. Permissions and authority

MVP capabilities should include:

- `goal:read`, `goal:manage`, `goal:accept`
- `space:read`, `space:manage`, `space:publish`
- `task:read`, `task:assign`, `task:execute`, `task:update`
- `coordination:create`, `coordination:respond`, `coordination:resolve`
- `artifact:create`, `artifact:submit`, `artifact:read`
- `verification:run`, `acceptance:decide`
- `mandate:issue`, `mandate:revoke`, `space:delegate`

Agents must not receive `acceptance:decide` or `mandate:issue` by default. Model output cannot mutate protected state without a backend-validated command and authorization check.

## 8. Space View requirements

### Topology

Show Goal Space, Source Spaces, key dependencies and contributor groupings. Distinguish required dependencies from informational relationships. A graph edge must represent a real stored relationship, not a UI guess.

### Trace

Given a coordination request or task, reconstruct:

- initiating action;
- actor and source/target spaces;
- acknowledgement and response;
- linked tasks and artifact versions;
- verification/review events;
- downstream dependency effects;
- current state and elapsed time.

### Health

Expose underlying measures with definitions and sample sizes:

- unresolved requests and their age;
- blocked tasks and duration;
- overdue dependencies;
- revisions and first-pass acceptance;
- failed/inconclusive checks;
- missing evidence against mandatory criteria;
- runtime failures and attributable model usage/cost when available.

No opaque overall health score in the MVP. If a visual summary is used, it must be decomposable into the facts that produced it.

## 9. Acceptance criteria for the buildathon MVP

- Goal Space creation and activation work.
- At least three Source Spaces can be created with different mandates.
- Human and agent identities are visible and have distinct permissions.
- One real Fireworks-backed task can execute.
- The agent cannot accept its own contribution or grant itself new authority.
- A cross-space request can be created, acknowledged and resolved.
- A required dependency blocks downstream work and unblocks on resolution.
- A submitted artifact version is immutable and linked to its source execution.
- A deterministic evidence-completeness check produces a reproducible result.
- A human can request revision or accept the exact artifact version.
- Space View reflects the actual persisted events and current state.
- No seeded event is presented as live execution.

## 10. Failure and recovery

- Every mutating API operation accepts an idempotency key.
- Duplicate runtime callbacks do not duplicate state transitions.
- Expired or revoked mandates prevent new execution and publication.
- Runtime timeout creates a visible failed/unknown state; the system must not assume success.
- A disconnected SSE client can reconnect from a durable event cursor.
- Events and state updates are committed transactionally or through a transactional outbox.
- Model-generated claims are untrusted input and must be validated before storage or state transition.
- If a model returns malformed structured output, preserve the raw execution status and mark parsing as failed; do not fabricate fields.
