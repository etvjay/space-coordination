# 05 — Coordination Events and Space View

## 1. Purpose

Space View is not a generic metrics dashboard. It is an operational view of how the Goal Space's contributors coordinate and how those interactions affect the shared outcome.

The backend event ledger and domain relationships are authoritative. The UI is a projection. A browser animation or realtime packet is never the only record of an operation.

## 2. Event envelope

Every meaningful domain transition should emit an event with:

```json
{
  "event_id": "uuid",
  "event_seq": 182,
  "schema_version": "1.0",
  "event_type": "coordination.acknowledged",
  "organization_id": "uuid",
  "goal_id": "uuid",
  "source_space_id": "uuid-requester-or-null",
  "target_space_id": "uuid-recipient-or-null",
  "actor": { "principal_id": "uuid", "principal_type": "human" },
  "aggregate": { "type": "coordination_request", "id": "uuid" },
  "trace_id": "uuid",
  "correlation_id": "uuid-or-null",
  "causation_id": "event-uuid-or-null",
  "idempotency_key": "safe-key-or-null",
  "visibility": "goal_participants",
  "occurred_at": "ISO-8601",
  "recorded_at": "ISO-8601",
  "data": { "from_state": "open", "to_state": "acknowledged" }
}
```

Semantics:

- `trace_id`: one end-to-end coordination journey.
- `correlation_id`: one request/workflow grouping, even across retries.
- `causation_id`: the immediate event that caused this event.
- `aggregate`: the domain object whose state changed.
- `event_seq`: durable monotonically increasing database cursor for catch-up.
- `occurred_at`: event's claimed time; `recorded_at`: server commit time.

Use a trace id across task execution, coordination request, artifact response, verification and acceptance when they form one business journey. Do not force unrelated events into a single linear chain; the view is a graph of causal and domain relationships.

## 3. Event taxonomy for the MVP

### Goal and spaces

```text
goal.created
goal.activated
goal.criteria_revised
goal.completed
source_space.created
source_space.activated
source_space.paused
source_space.archived
membership.granted
membership.revoked
mandate.issued
mandate.revoked
```

### Work and dependencies

```text
task.created
task.assigned
task.started
task.blocked
task.unblocked
task.submitted
task.completed
task.canceled
dependency.created
dependency.satisfied
dependency.waived
dependency.failed
```

### Coordination

```text
coordination.requested
coordination.acknowledged
coordination.in_progress
coordination.responded
coordination.resolved
coordination.declined
coordination.disputed
coordination.canceled
coordination.expired
```

### Contribution and assurance

```text
artifact.created
artifact.version_created
artifact.submitted
artifact.superseded
verification.started
verification.passed
verification.failed
verification.inconclusive
verification.error
acceptance.accepted
acceptance.revision_requested
acceptance.rejected
contribution.integrated
```

### Execution

```text
execution.queued
execution.started
execution.progressed
execution.blocked
execution.completed
execution.failed
execution.canceled
execution.timed_out
execution.usage_reported
```

Do not emit high-frequency token-by-token events. A few meaningful progress checkpoints are sufficient.

## 4. Event transaction and delivery

For every command:

1. Begin a database transaction.
2. Validate authorization and transition.
3. Mutate current state.
4. Append `domain_events` row.
5. Insert outbox row.
6. Commit.
7. Outbox dispatcher publishes to the live transport and marks delivery.

Delivery is at-least-once. A consumer deduplicates by `event_id`. Per-aggregate order must be retained where transitions depend on order. A retry may publish the same event more than once; it must not repeat the underlying side effect.

## 5. Space View surfaces

### A. Topology

Show:

- Goal Space at the top/root;
- Source Spaces and their accountable leads;
- currently active tasks or work summaries;
- required dependency edges;
- cross-space requests and their states;
- accepted contribution count and unresolved required criteria.

Do not make nodes appear healthy simply because the space itself is active. Distinguish lifecycle state from operational health.

### B. Coordination trace

A selected trace shows:

