# 17 — Agent Execution and Deterministic Checks

**Status:** Phase 1 (offline modules) implemented and unit-tested offline, 17 December 2026
(PILOT seat). Phase 2 (execution / verification / acceptance routes + orchestrator) completed
17 December 2026 (PILOT seat) — contracts in §5–§8, divergence record in §9, evidence in §10.
**Scope:** `lib/fireworks/client.ts`, `lib/agents/due-diligence.ts`, `lib/checks/**`,
`lib/execution/orchestrator.ts`, `lib/api/execution-handlers.ts`,
`app/api/v1/**` (thin route wrappers), `tests/execution*.test.ts`,
`tests/helpers/execution-store.ts`, `scripts/smoke-live.ts`. No database migrations, UI or
fixtures were modified by this work.

This document freezes the agent output schema, the deterministic check set and its formulas,
the retry/idempotency design, the Phase-2 route contracts, and the verification evidence.
Everything below is `LOCAL_PASS` (offline mock transport; the PGlite file runs the real
migration in-process) unless explicitly labelled otherwise.

## 1. Frozen Due Diligence output schema (`due_diligence_findings_v1`)

The schema is defined once in `lib/agents/due-diligence.ts` (`DUE_DILIGENCE_JSON_SCHEMA`) and
is sent twice: inside `response_format.json_schema.schema` with `strict: true`, and embedded in
the system prompt as required by doc 04 §3. Application-side Zod schemas
(`DueDiligenceOutputSchema`, `CriterionResultSchema`, `EvidenceReferenceSchema`) enforce bounds
and are required even when provider-side JSON schema enforcement is on.

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "summary": { "type": "string" },
    "criteria_results": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "criterion_id": { "type": "string" },
          "status": {
            "type": "string",
            "enum": ["supported", "missing", "conflicting", "not_assessed"]
          },
          "finding": { "type": "string" },
          "evidence": {
            "type": "array",
            "items": {
              "type": "object",
              "additionalProperties": false,
              "properties": {
                "document_id": { "type": "string" },
                "page_number": { "type": "integer" },
                "quote_text": { "type": "string" },
                "locator": { "type": "string" }
              },
              "required": ["document_id", "page_number", "quote_text"]
            }
          },
          "limitations": { "type": "array", "items": { "type": "string" } }
        },
        "required": ["criterion_id", "status", "finding", "evidence", "limitations"]
      }
    },
    "overall_limitations": { "type": "array", "items": { "type": "string" } }
  },
  "required": ["summary", "criteria_results", "overall_limitations"]
}
```

Application-side Zod bounds: `document_id` UUID, `page_number` positive integer, `quote_text`
12–1200 chars, `locator` ≤300 chars optional, `criterion_id` 1–100 chars, `finding` 1–3000
chars, `evidence` ≤8 items, `limitations` ≤8 items of ≤500 chars, `criteria_results` 1–20,
`overall_limitations` ≤12, `summary` 1–3000 chars, all objects `.strict()`.

**Field naming note (doc 04 reconciliation):** doc 04 §3's illustrative TypeScript uses the key
`quote`; the database schema (`evidence.quote_text`) and the implementation contract use
`quote_text`. Doc 04 explicitly labels its snippet a "reference pattern, not drop-in code", so
the canonical field is `quote_text` and the illustrative `quote` key is not accepted.

**Draft artifact:** `runDueDiligenceAnalysis` returns `draft_artifact` with
`status: "draft"`, `is_acceptance: false`, `verified: false`, `evidence_status: "unvalidated"`,
`artifact_type: "due_diligence_findings"`, schema/prompt version ids, provider provenance and
the parsed output. Nothing in this module submits, verifies or accepts an artifact.

Provenance captured per successful call: `provider_request_id`, `requested_model`,
`served_model` (from `x-firerouter-served-model`, fallback response body `model`),
`served_model_source`, `finish_reason`, `latency_ms`, provider `usage` (`prompt_tokens`,
`completion_tokens`, `total_tokens`, `cost` when supplied, raw usage object), `idempotency_key`,
`attempts`, `repair_attempts`, `schema_version`, `prompt_version`, and the full
`execution_attempts[]` record (accepted/rejected per attempt with error code).

**Doc 12 / doc 04 conflict check:** no direct conflict found. Doc 12 is the general execution
brief; doc 04 governs runtime mechanics and was followed for model default (`auto`), request
shape, strict JSON schema, retry bounds, evidence validation and cost honesty. Two doc 04
details were resolved by later verified evidence: `glm-5p3-flash` is unavailable on this
account, so `FIREWORKS_MODEL` defaults to `auto` (HANDOFF-ADDENDUM v0.3); and `quote` is
renamed to `quote_text` as above.

## 2. Fireworks client (`lib/fireworks/client.ts`)

- Env-driven: `FIREWORKS_API_KEY` (required at call time; missing key fails before any
  transport call), `FIREWORKS_BASE_URL` (default `https://api.fireworks.ai/inference/v1`),
  `FIREWORKS_MODEL` (default `auto`). Keys are never logged, returned or placed in errors.
