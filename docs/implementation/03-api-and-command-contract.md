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

## 10. Account security, recovery and membership management (2026-12-20)

Two layers of authorization, both enforced server-side:

- **Tenant isolation (organization).** Every command and every authenticated read resolves its
  target inside the caller's organization and answers `404` otherwise (never `403` — a 403 on
  a foreign id is an existence oracle). Enforced at the store boundary (`assertTenant`), backed
  by composite `(goal_id, organization_id)` foreign keys.
- **Per-Source-Space roles (within an organization).** `memberships` carries `goal_id` and a
  nullable `source_space_id`: `null` covers the whole Goal Space, a value covers only that
  Source Space. `assertScope` reads active memberships on **every** command (no token
  caching), so narrowing or revoking applies on the member's next request. An in-organization
  target outside the caller's scope answers `403 FORBIDDEN` (the caller can already see the
  object; it is a capability question). Memberships govern **humans**; agent principals are
  authorized by their mandates and the execution rules.

| Method and route | Purpose | Capability | Notes |
|---|---|---|---|
| `POST /api/v1/auth/signup` | Self-serve account creation | none (public) | 201 + 8 one-time recovery codes + `verification_email` status |
| `POST /api/v1/auth/password/forgot` | Request a reset link | none (public) | always 202; `email_delivery_configured`; per-IP 10/15 min |
| `POST /api/v1/auth/password/reset` | Set a new password | none (public) | `{token, password}` or `{email, recovery_code, password}`; single-use |
| `POST /api/v1/auth/password/change` | Change own password | session | verifies the current password with the password grant |
| `POST /api/v1/auth/recovery-codes` | Re-issue recovery codes | session + password | replaces the previous set; shown once |
| `POST /api/v1/auth/email/verify` | Verify an email | none (public) | single-use token, 30 min TTL |
| `POST /api/v1/auth/email/resend` | Resend verification link | session | 409 `EMAIL_ALREADY_VERIFIED` |
| `GET /api/v1/auth/session` | Session descriptor | session | email, `email_verified`, capabilities, grants, `owned_goals` |
| `GET /api/v1/goals/:goalId/memberships` | Roster | `goal.read` | tenant-scoped read |
| `POST /api/v1/goals/:goalId/memberships` | Grant a role | `member.grant` | idempotent (`member.grant`); no escalation; 409 on duplicate |
| `POST /api/v1/memberships/:membershipId/revoke` | Revoke a role | `member.revoke` | idempotent (`member.revoke`); last goal-wide owner protected |

Secrets at rest: auth tokens and recovery codes are stored as sha256 hex digests only, single
use (`consumed_at`), with `expires_at` for tokens. The raw values exist only in the emailed
link or in the one-time signup response. Emailed links go through `lib/email.ts` (Resend
adapter, `RESEND_API_KEY` + `EMAIL_FROM`); with no provider configured the endpoints report
`email_delivery_configured: false` instead of claiming delivery.

Gates:

- **Email verification.** An unverified account may own **one** Goal Space; a second
  `goal.create` answers `403 EMAIL_VERIFICATION_REQUIRED`. Verifying lifts the limit.
- **Role escalation.** The granter may only grant roles whose capability set is a subset of
  the granter's own capabilities at the target scope (`403 FORBIDDEN`,
  `details.reason = role_escalation`). A goal-wide `owner` grant therefore needs a goal-wide
  `owner` caller.
- **Last owner.** The last active goal-wide owner membership cannot be revoked
  (`409 FORBIDDEN`, `details.reason = last_owner`).
- **Recovery.** Recovery codes are bound to the account email and are case/format tolerant
  (`xxxxx-xxxxx` or `XXXXXXXXXX`); a code resets the password once and cannot be reused.

Error codes added: `EMAIL_VERIFICATION_REQUIRED` (403), `AUTH_TOKEN_INVALID` (400),
`RECOVERY_CODE_INVALID` (400), `EMAIL_ALREADY_VERIFIED` (409), `CURRENT_PASSWORD_INVALID`
(403), `PASSWORD_UPDATE_FAILED` (502), `ACCOUNT_RATE_LIMITED` (429),
`ACCOUNT_MOCK_UNSUPPORTED` (501), `MEMBERSHIP_ALREADY_EXISTS` (409),
`MEMBERSHIP_ALREADY_REVOKED` (409), `MEMBERSHIP_NOT_FOUND` (404), `PRINCIPAL_NOT_FOUND` (404).


## 11. Self-serve agent loop (2026-12-20)

A stranger who signs up has no agent principal in their organization and no way to learn a
principal id, so issuing a mandate (which requires an agent principal as subject) was
impossible outside the seeded demo. This closes that gap and puts the rest of the loop in the
browser console.

**New command — `POST /api/v1/goals/{goalId}/agents`**

- Body (strict): `{ "display_name": string 1-120 }`. Capability: `agent.create` (owner
  wildcard only; a space-scoped `space_lead` answers `403 FORBIDDEN` because the principal is
  org-level).
