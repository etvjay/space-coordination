# 05 — Coordination Contract

**Version:** 0.2  
**Status:** Normative internal MVP contract; external protocol compatibility is future work

This document describes the contract between the application, Source Spaces, execution adapters and Space View. It is an internal API/event contract, not a claim of a publicly adopted standard.

## 1. Contract principles

1. The coordination service is the authority for goals, spaces, mandates, dependencies, artifact publication and acceptance.
2. Execution runtimes receive scoped work requests and return execution results; they do not mutate authoritative coordination state directly.
3. Every meaningful state transition produces a durable domain event.
4. Every cross-space request has an identifiable requester, recipient, purpose, state and linked objects.
5. Every submission refers to an immutable artifact version.
6. Every acceptance decision refers to the exact version and criteria reviewed.
7. All mutating operations are authorized and idempotent.
8. Event delivery can be duplicated or delayed; consumers must deduplicate.
9. Domain events do not contain private reasoning or unrestricted prompt/document payloads.

## 2. Core commands/API surface

Illustrative REST surface. Exact route names may change during implementation, but semantics must remain.

| Operation | Route | Authority |
|---|---|---|
| Create goal | `POST /v1/goals` | Goal create capability |
| Activate goal | `POST /v1/goals/{goalId}/activate` | Goal manage |
| Create Source Space | `POST /v1/goals/{goalId}/spaces` | Space manage |
| Issue/revoke mandate | `POST /v1/spaces/{spaceId}/mandates` / `POST .../{mandateId}/revoke` | Mandate issue/revoke |
| Add member | `POST /v1/spaces/{spaceId}/members` | Space manage |
| Create task | `POST /v1/spaces/{spaceId}/tasks` | Task assign |
| Start execution | `POST /v1/tasks/{taskId}/executions` | Task execute + valid mandate |
| Create coordination request | `POST /v1/coordination-requests` | Coordination create |
| Acknowledge request | `POST /v1/coordination-requests/{id}/acknowledge` | Target membership |
| Respond to request | `POST /v1/coordination-requests/{id}/responses` | Target membership |
| Resolve request | `POST /v1/coordination-requests/{id}/resolve` | Requester/authorized resolver |
| Create artifact | `POST /v1/spaces/{spaceId}/artifacts` | Artifact create |
| Submit version | `POST /v1/artifacts/{artifactId}/versions/{versionId}/submit` | Artifact submit |
| Run verification | `POST /v1/artifact-versions/{versionId}/verification-runs` | Verification run |
| Decide acceptance | `POST /v1/artifact-versions/{versionId}/acceptance` | Acceptance decide |
| Integrate accepted contribution | `POST /v1/goals/{goalId}/integrations` | Goal manage/integrate |
| Get trace | `GET /v1/goals/{goalId}/traces/{traceId}` | Goal/trace read |
| Get event history | `GET /v1/goals/{goalId}/events?after={cursor}` | Goal/event read |
| Get topology | `GET /v1/goals/{goalId}/topology` | Goal read |

Every mutating request must support an `Idempotency-Key`. The server must scope idempotency keys to the authenticated principal and operation.

## 3. Coordination Request contract

Required fields:

```json
{
  "request_id": "crq_...",
  "goal_id": "goal_...",
  "requester": {
    "space_id": "space_security",
    "principal_id": "human_..."
  },
  "recipient": {
    "space_id": "space_due_diligence",
    "principal_id": null
  },
  "type": "input_required",
  "title": "Provide evidence for data-retention terms",
  "description": "The submitted review does not identify the vendor's retention period or deletion process.",
  "required_output": {
    "kind": "evidence_or_explicit_gap",
    "criteria_ids": ["criterion_data_retention"]
  },
  "linked_objects": {
    "task_id": "task_review_retention",
    "artifact_version_ids": ["av_..."],
    "dependency_ids": ["dep_..."]
  },
  "state": "open",
  "trace_id": "tr_...",
  "created_at": "...",
  "due_at": null
}
```

The request must not contain secret credentials or raw private model reasoning. It may contain a short human-readable summary and authorized artifact references.

## 4. Coordination Request state semantics