- Endpoint: `POST {baseUrl}/chat/completions` with `Authorization: Bearer <key>`,
  `Content-Type: application/json`, `Idempotency-Key: <key>`.
- Structured output: `response_format` accepts only `type: "json_schema"`; the client forces
  `json_schema.strict = true` and sends the caller's schema unchanged.
- Injectable transport (`FireworksTransport`) and injectable `fetchImpl`, `sleep`, `random`
  and `now` so unit tests are deterministic and make **zero** real API calls.
- Captures and returns: `providerRequestId` (response body `id`, fallback `x-request-id` /
  `x-fireworks-request-id`), `servedModel` (`x-firerouter-served-model` header, fallback body
  `model`), `usage.costUsd` (provider-reported `usage.cost`, never computed from tokens),
  `latencyMs`, `finishReason`, `content`, `usage` tokens, `attempts`, `idempotencyKey`.
- Provider `reasoning_content`, if returned by the router, is ignored; only
  `choices[0].message.content` is read (matches the verified router behavior).

### 2.1 Retry policy and idempotency

| Parameter | Default | Behavior |
|---|---|---|
| Total budget | 60,000 ms | Deadline is checked before each attempt, before sleeping, and after sleeping. No new attempt starts once the budget is exhausted. |
| Per-request timeout | 45,000 ms | Capped to the remaining total budget; passed to the transport (`AbortController` in the default fetch transport). |
| Max attempts | 3 | Transport attempts per logical call, including the first. |
| Retryable | network error, timeout, HTTP 429, HTTP 5xx | Bounded exponential backoff with jitter: `min(8000, 500 × 2^(attempt-1)) × (0.5 + 0.5 × random())`. |
| Non-retryable | HTTP 4xx other than 429, invalid provider envelope | Thrown immediately after one attempt; no loop. |
| Idempotency | `Idempotency-Key` header | Generated once (`crypto.randomUUID()`) or supplied by the caller; **identical on every transport retry of the same logical call**, same request body. |
| Error surface | `FireworksError` | Typed `code`, `retryable`, `status`, `attempts`, safe message; no key or full provider body echoed. |

**No double execution:** a transport retry is the same logical request with the same
idempotency key and byte-identical body. The app layer must persist/dedupe by that key (and
never create a second artifact version for one idempotent request). A controlled model-output
repair is a *separate* request: `runDueDiligenceAnalysis` allows at most one repair
(`maxRepairAttempts` clamped to 0–1), records it as a separate attempt with its own key
`<baseKey>-repair-1`, and still returns exactly one draft artifact. Truncated output
(`finish_reason = "length"`) is rejected without repair. Malformed JSON or schema-invalid
output is rejected after the bounded repair budget; empty content is rejected.

## 3. Deterministic checks (`lib/checks/**`, pure functions, no IO)

All checks return `{ check, passed, code, message, details? }` and never call the network or
database. Only the `document_quote` anchor type is implemented; any other anchor type is
rejected with `EVIDENCE_TYPE_UNSUPPORTED` rather than silently accepted.