- request origin and recipient;
- acknowledgements and responses;
- task start, block and resume;
- artifact versions submitted;
- verification runs and failed criteria;
- acceptance/revision decision;
- downstream dependency changes.

Each node links to the exact object/version and event. Show both event time and elapsed duration where meaningful.

### C. Health and bottlenecks

MVP metrics and exact definitions:

| Metric | Definition | Caveat |
|---|---|---|
| Open requests | Count of `open`, `acknowledged`, `in_progress`, `disputed` requests | Display count, not a quality score. |
| Required blocked tasks | Count of tasks with at least one unsatisfied required dependency | Recompute from dependency state. |
| Time to acknowledge | Acknowledged timestamp minus request creation timestamp | Report median/max only with enough samples; otherwise show individual values. |
| Time to resolve | Resolved timestamp minus request creation timestamp | Do not mix unresolved requests into an average as zero. |
| Blocked duration | Duration between block and unblock events for a task | For currently blocked tasks, show elapsed time as ongoing. |
| Artifact rework | Count of versions marked revision-requested or rejected | Do not treat every new version as rework. |
| Verification outcome | Counts of passed/failed/inconclusive/error runs | Keep these separate; never combine inconclusive with passed. |

Do not display a single `health_score`, `productivity_score` or ungrounded completion percentage in the MVP.

## 6. Causal diagnosis rules

A diagnosis is a derived explanation with supporting event references, not an autonomous truth claim.

Example:

```json
{
  "diagnosis_id": "uuid",
  "severity": "blocked",
  "summary": "Security Review is waiting for the retention addendum.",
  "root_object": { "type": "coordination_request", "id": "uuid" },
  "affected_objects": [
    { "type": "task", "id": "security-review-task" },
    { "type": "task", "id": "final-dossier-task" }
  ],
  "evidence_event_ids": ["event-a", "event-b"],
  "recommended_action": "Ask Due Diligence to provide the missing source or record an explicit evidence gap."
}
```

A rule-based diagnosis is enough for the MVP. Do not use another model to infer operational truth from a rendered feed.

Rules:

- A required dependency in `pending` or `failed` state blocks the dependent task.
- A coordination request that is `open` beyond its due time may be flagged `overdue`, but only if a due time exists.
- A request is not considered acknowledged because the recipient opened a page.
- A task is not unblocked until the required prerequisite is satisfied or validly waived.
- A new artifact version does not resolve a request until the requester/authorized resolver confirms the response.
- A verification failure is attached to the exact version tested.

## 7. Live update contract

On first load:

1. Fetch `space-view` projection.
2. Fetch events after the projection's last cursor to close the query/subscription race.
3. Subscribe to live inserts for this Goal Space.
4. Deduplicate by `event_id` and maintain `event_seq` ordering.
5. On reconnect, fetch all persisted events after the last applied `event_seq`, then resume subscription.
6. If a gap or invalid sequence is detected, refetch projection and catch-up events.

Choose SSE or managed realtime according to the actual host. The durable cursor and reconnect algorithm are mandatory even if the transport changes.

## 8. Privacy and visibility

- Event summaries are scoped to the Goal Space and authorized participants.
- A cross-space event can expose a request summary and linked published object without exposing the source space's private prompt or draft.
- `private` events are never sent to the Goal Space broadcast channel.
- Avoid recording raw document contents, secrets, complete prompt context and hidden reasoning.
- Before returning a trace, authorize access to every linked object included in the response.

## 9. Space View acceptance criteria

- A request created in one Source Space appears in the recipient's inbox and Goal-level topology after durable commit.
- The trace displays the correct originating and receiving spaces.
- A required dependency causes the correct task to become blocked.
- Acknowledgement changes request state but does not unblock the dependent task.
- A valid response plus authorized resolution satisfies the dependency and unblocks the task.
- A new artifact version appears as a separate node/version.
- Verification and acceptance refer to the same version id.
- Browser refresh/reconnect recovers events using the durable cursor.
- Unauthorized users cannot inspect private event or artifact contents.
