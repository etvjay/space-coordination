/**
 * Orchestration that binds the Phase-1 modules (lib/fireworks, lib/agents, lib/checks) to the
 * store's execution surface (lib/store/types.ts `ExecutionStore`) per
 * docs/implementation/04 §6, 12 and 17.
 *
 * Three flows live here; the route handlers in lib/api/execution-handlers.ts only do HTTP:
 *   1. runDueDiligenceExecution — inline Due Diligence execution: load task + mandate +
 *      authorized documents from the store, build the prompt, call Fireworks with an
 *      idempotency key inside the 60 s budget, persist the execution record + DRAFT artifact
 *      version + candidate evidence rows, emit events. On any Fireworks/output failure the
 *      execution record persists status=failed with the error class — never silently swallowed.
 *   2. runDeterministicVerification — run the lib/checks set against the stored evidence +
 *      extracted page text and persist a verification_run. Verification NEVER sets acceptance;
 *      it only records check outcomes (product-definitions §6: coverage vs validation vs
 *      acceptance are three different levels).
 *   3. recordAcceptanceDecision — record a human acceptance decision on a submitted version.
 *      The HTTP layer rejects agent principals BEFORE this code (and before the database
 *      trigger does); this function re-checks the version state it can see.
 *
 * Inline execution disclosure: the demo path runs the Fireworks call directly inside the route
 * handler with the client's ≤60 s total budget and an idempotency-keyed command. There is NO
 * queue (QStash) in the demo; QStash dispatch is the documented production path
 * (docs/implementation/17 §6). The 60 s ceiling of serverless request handling is a known,
 * disclosed limit of the inline path.
 */

import { createHash } from "node:crypto";
import {
  runDueDiligenceAnalysis,
  DueDiligenceOutputError,
  type DueDiligenceCriterion,
  type DueDiligenceDraftArtifact,
  type DueDiligencePage,
} from "../agents/due-diligence.ts";
import {
  evaluateEvidenceSet,
  type EvidenceCandidate,
  type EvidenceSetEvaluation,
  type PageText,
  type RubricCriterion,
} from "../checks/index.ts";
import { FireworksError, type FireworksClient } from "../fireworks/client.ts";
import type { ExecutionRuntime } from "../runtime/types.ts";
import {
  assessDocumentFreshness,
  checkDocumentBytesIntegrity,
  checkPageTextIntegrity,
  type DocumentBytesIntegrity,
  type FreshnessAssessment,
  type PageTextIntegrity,
} from "../checks/integrity.ts";
import type { DocumentStorage } from "../storage/index.ts";
import { StoreError } from "../store/types.ts";
import type {
  AcceptanceDecisionRecord,
  AcceptanceDecisionValue,
  ArtifactVersionRecord,
  CommandContext,
  DomainEventRecord,
  EvidenceRecord,
  EvidenceRowInput,
  ExecutionRecord,
  ExecutionStore,
  TaskCriterion,
  VerificationRunRecord,
  VerificationRunResult,
} from "../store/types.ts";

/** Identifies the deterministic check set from docs/implementation/17 §3. */
export const CHECK_SET_ID = "spacecoord-deterministic-evidence-checks";
export const CHECK_SET_REVISION = "v1";
export const EXECUTION_PROVIDER = "fireworks";
export const EXECUTION_MODE_INLINE = "inline" as const;

/** Stated in every verification response: verification records outcomes, never acceptance. */
export const VERIFICATION_NOTE =
  "Verification records deterministic check outcomes only (structural evidence validation and coverage). It never sets, implies or records acceptance; acceptance is a separate human-owned decision on a submitted version.";

/** Capability the execution route requires (docs/implementation/03 §6). */
export const TASK_EXECUTE_CAPABILITY = "task.execute";