| Check | File / function | Pass condition | Codes |
|---|---|---|---|
| Quote verbatim | `validators/quote.ts` `checkQuoteVerbatim` | `normalizeWhitespace(quote_text)` is a substring of `normalizeWhitespace(page_text)`. Normalization collapses Unicode whitespace runs (incl. NBSP, line/paragraph separators, BOM) to one ASCII space and trims. Case and punctuation are **not** normalized. Empty/whitespace-only quotes fail. | `QUOTE_FOUND`, `QUOTE_NOT_FOUND`, `QUOTE_EMPTY` |
| Page exists | `validators/page.ts` `checkPageNumber` | `page_number` is an integer ≥ 1 and is present in the document's extracted page numbers (implies within extracted range; sparse sets supported). | `PAGE_VALID`, `PAGE_OUT_OF_RANGE`, `PAGE_INVALID` |
| Criterion known | `validators/criterion.ts` `checkCriterionId` | Non-empty `criterion_id` exists in the rubric. An empty rubric fails every id. | `CRITERION_KNOWN`, `CRITERION_UNKNOWN` |
| Document authorized | `validators/document.ts` `checkDocumentAuthorized` | `document_id` is in the authorized input set given to the agent (withheld/unscoped docs fail). | `DOCUMENT_AUTHORIZED`, `DOCUMENT_UNAUTHORIZED` |
| Version reference | `version.ts` `checkArtifactVersionReference` | `artifact_version_id` is non-empty and exists in `existing_artifact_version_ids`. Evidence/checks must reference an existing artifact version; if this fails, every evidence candidate is invalidated and completeness numerator is 0. `isArtifactVersionImmutable(status)` reports whether a status is in the immutable lifecycle part (`submitted`, `under_review`, `revision_requested`, `accepted`, `rejected`, `superseded`; `draft` is not). | `ARTIFACT_VERSION_FOUND`, `ARTIFACT_VERSION_NOT_FOUND`, `ARTIFACT_VERSION_INVALID` |
| Evidence aggregation | `evidence.ts` `validateEvidenceCandidate` / `evaluateEvidenceSet` | A candidate is valid only if all applicable checks pass: supported anchor type, criterion known, document authorized, page exists, quote verbatim. | composite `failed_checks[]` |
| Evidence completeness | `completeness.ts` `computeEvidenceCompleteness` | See formula below. | `evidence_completeness` metric |

### 3.1 Evidence completeness formula (product-definitions §6)

```
required_criteria      = unique rubric criteria where required !== false
covered_criteria       = required criteria with ≥1 evidence item whose deterministic validation passed
numerator              = |covered_criteria|
denominator            = |required_criteria|          (= sample_size)
value                  = numerator / denominator      (null when denominator = 0)
definition             = "Required criteria with valid mapped evidence ÷ total required criteria"
computed_at            = caller-supplied ISO-8601 timestamp
```

Multiple valid items for one criterion count once. Invalid evidence never counts. Evidence
mapped to unknown or optional criteria is listed in `excluded_criterion_ids` and does not
affect the ratio. The result carries the frozen definition, `computed_at`, covered/uncovered
ids and an explicit note: **evidence completeness is structural coverage only — not evidence
correctness and not acceptance.** It does not prove a quoted source is true, authentic,
current or correctly interpreted.

## 4. Verification (real command output)

**Unit tests** — `npx vitest run` (offline, mock transport only):

```text
 ✓ tests/fireworks.client.test.ts (10 tests)
 ✓ tests/agents.due-diligence.test.ts (13 tests)
 ✓ tests/checks.evidence.test.ts (6 tests)
 ✓ tests/checks.completeness.test.ts (6 tests)
 ✓ tests/checks.quote.test.ts (8 tests)
 ✓ tests/checks.criterion.test.ts (7 tests)
 ✓ tests/sample-schema.test.ts (1 test)
 ✓ tests/checks.page.test.ts (6 tests)
 ✓ tests/checks.version.test.ts (4 tests)

 Test Files  9 passed (9)
      Tests  61 passed (61)
```

**Negative case, failing the right way** — planted quote not present on
`04-service-terms.md` page 2:

```text
$ npx vitest run tests/checks.quote.test.ts -t "planted quote" --reporter=verbose
 ✓ tests/checks.quote.test.ts > quote validator > fails a planted quote that does not exist on the page

$ node --input-type=module -e "... checkQuoteVerbatim({quote_text:'Northstar will delete all customer content immediately upon written request.', page_text: serviceTermsPage2})"
{
  "check": "quote_verbatim",
  "passed": false,
  "code": "QUOTE_NOT_FOUND",
  "message": "quote_text does not occur verbatim in the cited page text after whitespace normalization.",
  "details": { "normalized_quote_length": 76 }
}
```