| State | Meaning |
|---|---|
| `open` | Persisted and awaiting an explicit recipient response |
| `acknowledged` | Recipient has accepted responsibility for responding; not the same as resolution |
| `in_progress` | Work to satisfy the request has begun |
| `resolved` | Requester or authorized resolver confirms the required response is present |
| `declined` | Recipient explicitly declines with a reason |
| `disputed` | Requester contests the response or recipient contests scope/ownership |
| `canceled` | Authorized requester/owner cancels it |
| `expired` | Due/expiry policy elapsed without resolution |

A notification delivery or page view is not acknowledgement. A model-generated response does not automatically resolve a request.

## 5. Dependency contract

A dependency is a directed edge:

`dependent_object → prerequisite_object`

Required dependency states:

- `pending`
- `satisfied`
- `waived` (requires authorized human/policy action and reason)
- `failed` (prerequisite rejected or invalidated)

A dependent task can be marked blocked only when a required prerequisite is pending or failed. When a prerequisite is satisfied or validly waived, the system recomputes dependent readiness and emits a state-change event.

Dependencies must point to explicit ids: task, artifact version, acceptance decision or criterion. Avoid arbitrary graph edges with no domain meaning.

## 6. Artifact submission contract

A submitted artifact version is immutable. Minimum manifest:

```json
{
  "artifact_id": "art_...",
  "artifact_version_id": "av_...",
  "goal_id": "goal_...",
  "source_space_id": "space_...",
  "task_id": "task_...",
  "created_by_principal_id": "agent_...",
  "execution_id": "exec_...",
  "content_type": "application/json",
  "storage_ref": "object://...",
  "content_sha256": "...",
  "source_refs": [
    {
      "document_id": "doc_...",
      "locator": "page 4, section Data Retention",
      "claim_ids": ["claim_retention_period"]
    }
  ],
  "created_at": "...",
  "submitted_at": "..."
}
```

If the artifact is produced by a model, the model is the execution source, not the accountable principal by itself. The agent identity and mandate that initiated the execution must be recorded.

Source references improve traceability but do not prove that the cited source is accurate or that the model interpreted it correctly.

## 7. Verification and acceptance contract

Verification result:

```json
{
  "verification_run_id": "vr_...",
  "artifact_version_id": "av_...",
  "check_set_id": "vendor-evidence-v1",
  "result": "passed",
  "checks": [
    {
      "criterion_id": "criterion_data_retention",
      "result": "passed",
      "evidence_ids": ["evidence_..."],
      "message": "A source reference is attached to the required criterion."
    }
  ],
  "started_at": "...",
  "completed_at": "..."
}
```

This example describes a structural completeness check only. It does not certify the truth of the vendor's claim.

Acceptance decision:

```json
{
  "acceptance_id": "acc_...",
  "artifact_version_id": "av_...",
  "decision": "accepted",
  "reviewer_principal_id": "human_...",
  "criteria_revision": "criteria-v3",
  "reason": "Required evidence is present and reviewed for this scope.",
  "verification_run_id": "vr_...",
  "created_at": "..."
}
```

The backend rejects the operation if:

- the reviewer lacks acceptance authority;
- the artifact version is not submitted;
- the version has been superseded or is not the current review target;
- required deterministic checks are failed or inconclusive where policy requires a pass;
- the request references criteria that are no longer current and no explicit criteria revision is selected.

The model cannot call this operation with its own identity unless the system separately and explicitly grants that authority. Default policy denies it.

## 8. Runtime adapter contract

### Launch request

```json
{
  "execution_id": "exec_...",
  "goal_id": "goal_...",
  "source_space_id": "space_...",
  "task_id": "task_...",
  "principal_id": "agent_...",
  "mandate_id": "mandate_...",
  "runtime": {
    "provider": "fireworks",
    "model": "accounts/fireworks/models/<configured-model>"
  },
  "context_refs": ["doc_...", "artifact_version_..."],
  "output_schema_id": "vendor-findings-v1",
  "callback_token_ref": "secret-ref-not-secret-value",
  "trace_id": "tr_..."
}
```

The control plane resolves and authorizes context references before the adapter receives content. Do not pass a general database credential or whole Goal Space dump to an agent.

### Adapter callbacks/events