function nowIso(): string {
  return new Date().toISOString();
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function readStringArray(
  scope: Record<string, unknown>,
  key: string,
): string[] | null {
  const value = scope[key];
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return null;
  const ids = value.filter((item): item is string => typeof item === "string");
  return ids.length === value.length ? ids : null;
}

// ---------------------------------------------------------------------------
// 1. Inline Due Diligence execution
// ---------------------------------------------------------------------------

export interface RunExecutionDeps {
  store: ExecutionStore;
  client: FireworksClient;
  /**
   * Runtime adapter that owns `client`. When omitted the execution is recorded as the
   * default Fireworks Nexus runtime (keeps unit tests that pass a bare client working).
   */
  runtime?: ExecutionRuntime;
  goalId: string;
  sourceSpaceId: string;
  taskId: string;
  ctx: CommandContext;
  /** Injectable clock (ms epoch) so tests measure duration deterministically. */
  now?: () => number;
  /**
   * When set, createExecution enforces the public demo-run invariants atomically inside its
   * transaction (one running execution per task, N runs per window per goal). The handler's
   * preconditions are only a fast-fail; this is the race-safe enforcement.
   */
  demoRunBudget?: { limit: number; window_hours: number };
}

export interface ExecutionCompletedOutcome {
  kind: "completed";
  execution: ExecutionRecord;
  artifact_version: ArtifactVersionRecord;
  evidence: EvidenceRecord[];
  draft_artifact: DueDiligenceDraftArtifact;
  events: DomainEventRecord[];
}

export interface ExecutionFailedOutcome {
  kind: "failed";
  execution: ExecutionRecord;
  error: { code: string; message: string };
  events: DomainEventRecord[];
}

export type ExecutionOutcome = ExecutionCompletedOutcome | ExecutionFailedOutcome;

/** Stable error class for failures the orchestrator cannot attribute to a typed error. */
export const EXECUTION_UNEXPECTED_ERROR = "EXECUTION_UNEXPECTED_ERROR";

export async function runDueDiligenceExecution(
  deps: RunExecutionDeps,
): Promise<ExecutionOutcome> {
  const { store, client, ctx } = deps;

  const task = await store.getTask(deps.goalId, deps.sourceSpaceId, deps.taskId);
  if (!task) {
    throw new StoreError("TASK_NOT_FOUND", "Task not found or not visible in this Goal Space / Source Space.", 404, {
      goal_id: deps.goalId,
      source_space_id: deps.sourceSpaceId,
      task_id: deps.taskId,
    });
  }
  if (task.status !== "ready" && task.status !== "in_progress") {
    throw new StoreError(
      "TASK_NOT_EXECUTABLE",
      `Task status "${task.status}" cannot be executed; only ready or in_progress tasks can run.`,
      422,
      { task_id: task.id, status: task.status },
    );
  }

  if (!task.mandate_id) {
    throw new StoreError(
      "TASK_HAS_NO_MANDATE",
      "Task has no mandate; agent execution requires an active mandate scoped to the task's Source Space.",
      422,
      { task_id: task.id },
    );
  }
  const runtime = deps.runtime ?? {
    id: "fireworks-nexus",
    provider: EXECUTION_PROVIDER,
  };
  const runtimeId = runtime.id;
  const mandate = await store.getMandate(task.mandate_id);
  if (!mandate) {
    throw new StoreError("MANDATE_NOT_FOUND", "Mandate not found or not visible.", 404, {
      mandate_id: task.mandate_id,
    });
  }
  if (mandate.status !== "active") {
    throw new StoreError(
      "MANDATE_NOT_ACTIVE",
      `Mandate status is "${mandate.status}"; execution requires an active mandate.`,
      422,
      { mandate_id: mandate.id, status: mandate.status },
    );
  }
  if (mandate.expires_at !== null && Date.parse(mandate.expires_at) <= Date.now()) {
    throw new StoreError(
      "MANDATE_NOT_ACTIVE",
      "Mandate has expired; execution requires an active mandate.",
      422,
      { mandate_id: mandate.id, expires_at: mandate.expires_at },
    );
  }
  if (mandate.source_space_id !== deps.sourceSpaceId) {
    throw new StoreError(
      "MANDATE_SCOPE_DENIED",
      "Mandate is scoped to a different Source Space than the task.",
      422,
      { mandate_id: mandate.id, mandate_source_space_id: mandate.source_space_id, task_source_space_id: deps.sourceSpaceId },
    );
  }
  if (mandate.denied_operations.includes(TASK_EXECUTE_CAPABILITY)) {
    throw new StoreError(
      "MANDATE_SCOPE_DENIED",
      `Mandate explicitly denies operation "${TASK_EXECUTE_CAPABILITY}".`,
      422,
      { mandate_id: mandate.id, operation: TASK_EXECUTE_CAPABILITY },
    );
  }
  if (mandate.allowed_operations.length > 0 && !mandate.allowed_operations.includes(TASK_EXECUTE_CAPABILITY)) {
    throw new StoreError(
      "MANDATE_SCOPE_DENIED",
      `Mandate does not allow operation "${TASK_EXECUTE_CAPABILITY}".`,
      422,
      { mandate_id: mandate.id, operation: TASK_EXECUTE_CAPABILITY, allowed_operations: mandate.allowed_operations },
    );
  }
  if (mandate.allowed_models.length > 0 && !mandate.allowed_models.includes(client.model)) {
    throw new StoreError(
      "MANDATE_SCOPE_DENIED",
      `Requested model "${client.model}" is not in the mandate's allowed_models list.`,
      422,
      { mandate_id: mandate.id, model: client.model, allowed_models: mandate.allowed_models },
    );
  }
  // Cross-runtime federation: a mandate may pin its agent to specific runtime adapters via
  // scope_json.allowed_runtimes (e.g. ["fireworks-nexus"]). Absent or empty means any runtime
  // this deployment has configured.
  const allowedRuntimes = Array.isArray(mandate.scope_json.allowed_runtimes)
    ? mandate.scope_json.allowed_runtimes.filter((value): value is string => typeof value === "string")
    : [];
  if (allowedRuntimes.length > 0 && !allowedRuntimes.includes(runtimeId)) {
    throw new StoreError(
      "MANDATE_SCOPE_DENIED",
      `Runtime "${runtimeId}" is not in the mandate's allowed_runtimes list.`,
      422,
      { mandate_id: mandate.id, runtime_id: runtimeId, allowed_runtimes: allowedRuntimes },
    );
  }

  const goal = await store.getGoal(deps.goalId);
  if (!goal) {
    throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
      goal_id: deps.goalId,
    });
  }

  // Rubric: the task's acceptance criteria, falling back to the goal's frozen
  // definition_of_done (criteria_revision) when the task carries none.
  const rubric: TaskCriterion[] =
    task.acceptance_criteria.length > 0
      ? task.acceptance_criteria
      : goal.definition_of_done.map((criterion) => ({
          id: criterion.id,
          title: criterion.title,
          mandatory: criterion.mandatory,
        }));
  if (rubric.length === 0) {
    throw new StoreError(
      "TASK_RUBRIC_EMPTY",
      "Cannot execute due diligence with an empty rubric (task acceptance_criteria and goal definition_of_done are both empty).",
      422,
      { task_id: task.id, goal_id: goal.id },
    );
  }

  // Authorized input documents: goal documents with completed extraction; further restricted
  // by the mandate's scope_json.authorized_document_ids when present (doc 04 §6 step 2).
  const goalDocuments = await store.listDocuments(deps.goalId);
  const authorizedByScope = readStringArray(mandate.scope_json, "authorized_document_ids");
  if (authorizedByScope !== null) {
    const known = new Set(goalDocuments.map((doc) => doc.id));
    for (const documentId of authorizedByScope) {
      if (!known.has(documentId)) {
        throw new StoreError(
          "MANDATE_SCOPE_DENIED",
          "Mandate authorizes a document that is not part of this Goal Space.",
          422,
          { mandate_id: mandate.id, document_id: documentId },
        );
      }
    }
  }
  let authorizedDocuments = goalDocuments.filter(
    (doc) => doc.extraction_status === "completed" && doc.page_count > 0,
  );
  if (authorizedByScope !== null) {
    const scope = new Set(authorizedByScope);
    authorizedDocuments = authorizedDocuments.filter((doc) => scope.has(doc.id));
  }

  const pages: DueDiligencePage[] = [];
  for (const document of authorizedDocuments) {
    const documentPages = await store.getDocumentPages(document.id);
    for (const page of documentPages) {
      pages.push({
        document_id: page.document_id,
        document_title: document.original_filename,
        page_number: page.page_number,
        text: page.extracted_text,
      });
    }
  }

  const scopeSummary =
    typeof mandate.scope_json.summary === "string" && mandate.scope_json.summary.trim() !== ""
      ? mandate.scope_json.summary
      : null;
  const mandateSummary =
    scopeSummary ??
    `Agent principal ${mandate.subject_principal_id} acting for Source Space ${mandate.source_space_id}. Allowed operations: ${
      mandate.allowed_operations.length > 0 ? mandate.allowed_operations.join(", ") : "not restricted by list"
    }. Denied operations: ${mandate.denied_operations.length > 0 ? mandate.denied_operations.join(", ") : "none listed"}.`;

  const criteria: DueDiligenceCriterion[] = rubric.map((criterion) => ({
    id: criterion.id,
    title: criterion.title,
    description: criterion.description ?? criterion.title,
    required: criterion.mandatory !== false,
  }));

  const created = await store.createExecution(
    {
      task_id: task.id,
      mandate_id: mandate.id,
      agent_principal_id: mandate.subject_principal_id,
      provider: runtime.provider,
      model: client.model,
      runtime_id: runtime.id,
      execution_mode: EXECUTION_MODE_INLINE,
      ...(deps.demoRunBudget ? { demo_run_budget: deps.demoRunBudget } : {}),
    },
    ctx,
  );

  // DB-level idempotency replay (same key already created this execution on an earlier
  // process): never re-issue the provider call for a replayed execution — that would bill
  // a second generation. Surface the honest 409 so the caller re-reads the existing run.
  if (created.replayed) {
    throw new StoreError(
      "IDEMPOTENCY_KEY_REUSED",
      "This Idempotency-Key already created an execution for this task; the original run is not re-executed.",
      409,
      { execution_id: created.data.id, task_id: task.id },
    );
  }

  const wallStart = (deps.now ?? Date.now)();
  try {
    const result = await runDueDiligenceAnalysis({
      client,
      input: {
        task_objective:
          task.description.trim() !== "" ? `${task.title} — ${task.description}` : task.title,
        mandate_summary: mandateSummary,
        criteria,
        pages,
      },
      options: {
        // One provider idempotency key per execution row: identical across transport retries,
        // distinct per repair attempt (suffixed by the agent module).
        idempotencyKey: `spacecoord-exec-${created.data.id}`,
        created_at: created.data.created_at,
      },
    });
    const durationMs = Math.max(0, Math.round((deps.now ?? Date.now)() - wallStart));

    const evidenceRows: EvidenceRowInput[] = [];
    for (const criterionResult of result.output.criteria_results) {
      for (const reference of criterionResult.evidence) {
        evidenceRows.push({
          criterion_id: criterionResult.criterion_id,
          evidence_type: "document_quote",
          document_id: reference.document_id,
          page_number: reference.page_number,
          quote_text: reference.quote_text,
          ...(reference.locator !== undefined ? { locator: reference.locator } : {}),
        });
      }
    }
    const seenRefs = new Set<string>();
    const sourceRefs = evidenceRows
      .filter((row) => {
        const key = `${row.document_id}:${row.page_number}`;
        if (seenRefs.has(key)) return false;
        seenRefs.add(key);
        return true;
      })
      .map((row) => ({
        document_id: row.document_id,
        page_number: row.page_number,
        ...(row.locator !== undefined ? { locator: row.locator } : {}),
      }));

    const draftContent = result.draft_artifact as unknown as Record<string, unknown>;
    const completion = await store.completeExecutionWithDraftVersion(
      created.data.id,
      {
        provider_request_id: result.draft_artifact.provenance.provider_request_id,
        served_model: result.draft_artifact.provenance.served_model,
        finish_reason: result.draft_artifact.provenance.finish_reason,
        input_tokens: result.draft_artifact.provenance.usage.promptTokens,
        output_tokens: result.draft_artifact.provenance.usage.completionTokens,
        cost_usd: result.draft_artifact.provenance.usage.costUsd,
        duration_ms: durationMs,
        artifact: {
          name: `Due diligence findings — ${task.title}`,
          artifact_type: "due_diligence_findings",
          content_type: "application/json",
          content_sha256: sha256Hex(JSON.stringify(draftContent)),
          content: draftContent,
          source_refs: sourceRefs,
        },
        evidence: evidenceRows,
      },
      ctx,
    );

    return {
      kind: "completed",
      execution: completion.data.execution,
      artifact_version: completion.data.artifact_version,
      evidence: completion.data.evidence,
      draft_artifact: result.draft_artifact,
      events: [...created.events, ...completion.events],
    };
  } catch (error) {
    const durationMs = Math.max(0, Math.round((deps.now ?? Date.now)() - wallStart));
    const code =
      error instanceof FireworksError
        ? error.code
        : error instanceof DueDiligenceOutputError
          ? error.code
          : EXECUTION_UNEXPECTED_ERROR;
    // Safe message only: FireworksError/DueDiligenceOutputError messages never contain the API
    // key, the prompt or the full provider body (lib/fireworks, lib/agents).
    const message = error instanceof Error ? error.message : "Unexpected execution error";
    const failed = await store.failExecution(
      created.data.id,
      { error_code: code, error_message_safe: message, duration_ms: durationMs },
      ctx,
    );
    return {
      kind: "failed",
      execution: failed.data,
      error: { code, message },
      events: [...created.events, ...failed.events],
    };
  }
}