**Sample agent response schema validation** — `tests/fixtures/sample-due-diligence-response.json`
through `parseDueDiligenceOutput` (strict Zod) and `evaluateEvidenceSet` against the fixture
pages:

```text
$ node --input-type=module -e "import { parseDueDiligenceOutput } ..."
{
  "valid": true,
  "criteria_results": 5,
  "statuses": [
    "retention_deletion:missing",
    "subprocessors:supported",
    "data_residency:supported",
    "incident_notice:supported",
    "security_assurance:missing"
  ],
  "evidence_items": 3,
  "overall_limitations": 2
}
```

The 3 evidence quotes validate against `demo-fixtures/02` page 1 and `04` pages 1–2, giving
completeness `3/5 = 0.6` for the initial packet (the withheld addendum is not in the
authorized set and is absent from the prompt). Negative tests also cover: planted quote,
wrong page number, quote from the wrong page, unknown criterion id, empty rubric, missing
version reference, withheld document citation, unsupported anchor type, malformed JSON,
schema-invalid output, truncated output, empty content, non-retryable 4xx, retry budget
exhaustion and missing API key.

**Type check** — `npx tsc --noEmit` → exit code 0, no diagnostics.

**Live smoke script** — `scripts/smoke-live.ts` is excluded from vitest and CI. Without a key:

```text
$ node scripts/smoke-live.ts
{ "skipped": true, "reason": "FIREWORKS_API_KEY is not set", "note": "Optional live smoke test; no API call was made." }
```

With `FIREWORKS_API_KEY` set (not present in this build environment, so **no live call was
made by this seat**) it makes exactly one small JSON-schema-constrained call and prints
`provider_request_id`, `requested_model`, `served_model`, `usage_cost_usd`, `finish_reason`
and `latency_ms`. Observed cost on this account is ~$0.00004 per request (documented upper
scale ~$0.0004/turn); it is not run in CI and refuses to run when `CI` is set unless
`ALLOW_LIVE_SMOKE=1`.

**Repo scaffolding note:** the repository had no `package.json`, `tsconfig.json` or
`vitest.config.ts` when this seat started, so minimal ones were added to run tests and type
checks (deps: `zod`, dev: `vitest`, `typescript`, `@types/node`). Other seats have since
extended `package.json` (Next.js, unpdf, React); `tsc --noEmit` and `vitest run` stay green
with those additions. Reuse rather than replace these files.

## 5. Phase-2 route contract: `POST …/tasks/{taskId}/executions` (`task.execute`)

`app/api/v1/goals/[goalId]/source-spaces/[sourceSpaceId]/tasks/[taskId]/executions/route.ts`
binds route params to `startExecutionHandler` (`lib/api/execution-handlers.ts`); the handler
owns all HTTP semantics, the orchestrator (`lib/execution/orchestrator.ts`) owns the flow.

- **Request:** empty JSON object (`.strict()` — unknown fields → 422 `VALIDATION_FAILED`);
  `Idempotency-Key` header required (400 `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_INVALID`);
  path params must be UUIDs (400 `INVALID_PATH_PARAM`). Capability `task.execute`.
- **Store surface:** `ExecutionStore` (lib/store/types.ts). A configured store that does not
  implement it answers **501 `EXECUTION_STORE_NOT_IMPLEMENTED`** with `details.store_kind`
  (the scaffold mock store is `mock`: goals/spaces/documents only). The live Postgres store
  implements the surface.
- **Pre-flight domain guards (from the store, mirrored by the orchestrator):** 404
  `TASK_NOT_FOUND`; 422 `TASK_NOT_EXECUTABLE` (status not ready/in_progress); 422
  `TASK_HAS_NO_MANDATE`; 404 `MANDATE_NOT_FOUND`; 422 `MANDATE_NOT_ACTIVE` (status or expiry);
  422 `MANDATE_SCOPE_DENIED` (space mismatch, denied/missing `task.execute`, model not in
  `allowed_models`, or scope authorizing an unknown document); 404 `GOAL_NOT_FOUND`; 422
  `TASK_RUBRIC_EMPTY`.
- **Authorized inputs:** goal documents with completed extraction, further restricted by the
  mandate's `scope_json.authorized_document_ids` when present. The prompt carries the REAL
  document ids/pages (the model can only cite what it was given — and `DOCUMENT_UNAUTHORIZED`
  fails anything else at verification time).
