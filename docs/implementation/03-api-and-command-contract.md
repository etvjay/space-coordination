# 03 — API and Domain Command Contract

## 1. API design rules

- Prefix API routes with `/api/v1` unless the existing repository has a consistent versioning convention.
- JSON request/response bodies, UTC ISO-8601 timestamps and UUID identifiers.
- Every mutating command requires an `Idempotency-Key` header. The server scopes the key to authenticated principal + operation + route.
- Validate input at the edge and again at critical domain boundaries.
- Route handlers authenticate and delegate to domain services. They do not contain all business rules.
- Authorization is checked on the server for every operation and every referenced object.
- Return the current authoritative state after a successful mutation, including relevant event cursor when useful.
- Use stable error codes. Do not return SQL errors, stack traces, provider secrets or raw prompts.

## 2. Authentication and actor resolution

Every human request is authenticated through the chosen identity provider. Resolve the session to an internal `principal_id` and organization membership before calling a domain command.

Agent executions do not impersonate a human user. The backend dispatches work under an internal agent principal and its current mandate. Worker callbacks authenticate with a scoped, short-lived or signed execution credential; they do not receive the database service-role key.

## 3. MVP endpoint inventory

| Method and route | Purpose | Capability |
|---|---|---|
| `POST /api/v1/goals` | Create Goal Space | `goal.create` |
| `GET /api/v1/goals/:goalId` | Read Goal Space and criteria | `goal.read` |
| `POST /api/v1/goals/:goalId/activate` | Activate goal | `goal.activate` |
| `GET /api/v1/goals/:goalId/overview` | Goal, spaces, task summary and accepted contributions | `goal.read` |
| `POST /api/v1/goals/:goalId/source-spaces` | Create Source Space | `space.create` |
| `GET /api/v1/spaces/:spaceId` | Read authorized Source Space | `space.read` |
| `POST /api/v1/spaces/:spaceId/mandates` | Issue mandate | `mandate.issue` |
| `POST /api/v1/spaces/:spaceId/tasks` | Create task | `task.create` |
| `PATCH /api/v1/tasks/:taskId` | Change allowed task fields/state | operation-specific |
| `POST /api/v1/tasks/:taskId/executions` | Request agent execution | `task.execute` |
| `GET /api/v1/executions/:executionId` | Read execution state/usage | `execution.read` |
| `POST /api/v1/goals/:goalId/documents` | Upload/ingest document metadata or initiate upload | `document.create` |
| `POST /api/v1/documents/:documentId/extract` | Extract page text | `document.extract` |
| `POST /api/v1/coordination-requests` | Open cross-space request | `coordination.create` |
| `POST /api/v1/coordination-requests/:id/acknowledge` | Acknowledge request | `coordination.respond` |
| `POST /api/v1/coordination-requests/:id/responses` | Respond with note/artifact | `coordination.respond` |
| `POST /api/v1/coordination-requests/:id/resolve` | Confirm resolution | `coordination.resolve` |
| `POST /api/v1/spaces/:spaceId/artifacts` | Create draft artifact | `artifact.create` |
| `POST /api/v1/artifacts/:artifactId/versions` | Create immutable draft version | `artifact.version.create` |
| `POST /api/v1/artifact-versions/:versionId/submit` | Submit exact version | `artifact.submit` |
| `POST /api/v1/artifact-versions/:versionId/verification-runs` | Run deterministic checks | `verification.run` |
| `POST /api/v1/artifact-versions/:versionId/acceptance` | Accept/reject/request revision | `acceptance.decide` |
| `GET /api/v1/goals/:goalId/space-view` | Topology + health projection | `space_view.read` |
| `GET /api/v1/goals/:goalId/events?after=<event_seq>` | Durable event catch-up | `event.read` |
| `GET /api/v1/goals/:goalId/traces/:traceId` | Reconstruct a trace | `trace.read` |

**As-built mapping (2026-12-17, P0 completion).** The implemented routes keep the
goal-scoped nesting already used by the execution route (authorization is evaluated per
Goal Space + Source Space pair), and `respond` combines the doc's `/responses` + `/resolve`
into one command via `resolve: true`:

| Implemented route | Contract row above |
| --- | --- |
| `POST /api/v1/goals/:goalId/source-spaces/:sourceSpaceId/tasks` | Create task (`task.create`) |
| `POST /api/v1/goals/:goalId/source-spaces/:sourceSpaceId/mandates` | Issue mandate (`mandate.issue`) |
| `POST /api/v1/goals/:goalId/dependencies` | Create dependency (new row; blocks the dependent task when required and pending, doc 05 §8) |
| `POST /api/v1/coordination-requests/:id/acknowledge` | Acknowledge request |
| `POST /api/v1/coordination-requests/:id/respond` | Respond with note/artifact; `resolve: true` confirms resolution |
| `POST /api/v1/coordination-requests/:id/decline` | Decline with reason (new row; terminal state `declined`) |
| `POST /api/v1/artifact-versions/:versionId/submit` | Submit exact version |
| `POST /api/v1/tasks/:taskId/transition` | Task state machine (doc 02 §6; edges only, guards `TASK_STILL_BLOCKED` on blocked→ready with pending required dependency and `TASK_NOT_COMPLETABLE` on submitted→completed without an accepted version) |
| `POST /api/v1/goals/:goalId/dossier` | Assemble decision dossier (`dossier.assemble`; accepted versions only, doc 10 §3F) |
| `GET /api/v1/goals/:goalId/dossier` | Read assembled dossier (public read; `404 DOSSIER_NOT_FOUND` until one exists) |

**Sessions (2026-12-18).** Live mode verifies Supabase Auth access tokens (JWT Bearer →
`/auth/v1/user` → `principals.auth_user_id` → active human; capabilities from active membership
roles). The opt-in shared demo credential remains for the buildathon demo. Agent principals use
scoped execution credentials, not human sessions (§2).

Do not implement all routes before proving the vertical slice. Combine or defer routes where the existing framework uses another clean pattern, but preserve semantics.

## 4. Example commands

### Create a goal

```http
POST /api/v1/goals
Authorization: session cookie
Idempotency-Key: goal-create-2026-001
Content-Type: application/json
```

```json
{
  "title": "Evaluate Northstar Data Systems",
  "objective": "Prepare an evidence-backed vendor assessment for the stated business use.",
  "constraints": ["Use only the supplied fictional vendor packet."],
  "definition_of_done": [
    {"id": "criterion_retention", "title": "Data retention and deletion", "mandatory": true},
    {"id": "criterion_subprocessors", "title": "Subprocessor disclosure", "mandatory": true},
    {"id": "criterion_residency", "title": "Data residency", "mandatory": true},
    {"id": "criterion_incident_notice", "title": "Incident notification terms", "mandatory": true}
  ]
}
```

### Create a Source Space

```json
{
  "name": "Security and Privacy Review",
  "purpose": "Review the vendor packet for security, privacy and operational risks.",
  "responsibility_statement": "Identify supported, missing and conflicting evidence for the assigned security and privacy criteria.",
  "parent_space_id": null,
  "context_policy": {
    "read_goal_context": true,
    "read_published_artifacts": true,
    "read_other_private_drafts": false
  },
  "lead_principal_id": "uuid",
  "contributors": [{"principal_id": "uuid", "role": "contributor"}],
  "mandate": {
    "allowed_operations": ["task.read", "task.execute", "artifact.create", "artifact.submit", "coordination.create"],
    "denied_operations": ["acceptance.decide", "mandate.issue", "goal.close"],
    "allowed_models": ["configured-fireworks-model"],
    "allowed_tools": [],
    "resource_limits": {"max_executions": 2, "max_output_tokens": 4000}
  }
}
```

The server should not trust client-supplied `issued_by_principal_id`; derive it from the authenticated session. The example is illustrative and can be split into multiple commands if necessary.

### Create a cross-space request