// ---------------------------------------------------------------------------
// 2. Deterministic verification
// ---------------------------------------------------------------------------

export interface VerificationDeps {
  store: ExecutionStore;
  artifactVersionId: string;
  ctx: CommandContext;
  /** Injectable ISO clock so started_at/completed_at are deterministic in tests. */
  now?: () => string;
  /**
   * Document storage, when available: the verification re-hashes the stored bytes of every
   * cited document and compares against the sha256 recorded at upload. Omitted in unit tests
   * and mock mode, where the check reports DOCUMENT_BYTES_UNAVAILABLE instead of passing.
   */
  storage?: DocumentStorage | null;
}

export interface VerificationOutcome {
  verification_run: VerificationRunRecord;
  evaluation: EvidenceSetEvaluation;
  result: VerificationRunResult;
  /** Always present in responses: verification never sets acceptance. */
  note: string;
  events: DomainEventRecord[];
}

export const VERIFICATION_INCONCLUSIVE_CODE = "NO_EVIDENCE_CANDIDATES";

export async function runDeterministicVerification(
  deps: VerificationDeps,
): Promise<VerificationOutcome> {
  const context = await deps.store.getArtifactVersionContext(deps.artifactVersionId);
  if (!context) {
    throw new StoreError(
      "ARTIFACT_VERSION_NOT_FOUND",
      "Artifact version not found or not visible.",
      404,
      { artifact_version_id: deps.artifactVersionId },
    );
  }

  const startedAt = (deps.now ?? nowIso)();

  const citedDocumentIds = [
    ...new Set(
      context.evidence
        .map((row) => row.document_id)
        .filter((id): id is string => id !== null),
    ),
  ];
  const pages: PageText[] = [];
  const pageIntegrity: PageTextIntegrity[] = [];
  for (const documentId of citedDocumentIds) {
    const documentPages = await deps.store.getDocumentPages(documentId);
    for (const page of documentPages) {
      pages.push({
        document_id: page.document_id,
        page_number: page.page_number,
        text: page.extracted_text,
      });
      pageIntegrity.push(
        checkPageTextIntegrity({
          document_id: page.document_id,
          page_number: page.page_number,
          text: page.extracted_text,
          recorded_sha256: page.text_sha256,
        }),
      );
    }
  }

  // Integrity of the stored file (bytes re-hashed against the upload sha256) and freshness of
  // each cited document, both computed for the documents this version actually cites.
  const citedDocuments = context.goal_documents.filter((doc) => citedDocumentIds.includes(doc.id));
  const bytesIntegrity: DocumentBytesIntegrity[] = [];
  for (const doc of citedDocuments) {
    let bytes: Uint8Array | null = null;
    if (deps.storage) {
      try {
        bytes = await deps.storage.get(doc.storage_key);
      } catch {
        bytes = null;
      }
    }
    bytesIntegrity.push(
      checkDocumentBytesIntegrity({
        document_id: doc.id,
        recorded_sha256: doc.content_sha256,
        bytes,
      }),
    );
  }
  const freshness: FreshnessAssessment[] = citedDocuments.map((doc) =>
    assessDocumentFreshness({
      document_id: doc.id,
      document_date: doc.document_date,
      at: startedAt,
    }),
  );
  const integrityFailed =
    pageIntegrity.some((p) => p.status === "mismatch") ||
    bytesIntegrity.some((b) => b.status === "mismatch");

  // Verification rubric is the goal's frozen definition_of_done (criteria_revision): the same
  // rubric acceptance decisions reference, so coverage numbers are comparable across runs.
  const rubric: RubricCriterion[] = context.goal.definition_of_done.map((criterion) => ({
    id: criterion.id,
    title: criterion.title,
    required: criterion.mandatory,
  }));

  const candidates: EvidenceCandidate[] = context.evidence.map((row) => ({
    criterion_id: row.criterion_id,
    // Non-document_quote rows are passed through so the deterministic validator rejects them
    // with EVIDENCE_TYPE_UNSUPPORTED instead of being silently dropped (lib/checks evidence.ts).
    evidence_type: row.evidence_type as "document_quote",
    document_id: row.document_id ?? "",
    page_number: row.page_number ?? 0,
    quote_text: row.quote_text ?? "",
    ...(row.locator !== null ? { locator: row.locator } : {}),
  }));

  const evaluation = evaluateEvidenceSet({
    artifact_version_id: context.version.id,
    existing_artifact_version_ids: [context.version.id],
    rubric,
    pages,
    authorized_document_ids: context.goal_documents.map((doc) => doc.id),
    candidates,
    computed_at: startedAt,
  });

  let result: VerificationRunResult;
  if (!evaluation.version_check.passed) {
    result = "error";
  } else if (integrityFailed) {
    // The stored evidence changed after upload/extraction: nothing built on it can pass.
    result = "failed";
  } else if (candidates.length === 0) {
    result = "inconclusive";
  } else if (evaluation.results.every((candidate) => candidate.valid)) {
    result = "passed";
  } else {
    result = "failed";
  }

  const findings: unknown[] = [
    ...evaluation.results.map((candidate) => ({
      candidate_index: candidate.candidate_index,
      criterion_id: candidate.criterion_id,
      valid: candidate.valid,
      failed_checks: candidate.failed_checks,
      checks: candidate.checks,
    })),
    evaluation.completeness,
  ];
  findings.push({
    code: "EVIDENCE_INTEGRITY",
    integrity_failed: integrityFailed,
    page_text: pageIntegrity.map((p) => ({
      document_id: p.document_id,
      page_number: p.page_number,
      status: p.status,
      recorded_sha256: p.recorded_sha256,
      computed_sha256: p.computed_sha256,
    })),
    document_bytes: bytesIntegrity.map((b) => ({
      document_id: b.document_id,
      status: b.status,
      recorded_sha256: b.recorded_sha256,
      computed_sha256: b.computed_sha256,
    })),
    freshness: freshness.map((f) => ({
      document_id: f.document_id,
      document_date: f.document_date,
      age_days: f.age_days,
      threshold_days: f.threshold_days,
      status: f.status,
    })),
    note:
      "Integrity re-hashes the stored page text against the hash recorded at extraction and, when storage is available, re-hashes the stored file against the sha256 recorded at upload. Freshness compares each cited document's recorded document_date with verification time. Neither proves the document is authentic beyond those hashes, and neither proves a quote supports the criterion it is attached to.",
  });
  if (candidates.length === 0) {
    findings.push({
      code: VERIFICATION_INCONCLUSIVE_CODE,
      message:
        "The artifact version has no evidence rows; the check set ran with zero candidates and completeness is 0 over the required rubric.",
    });
  }

  const completedAt = (deps.now ?? nowIso)();
  const recorded = await deps.store.recordVerificationRun(
    context.version.id,
    {
      check_set_id: CHECK_SET_ID,
      check_set_revision: CHECK_SET_REVISION,
      result,
      findings,
      started_at: startedAt,
      completed_at: completedAt >= startedAt ? completedAt : startedAt,
    },
    deps.ctx,
  );

  return {
    verification_run: recorded.data,
    evaluation,
    result,
    note: VERIFICATION_NOTE,
    events: recorded.events,
  };
}