- **Success 201:** `data.execution` (status `completed`, provider `fireworks`, requested +
  served model, `provider_request_id`, provider-reported `input_tokens`/`output_tokens`/
  `cost_usd`, `duration_ms`, `execution_mode: "inline"`, `simulated`), `data.artifact_version`
  (DRAFT, `version_number` appended per artifact, `content_sha256` of the stored draft JSON),
  `data.evidence_ids` (candidate rows, stored UNVALIDATED — see §9), `events`:
  `execution.created`, `execution.started`, `artifact.created` (first version only),
  `artifact_version.created`, `evidence.recorded`, `execution.completed`.
- **Provider/output failure is a RECORDED outcome, not a 5xx:** the command succeeded at
  recording a failed execution → **200** with `data.execution.status = "failed"`,
  `data.execution.error_code` = the stable error class (`FIREWORKS_HTTP_RETRYABLE`,
  `FIREWORKS_HTTP_NON_RETRYABLE`, `FIREWORKS_BUDGET_EXHAUSTED`, the agent module's
  `DUE_DILIGENCE_OUTPUT_*` codes, or `EXECUTION_UNEXPECTED_ERROR`),
  `error_message_safe` (no key/prompt/provider body), `finished_at` set, `artifact_version:
  null`, `evidence_ids: []`, events `execution.created/started/failed` and NO
  `artifact_version.created`. The idempotency key is consumed, so a same-key retry REPLAYS the
  failed execution (no second provider call — verified in tests); a NEW key starts a new
  execution.
- **Idempotency:** same key + same request hash (path + body) → replay with
  `Idempotent-Replayed: true`; same key + different hash → 409 `IDEMPOTENCY_KEY_REUSED`.

## 6. Inline-execution disclosure (queue = documented production path, NOT the demo path)

The demo runs the Fireworks call **inline inside the route handler**, within the client's
60 s total budget (45 s per request, ≤ 3 transport attempts — §2.1). The provider
`Idempotency-Key` is `spacecoord-exec-{executionId}` — minted from the execution row, stable
across transport retries, distinct per repair attempt — and the command-level
`Idempotency-Key` header is what dedupes the whole command in `idempotency_keys`.

**QStash (Upstash) dispatch is the documented production path** (docs/implementation/04 §6
and doc 12): in production the route enqueues and a worker executes, lifting the serverless
~60 s request ceiling and removing model latency from the request path. The demo
deliberately does NOT use it — no queue dependency, no inbound webhook route, a fully
deterministic offline test path. This is a disclosed limit of the inline path, not an
omission: `execution_mode` records `"inline"` on every demo execution row so the mode is
auditable per row; a queued implementation records `"queued"`.

## 7. Phase-2 route contract: `POST /api/v1/artifact-versions/{versionId}/verification-runs`

- **Request:** empty strict body, `Idempotency-Key` required, capability `verification.run`,
  UUID path param. 404 `ARTIFACT_VERSION_NOT_FOUND` for an unknown version.
- **What runs:** ONLY the deterministic check set of §3 — `CHECK_SET_ID
  "spacecoord-deterministic-evidence-checks"`, `CHECK_SET_REVISION "v1"` — against the STORED
  evidence rows and the extracted pages of the cited documents. Zero model calls, zero
  network. The rubric is the GOAL's frozen `definition_of_done` (`criteria_revision`), the
  same rubric acceptance decisions reference, so coverage numbers are comparable across runs.
- **201 response:** `data.verification_run` (id, result, check_set_id/revision, findings),
  `data.result` ∈ `passed` (every candidate valid) / `failed` (≥ 1 invalid) / `inconclusive`
  (zero evidence candidates) / `error` (version reference check failed),
  `data.findings` (per-candidate `valid`, `failed_checks[]`, `checks[]` with the real codes —
  `QUOTE_NOT_FOUND`, `PAGE_OUT_OF_RANGE`, `PAGE_INVALID`, `QUOTE_EMPTY`, `CRITERION_UNKNOWN`,
  `DOCUMENT_UNAUTHORIZED`, `EVIDENCE_TYPE_UNSUPPORTED`, `ARTIFACT_VERSION_NOT_FOUND`),
  `data.completeness` (§3.1: numerator/denominator/value, covered/uncovered/excluded ids),
  **`data.sets_acceptance: false` always**, and `data.note` = `VERIFICATION_NOTE`.