- Effect: inserts a `principals` row with `principal_type = 'agent'`, `organization_id` =
  caller's org, `auth_user_id` null, `status = 'active'`; emits `agent_principal.created`
  (`aggregate_type = principal`, `aggregate_id` = the new agent id). The command is
  goal-scoped only so the event carries a `goal_id` (the `domain_events.goal_id` column is
  `NOT NULL`); the principal itself is not owned by the goal.
- Errors: `GOAL_NOT_FOUND` (404, includes another tenant's goal), `FORBIDDEN` (403),
  `VALIDATION_FAILED` (422), `IDEMPOTENCY_KEY_REQUIRED` (400), `IDEMPOTENCY_KEY_REUSED` (409).
- The returned id is immediately usable as `subject_principal_id` in
  `POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/mandates`.

**Owner console additions (`components/GoalConsole.tsx`)**

- *Issue a mandate*: "Create agent" (`console-agent-name`) posts the command above and fills
  the returned id into the subject field; the mandate is then offered in the task mandate
  selector.
- *Tasks & transitions*: **Run agent** appears on a task that carries a mandate and is `ready`
  or `in_progress`; it posts `POST .../tasks/{taskId}/executions` with `{}` and reports the
  served model and the draft version id.
- *Review & acceptance*: lists draft versions from the Space View agent activity and posts
  `POST /api/v1/artifact-versions/{id}/submit` → `/verification-runs` → `/acceptance`
  (`decision`, `reason`), plus `POST /api/v1/goals/{goalId}/dossier` with
  `source_space_id` chosen in the panel (the API answers `422 DOSSIER_SPACE_NOT_FOUND` without
  a space and no space named like "Decision Dossier").

**Verification result widened to `inconclusive`.** The Space View execution summary now
carries `verification_result: "passed" | "failed" | "inconclusive" | null` (previously
`inconclusive` collapsed to `null`, which the UI rendered as "not verified" even after a run
had completed). The chip now shows `inconclusive` with the meaning "the check set ran and
could not conclude".

**Headless parity.** `spacecoord agent create --goal <id> --name "<name>"` (new CLI module
`cli/lib/commands/agent.mjs`) → `spacecoord space mandate --principal <agentId>` →
`spacecoord run start` → `verify` → `accept` → `dossier export`.

**Live evidence (production, 2026-12-20, account `journey-1797799137@spacecoord.example`)**:
signup → goal `d6b71e23-1f50-497b-b0ff-3d8d77cb0b41` → Source Space "Vendor Review" → PDF
upload (`extraction completed`, 2 pages) → task → `ready` → agent `a2f8512c-a2a5-44ef-9da5-647ab9ed086c`
→ mandate `5858d9cc-128f-458e-8b5c-dc6624798a67` → task `baab9a72-8141-4e64-b16e-9fae486ef8c9`
with the mandate → **Run agent** 201, served model `deepseek-v4p1-flash-1214-ultrafast`, draft
version `66548508-45ac-4171-afa3-69196affeb0d` (0 evidence anchors on a 2-page summary) →
**Submit** → **Run verification** `inconclusive` (0 of 4 required criteria covered, check
`NO_EVIDENCE_CANDIDATES`) → **Record decision** `accepted` (reason recorded) → **Assemble
decision dossier** v1 (`spacecoord.dossier.v1`, accepted version + human decision +
verification runs). The CLI path created agent `45e36d79-c5e8-40f0-9dde-356eb274fd80` against
the same goal.


## 12. Runtime adapters, evidence integrity, advisory assessment, performance (2026-12-20)

### 12.1 Execution runtimes

- `lib/runtime` defines `ExecutionRuntime { id, provider, label, model, baseUrl, chat }`.
  Adapters: `fireworks-nexus` (default; Nexus `auto` router, `lib/runtime/fireworks-nexus.ts`)
  and `openai-compatible` (`lib/runtime/openai-compatible.ts`; env
  `SPACECOORD_RUNTIME_OPENAI_BASE_URL`, `SPACECOORD_RUNTIME_OPENAI_API_KEY`, optional
  `SPACECOORD_RUNTIME_OPENAI_MODEL`). `SPACECOORD_RUNTIME` picks the default id.
- `POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks/{taskId}/executions` body is
  now optional: `{ "runtime_id"?: "fireworks-nexus" | "openai-compatible" }` (strict, no other
  keys). `executions.runtime_id` (migration 004) records the adapter that served the run;
  `provider` records the provider.
- Errors, all before any provider call and with no silent fallback: `422 RUNTIME_UNKNOWN`
  (unknown id), `501 RUNTIME_NOT_CONFIGURED` (adapter not configured; `details.missing` names
  the env vars), `422 MANDATE_SCOPE_DENIED` (the task's mandate pins
  `scope_json.allowed_runtimes` and the requested runtime is not in it).
- `GET /api/v1/runtimes` (public, no secrets): `{ default_runtime, runtimes: [{ id, provider,
  label, model, configured, is_default, note }] }`. Live on production: `fireworks-nexus`
  configured and default; `openai-compatible` `configured: false` with a note naming the env
  vars.
- CLI: `spacecoord runtimes`, `spacecoord run start --runtime <id>`. MCP: `list_runtimes`.

### 12.2 Evidence integrity and freshness

- Extraction records `document_pages.text_sha256` (64 hex, check constraint). Upload records
  `documents.content_sha256`. Legacy pages keep `text_sha256 = null` and are reported as
  `PAGE_TEXT_HASH_NOT_RECORDED` — never back-filled.
- Every verification run emits the `EVIDENCE_INTEGRITY` finding: `page_text` (re-hash every
  page of every cited document; mismatch → failed check), `document_bytes` (re-hash stored
  bytes; `unavailable` when storage is not configured), `freshness` (`current` / `stale` over
  365 days / `undated` from the optional `documents.document_date`; never fails a run).
  `documents.document_date` is the date printed on the document and is set at upload or by the
  seed script; it is never inferred.
- The dossier carries a stale/undated document as an entry in `content.evidence_warnings`
  (rendered on the public dossier page as "Evidence warnings: N").

### 12.3 Advisory support assessment

- `POST /api/v1/artifact-versions/{versionId}/support-assessments` (operation
  `support_assessment.run`, capability `verification.run`, idempotency key required, body `{}` or
  empty). Calls the resolved runtime
  once with the evidence rows and the criteria and asks, per anchor, `supports | partial |
  contradicts | unclear` plus a one-sentence rationale and an overall `summary`
  (`supported | mixed | unsupported | unclear | no_evidence`). Stored in `advisory_assessments`
  (migration 004). A version with no evidence rows records `no_evidence` without a model call.
  Truncated or schema-invalid model output → `502 SUPPORT_ASSESSMENT_OUTPUT_INVALID`, nothing
  recorded. It never writes `verification_runs`, never changes the deterministic result, never
  sets acceptance; the response carries `note` and `sets_acceptance: false` is fixed.
- `GET /api/v1/artifact-versions/{versionId}/support-assessments` (public read): newest first,
  `data.assessments`, `data.sets_acceptance: false`.
- CLI: `spacecoord assess --version <id>`. MCP: `list_support_assessments`. Console: review
  panel button "Assess support (advisory)".

### 12.4 Goal performance

- `GET /api/v1/goals/{goalId}/performance` (public read). `lib/performance/aggregate.ts`
  computes from stored rows only. Per agent: `principal_id`, `display_name`, `scope`
  (`source_space_ids`, `source_space_names`, `mandates_total`, `mandates_active`), `executions`
  (`total`, `completed`, `failed`, `success_rate`, `avg_duration_ms`, `total_cost_usd`,
  `total_input_tokens`, `total_output_tokens`, `models_served`, `runtimes_served`),
  `artifacts` (`versions_produced`, `accepted`, `revision_requested`, `rejected`,
  `pending_review`, `acceptance_rate`), `evidence_anchors_recorded`, `last_active_at`. Per
  human: `principal_id`, `display_name`, `roles` (`role`, `scope` goal|source_space,
  `source_space_id`, `source_space_name`, `status`), `commands` (`total`, `by_type`),
  `acceptance_decisions` (`accepted`, `revision_requested`, `rejected`, `total`),
  `verifications_run`, `documents_uploaded`, `last_active_at`. Top level also carries
  `totals` (`executions`, `total_cost_usd`, `artifact_versions`, `accepted_versions`),
  `generated_at`, `backend`, `simulated`, `note`. `success_rate` = completed / (completed +
  failed + timed_out + canceled); `acceptance_rate` = accepted / (accepted +
  revision_requested + rejected); both `null` when the denominator is 0. Cost is
  provider-reported `cost_usd` only. Mock mode returns zeros with `simulated: true`.
- Page `/goals/{goalId}/performance` + Goal Space tab "Performance". CLI: `spacecoord
  performance --goal <id>`. MCP: `get_performance`.

### 12.5 Live chain (production, 2026-12-20, real Pegasystems DPA)

Execution `df3d7530-2138-4eed-b604-70c8a826434b` (fireworks-nexus, 17,156 in / 4,586 out,
$0.0133125, 4,802 ms) → version `51418984-70fc-4005-8ddb-21ee4440bf52` → verification
`b23512ec-c451-47e9-ae67-69d3573ce6be` `passed` (3/3 criteria, 8 anchors, 23/23 page hashes +
bytes verified, stale 871 days) → advisory `fccba026-f9be-4f09-873a-9e2af06bcab0` `mixed` (9
anchors) → acceptance `102f108e-6e84-4161-8811-f8da7ce3ce92` `accepted` → dossier artifact
`5a326824-6b4e-48e7-b80d-2a6ac5040714` / version `dae5054b-18bc-42ac-867f-95a711452cb1`
(`evidence_warnings`: 1). Failed run `39e5256c-72bb-4426-aafb-afd31d0d01c1` (truncated at the
old 4,500-token budget) stays in the ledger; the performance view reports 2 executions, success
rate 0.5.