// ---------------------------------------------------------------------------
// 3. Acceptance decision
// ---------------------------------------------------------------------------

export interface AcceptanceDeps {
  store: ExecutionStore;
  artifactVersionId: string;
  decision: AcceptanceDecisionValue;
  reason: string;
  verificationRunId?: string;
  ctx: CommandContext;
}

export interface AcceptanceOutcome {
  acceptance: AcceptanceDecisionRecord;
  artifact_version: ArtifactVersionRecord;
  events: DomainEventRecord[];
}

export async function recordAcceptanceDecision(
  deps: AcceptanceDeps,
): Promise<AcceptanceOutcome> {
  const context = await deps.store.getArtifactVersionContext(deps.artifactVersionId);
  if (!context) {
    throw new StoreError(
      "ARTIFACT_VERSION_NOT_FOUND",
      "Artifact version not found or not visible.",
      404,
      { artifact_version_id: deps.artifactVersionId },
    );
  }
  // Mirror of the migration-001 acceptance_decision_guard trigger; the route already rejected
  // agent principals, and the store enforces the same rules again transactionally.
  if (context.version.status !== "submitted" && context.version.status !== "under_review") {
    throw new StoreError(
      "ARTIFACT_VERSION_STATE_INVALID",
      `Acceptance requires a submitted or under_review artifact version (current: ${context.version.status}).`,
      409,
      { artifact_version_id: context.version.id, current_status: context.version.status },
    );
  }

  const recorded = await deps.store.recordAcceptance(
    deps.artifactVersionId,
    {
      decision: deps.decision,
      reason: deps.reason,
      ...(deps.verificationRunId !== undefined
        ? { verification_run_id: deps.verificationRunId }
        : {}),
    },
    deps.ctx,
  );
  return {
    acceptance: recorded.data.acceptance,
    artifact_version: recorded.data.artifact_version,
    events: recorded.events,
  };
}