- `execution.started`
- `execution.progressed`
- `execution.blocked`
- `execution.completed`
- `execution.failed`
- `execution.canceled`
- `execution.usage_reported`

Callbacks must be authenticated, include `execution_id`, event id and timestamp, and be idempotent. The adapter may submit an artifact reference, but it cannot mark that artifact accepted or integrated.

### Provider-specific behaviour

The Fireworks MVP adapter calls the documented Fireworks chat-completions API using a server-side API key and a configured named model. It validates the returned JSON against the application's schema before storing a draft artifact.

A future A2A adapter can map A2A task/message/artifact operations into this internal contract. Do not map A2A task status directly to internal acceptance. Preserve the difference between external task completion and internal contribution acceptance.

## 9. Event envelope

Required envelope fields:

```json
{
  "event_id": "evt_...",
  "schema_version": "1.0",
  "event_type": "coordination.requested",
  "tenant_id": "tenant_...",
  "goal_id": "goal_...",
  "source_space_id": "space_...",
  "target_space_id": "space_...",
  "actor": {
    "principal_id": "human_...",
    "principal_type": "human"
  },
  "aggregate_type": "coordination_request",
  "aggregate_id": "crq_...",
  "trace_id": "tr_...",
  "correlation_id": "corr_...",
  "causation_id": "evt_parent_or_null",
  "idempotency_key": "...",
  "occurred_at": "...",
  "recorded_at": "...",
  "visibility": "goal_participants",
  "data": {}
}
```

`source_space_id` or `target_space_id` may be null when not applicable. Event payloads should contain ids and compact state-change details, not raw document bodies, full prompts or model reasoning.

## 10. Initial event taxonomy

### Goal and spaces

- `goal.created`, `goal.activated`, `goal.criteria_revised`, `goal.closed`
- `source_space.created`, `source_space.activated`, `source_space.archived`
- `mandate.issued`, `mandate.revoked`, `mandate.expired`
- `membership.granted`, `membership.revoked`

### Work and coordination

- `task.created`, `task.assigned`, `task.started`, `task.blocked`, `task.unblocked`, `task.submitted`, `task.canceled`
- `dependency.created`, `dependency.satisfied`, `dependency.waived`, `dependency.failed`
- `coordination.requested`, `coordination.acknowledged`, `coordination.declined`, `coordination.responded`, `coordination.resolved`, `coordination.disputed`, `coordination.expired`

### Contributions and assurance

- `artifact.created`, `artifact.version_created`, `artifact.submitted`, `artifact.superseded`
- `verification.started`, `verification.passed`, `verification.failed`, `verification.inconclusive`, `verification.error`
- `acceptance.accepted`, `acceptance.revision_requested`, `acceptance.rejected`
- `contribution.integrated`

### Execution telemetry correlation

- `execution.started`, `execution.progressed`, `execution.blocked`, `execution.completed`, `execution.failed`, `execution.canceled`, `execution.usage_reported`

## 11. Trace semantics

- `trace_id` groups one end-to-end coordination journey.
- `correlation_id` groups events relating to one business request or workflow even across retries.
- `causation_id` points to the event that directly caused this event.
- `aggregate_id` identifies the entity whose state changed.
- `event_id` is globally unique and stable.

The trace view can include linked events that do not share a single parent-child chain. The UI should show both causal edges and domain relationships rather than inventing one linear ordering.

## 12. Delivery and consistency requirements

- Domain state mutation and event/outbox persistence must be atomic.
- Event delivery is at-least-once; consumers must be idempotent.
- Per-aggregate order should be preserved where state transitions depend on order.
- SSE is a delivery channel, not the event store.
- Clients reconnect with a durable cursor.
- A missing or out-of-order event should trigger a state refresh.
- Time fields should distinguish event occurrence time from server recording time.
- Retries must not create duplicate artifact submissions, acceptances or request resolutions.

## 13. Protocol boundaries

- Use A2A for agent-to-agent interoperability when an external agent supports it.
- Use MCP for tool/resource access inside an agent runtime.
- Use OpenTelemetry for low-level traces, metrics and logs.
- Use this contract for Goal/Source Space authority, coordination, dependencies, artifact publication and acceptance.

This contract is the product's domain layer; it should not reimplement the transport and telemetry standards.