- **Verification NEVER sets, implies or records acceptance** (product-definitions §6:
  coverage ≠ validation ≠ acceptance). It records check outcomes on the evidence set and
  nothing else; acceptance is a separate human-owned command (§8).
- Candidate rows are stored unvalidated at execution time so a hallucinated citation is
  RECORDED AS FAILING here (the demo's failure path: real quote, wrong page →
  `PAGE_OUT_OF_RANGE`, numerator drops) rather than silently dropped. See §9 for the live-DB
  divergence this creates.
- Event: `verification_run.recorded`. The store enforces `completed_at >= started_at`
  (migration 001 `verification_runs` check).

## 8. Phase-2 route contract: `POST /api/v1/artifact-versions/{versionId}/acceptance`

- **Request body (strict):** `{ decision: "accepted" | "revision_requested" | "rejected",
  reason: 1–4000 chars, verification_run_id?: UUID }`. Unknown fields — e.g. a smuggled
  `reviewer_principal_id` — are rejected with 422 `VALIDATION_FAILED`; per the shared zod
  error contract (`lib/api/http.ts` `formatZodIssues`, pinned by `tests/api.http.test.ts`)
  zod 3 emits ONE root-level issue for a `.strict()` unknown key: `code
  "unrecognized_keys"`, `path "(root)"`, the offending key named in `message`. The reviewer
  identity ALWAYS comes from the session principal, never the body.
- **Agent principals are rejected BEFORE any store/DB write:** 403
  `ACCEPTANCE_REVIEWER_NOT_HUMAN` with `details.principal_type: "agent"` — the route mirrors
  the migration-001 `acceptance_decision_guard` trigger ("Model cannot accept itself") so the
  failure is a fast 403 instead of a DB exception; the store re-checks transactionally
  (defence in depth), and `tests/execution.db-triggers.pglite.test.ts` proves the trigger
  rejects agent reviewers independently of the route.
- **State guards:** version must be `submitted` or `under_review` → else 409
  `ARTIFACT_VERSION_STATE_INVALID` with `details.current_status`; a referenced
  `verification_run_id` must belong to the SAME version → else 422
  `ACCEPTANCE_VERIFICATION_MISMATCH` (both route-level and trigger-level).
- **201 response:** `data.acceptance_decision` (decision, `reviewer_principal_id` from the
  session, `criteria_revision` from the goal, `verification_run_id`), `data.artifact_version`
  with the status advanced by the decision (`accepted` / `rejected` /
  `revision_requested`), event `acceptance.decision.recorded`. Only the STATUS column
  changes — exactly what the migration's `protect_submitted_artifact_version` trigger
  permits; content/provenance are immutable after submission (pinned by the PGlite test).

## 9. Known divergence: `evidence_document_page_fk` (mock harness vs live DB)

Migration 001 requires `(document_id, page_number)` to exist in `document_pages` at INSERT
time. The demo's hallucination-detection path needs the opposite: the candidate row citing a
non-existent page must be STORED so the verification run can RECORD `PAGE_OUT_OF_RANGE`
against it. The in-memory `ExecutionTestStore` (tests/helpers/execution-store.ts) therefore
deliberately does NOT enforce that FK; `tests/execution.db-triggers.pglite.test.ts` pins the
live-DB behaviour (insert → `violates foreign key constraint "evidence_document_page_fk"`).

The live store must not adopt the mock-harness semantics. The Captain owns the
reconciliation: validate-before-insert (rejected candidates recorded out-of-band), a
`rejected_candidates` side table, or migration 002. Until decided, the divergence is
recorded here and in both test files.

## 10. Honest limits

- **Only `document_quote` anchors are implemented.** Code (repository/commit/file/line),
  spreadsheet, API (endpoint/request/response/execution id), dataset and test anchors are
  **future capability** per `docs/product-definitions.md` §5; the schema carries
  `evidence_type`, `locator` and `check_reference` for them, but no validator or extraction
  path exists here and unsupported types are rejected.