```json
{
  "goal_id": "uuid",
  "requester_space_id": "uuid-security-review",
  "target_space_id": "uuid-due-diligence",
  "type": "input_required",
  "title": "Provide the vendor's retention and deletion terms",
  "description": "The current packet does not identify a retention period or post-termination deletion process.",
  "required_output": {
    "kind": "source_document_or_explicit_gap",
    "criterion_ids": ["criterion_retention"]
  },
  "linked_objects": {
    "task_ids": ["uuid-review-task"],
    "artifact_version_ids": ["uuid-current-evidence-version"]
  },
  "dependency": {
    "dependent_task_id": "uuid-review-task",
    "kind": "required"
  }
}
```

The server derives requester principal and trace identifiers. It validates that both spaces belong to the same Goal Space, the requester can create the request and the recipient is authorized to view the request summary.

### Submit an artifact version

```json
{
  "artifact_version_id": "uuid",
  "expected_sha256": "64-character-lowercase-sha256",
  "source_refs": [
    {"document_id": "uuid", "page_number": 4, "locator": "Section 8.2"}
  ]
}
```

The content is already stored and hashed. The API freezes that version and starts the applicable review workflow. It does not imply acceptance.

### Acceptance decision

```json
{
  "decision": "accepted",
  "criteria_revision": "v1",
  "verification_run_id": "uuid",
  "reason": "The required source references and excerpts were checked and reviewed against the stated criterion."
}
```

The reviewer identity comes from the authenticated principal, not from the body. The backend checks reviewer capability and that the verification run belongs to the exact artifact version.

## 5. Standard response shapes

Successful command:

```json
{
  "data": {"id": "uuid", "status": "active"},
  "event": {"event_id": "uuid", "event_seq": 182},
  "request_id": "req_uuid"
}
```

Error:

```json
{
  "error": {
    "code": "MANDATE_SCOPE_DENIED",
    "message": "This agent is not authorized to perform the requested operation.",
    "details": {"operation": "acceptance.decide"}
  },
  "request_id": "req_uuid"
}
```

Recommended HTTP mapping:

- `400`: malformed request;
- `401`: no valid session/worker credential;
- `403`: authenticated but unauthorized;
- `404`: object does not exist or is not visible to caller;
- `409`: state conflict, idempotency hash mismatch, stale version or dependency conflict;
- `413`: upload too large;
- `422`: valid JSON but domain/schema validation failed;
- `429`: rate or mandate budget exceeded;
- `502/503`: upstream provider unavailable;
- `504`: provider/worker timeout.

Do not reveal whether another tenant's private object exists. Prefer `404` for inaccessible resource identifiers where enumeration is a concern.

## 6. Authorization capabilities

Use capability names as the stable policy surface:

```text
goal.create
goal.read
goal.activate
goal.criteria.update
goal.close
space.create
space.read
space.update
space.archive
membership.grant
membership.revoke
mandate.issue
mandate.revoke
task.create
task.assign
task.execute
task.cancel
coordination.create
coordination.respond
coordination.resolve
artifact.create
artifact.version.create
artifact.submit
verification.run
acceptance.decide
contribution.integrate
event.read
trace.read
space_view.read
document.upload
document.read
document.extract
```

Remove the accidental leading space from `goal.read` in code if copying the list. 

Roles may map to default capabilities, but mandates and explicit grants can further restrict agent operations. Deny by default.

## 7. Idempotency semantics

For each mutation:

1. Require `Idempotency-Key`.
2. Calculate a stable hash of normalized request body + operation.
3. Insert the key under unique `(principal, operation, idempotency_key)`.
4. If the key exists with the same request hash and a stored response, return the original response.
5. If it exists with a different hash, return `409 IDEMPOTENCY_KEY_REUSED`.
6. Persist result and event in one transaction.

For long-running execution, the idempotent command creates one execution row/job. Retries resume or return that execution; they do not create multiple Fireworks calls unless an explicit retry command creates a new attempt.

## 8. State-transition command semantics

Do not expose arbitrary `PATCH status` for protected state fields. Create named commands such as `acknowledge`, `resolve`, `submit`, `verify`, `accept`, `reject`, `cancel` and `revoke`. Each command checks the current state and actor authority.

## 9. API compatibility

The contract in `reference-implementation/contracts/openapi.yaml` is a starting specification. It is intentionally partial and must be updated to match actual routes before being used as a generated client source. The database and service tests are the authoritative behavioural checks.