- **Structural check, not truth.** A passing quote check proves only that the string occurs
  on the cited extracted page after whitespace normalization. It does not prove the source is
  true, authentic, current, legally enforceable or correctly interpreted. Human review and
  acceptance remain separate and human-owned.
- **Agent output is never verified by itself.** `runDueDiligenceAnalysis` always returns a
  `draft` artifact with `verified: false` and `evidence_status: "unvalidated"`. In the
  Phase-2 flow the DRAFT version's candidate evidence rows are stored unvalidated (§9) and
  the separate verification command (§7) records which candidates pass or fail; acceptance
  (§8) is a further, separate, human-owned command. Nothing in the agent module itself
  submits, verifies or accepts.
- **No live call in this environment.** All 61 tests use an injected mock transport; the
  smoke script skipped because `FIREWORKS_API_KEY` is unset. The Captain's separate wire test
  (2026-12-17) established `auto` + `response_format json_schema` + `x-firerouter-served-model`
  + `usage.cost` on this account; this seat did not re-verify live.
- **Cost is provider-reported.** `usage.costUsd` comes from the response's `usage.cost`; when
  absent it is `null`. No dollar figure is derived from token counts.
- **Idempotency is plumbing here, not server-side dedupe.** The client reuses
  `Idempotency-Key` across transport retries and the agent uses a distinct `-repair-N` key for
  a repair attempt; durable `idempotency_keys` storage/enforcement is an app/DB responsibility.
- **Punctuation is not normalized.** Doc 04 suggests conservative Unicode punctuation +
  whitespace normalization; this implementation normalizes whitespace only so an altered
  quote cannot pass as verbatim. This is stricter than doc 04's suggestion, deliberately.
- **No DB migrations or UI in this seat.** Phase 2 added the execution/verification/acceptance
  routes, orchestrator and their tests (§5–§8) against the EXISTING migration 001 and the
  `ExecutionStore` interface; store implementations (live Postgres) and all UI are other
  seats' files and were not touched. `tests/helpers/execution-store.ts` is a test-only
  in-memory harness, not a store implementation, and documents its deliberate §9 divergence.
- **PGlite boot is slow on this container** (~60–210 s to instantiate the WASM Postgres and
  apply migration 001), so `tests/execution.db-triggers.pglite.test.ts` carries an explicit
  300 s `beforeAll` timeout; the vitest default 10 s hook timeout fails the file at collect
  time. Bedrock's `tests/live-store.pglite.test.ts` recreates the harness per `beforeEach`
  and hits the same ceiling on this box — owned by that seat, noted here for the Captain's
  full-suite gate.

## 11. Phase-2 verification (real command output, 17 December 2026)

File-scoped runs only (the Captain owns the full-suite gate). Zero real API calls: every
Fireworks call goes through the injected mock transport; the PGlite file runs the real
migration in-process.

```text
$ npx vitest run tests/execution.routes.test.ts
 ✓ tests/execution.routes.test.ts (13 tests) 1603ms
 Test Files  1 passed (1)
      Tests  13 passed (13)

$ npx vitest run tests/execution.db-triggers.pglite.test.ts
 ✓ tests/execution.db-triggers.pglite.test.ts (15 tests) 211208ms
 Test Files  1 passed (1)
      Tests  15 passed (15)

$ npx tsc --noEmit
(exit code 0, no diagnostics)
```

Coverage highlights: full happy path (task → execution → DRAFT version → evidence rows →
verification `passed` 3/5 → submit → human acceptance, ledger order pinned); wrong-page
hallucination (`PAGE_OUT_OF_RANGE`, completeness 2/5); agent reviewer 403 BEFORE the store
(0 store calls); Fireworks 500 ×3 attempts → recorded `failed` execution with
`FIREWORKS_HTTP_RETRYABLE`, no artifact version, same-key replay without new provider calls;
idempotent replay; mandate/state/404/422/409/501 guard rails; DB-level trigger proof for
agent-reviewer rejection, immutability (content, draft-transition, delete, append-only
ledger), submission guards (`submitted_at`, unique version number) and the failed-execution
shape (`finished_at` + error class).

**Route-level `lib/store/types.ts` additions needed beyond the landed `ExecutionStore`
surface: none.** The one foreseeable additive addition is `submitArtifactVersion` when the
`artifact.submit` route is built (today only the test harness stands in for it); it belongs
to that route's owner.
