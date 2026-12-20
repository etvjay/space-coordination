/**
 * Test-only in-memory implementation of the ExecutionStore surface
 * (lib/store/types.ts, Phase 2 PILOT additions) layered on the reference mock store.
 *
 * Base commands (goals, source spaces, coordination requests, documents) are delegated to
 * lib/store/mock-store.ts — the reference semantics — via an object spread. The execution
 * surface (tasks, mandates, executions, artifacts/versions, evidence, verification runs,
 * acceptance decisions) is implemented here, mirroring the migration-001 rules that matter
 * to these flows:
 *   - executions require task + mandate in the same Source Space; finished statuses set finished_at;
 *   - artifact_versions: unique (artifact_id, version_number), draft → submitted sets submitted_at;
 *   - acceptance_decisions: version submitted/under_review, verification run belongs to the same
 *     version, reviewer is never an agent principal (the ROUTE enforces this first; the store
 *     mirrors the DB trigger as defence in depth);
 *   - verification_runs: completed_at >= started_at.
 *
 * KNOWN, DELIBERATE DIVERGENCE from migration 001 (documented in docs/implementation/17 §9):
 * the migration's `evidence_document_page_fk` requires (document_id, page_number) to exist in
 * document_pages at INSERT time. This harness deliberately does NOT enforce that FK so that
 * candidate evidence rows proposed by the model can be stored unvalidated and then RECORDED AS
 * FAILING (e.g. PAGE_OUT_OF_RANGE) by the verification run — the demo's failure path. The live
 * store must reconcile this (validate-before-insert, recording rejected candidates, or a
 * migration 002); the Captain owns that decision.
 *
 * Seeding: tasks and mandates have no routes yet (other seats own task.create / mandate.issue),
 * so the harness exposes seedTask/seedMandate. submitArtifactVersion stands in for the future
 * artifact.submit route: it advances a draft version to submitted exactly as that route will.
 */

import { mockStore } from "../../lib/store/mock-store.ts";
import { StoreError } from "../../lib/store/types.ts";
import type {
  AcceptanceDecisionInput,
  AcceptanceDecisionRecord,
  ArtifactRecord,
  ArtifactVersionContext,
  ArtifactVersionRecord,
  ArtifactVersionSourceRef,
  CommandContext,
  CommandResult,
  CreateExecutionInput,
  DomainEventRecord,
  EventPage,
  EvidenceRecord,
  EvidenceRowInput,
  ExecutionCommandResult,
  ExecutionCompletionInput,
  ExecutionFailureInput,
  ExecutionRecord,
  ExecutionStore,
  MandateRecord,
  TaskCriterion,
  TaskRecord,
  TaskStatus,
  VerificationRunInput,
  VerificationRunRecord,
} from "../../lib/store/types.ts";

/** Own-ledger sequence numbers start far above the mock store's, so merged ordering is stable. */
const OWN_EVENT_SEQ_BASE = 1_000_000;

export interface SeedMandateInput {
  goal_id: string;
  source_space_id: string;
  subject_principal_id: string;
  issued_by_principal_id?: string;
  allowed_operations?: string[];
  denied_operations?: string[];
  allowed_models?: string[];
  scope_json?: Record<string, unknown>;
  status?: "active" | "revoked" | "expired";
  expires_at?: string | null;
}

export interface SeedTaskInput {
  goal_id: string;
  source_space_id: string;
  title: string;
  description?: string;
  mandate_id?: string | null;
  acceptance_criteria?: TaskCriterion[];
  status?: TaskStatus;
  created_by_principal_id?: string;
}

export interface ExecutionTestStore extends ExecutionStore {
  /**
   * Harness-only: stands in for the future artifact.submit route (draft → submitted).
   * Return shape aligned with the frozen SpaceCoordStore contract (CommandResult: data +
   * primary event) and keeps the harness's full events array for assertions.
   */
  submitArtifactVersion(
    artifactVersionId: string,
    ctx: CommandContext,
  ): Promise<CommandResult<ArtifactVersionRecord> & { events: DomainEventRecord[] }>;
  seedTask(input: SeedTaskInput): TaskRecord;
  seedMandate(input: SeedMandateInput): MandateRecord;
  /** The stored draft artifact content of a version (harness-internal storage). */
  getStoredVersionContent(artifactVersionId: string): Record<string, unknown> | null;
  /** Every event this harness's own ledger emitted (not the delegated mock store's). */
  ownEvents(): DomainEventRecord[];
  /** Look up an acceptance decision by id. */
  getAcceptanceDecision(decisionId: string): AcceptanceDecisionRecord | null;
}

interface HarnessState {
  tasks: Map<string, TaskRecord>;
  mandates: Map<string, MandateRecord>;
  executions: Map<string, ExecutionRecord>;
  artifacts: Map<string, ArtifactRecord>;
  versions: Map<string, ArtifactVersionRecord>;
  versionContents: Map<string, Record<string, unknown>>;
  evidence: EvidenceRecord[];
  verificationRuns: Map<string, VerificationRunRecord>;
  acceptanceDecisions: Map<string, AcceptanceDecisionRecord>;
  ownEvents: DomainEventRecord[];
  ownSeq: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function createExecutionTestStore(): ExecutionTestStore {
  const state: HarnessState = {
    tasks: new Map(),
    mandates: new Map(),
    executions: new Map(),
    artifacts: new Map(),
    versions: new Map(),
    versionContents: new Map(),
    evidence: [],
    verificationRuns: new Map(),
    acceptanceDecisions: new Map(),
    ownEvents: [],
    ownSeq: OWN_EVENT_SEQ_BASE,
  };

  function emit(input: {
    ctx: CommandContext;
    goalId: string;
    sourceSpaceId?: string | null;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    data: Record<string, unknown>;
  }): DomainEventRecord {
    const timestamp = nowIso();
    state.ownSeq += 1;
    const event: DomainEventRecord = {
      event_id: crypto.randomUUID(),
      event_seq: state.ownSeq,
      schema_version: "1.0",
      organization_id: input.ctx.organizationId,
      goal_id: input.goalId,
      source_space_id: input.sourceSpaceId ?? null,
      target_space_id: null,
      actor_principal_id: input.ctx.principalId,
      actor_type: "human",
      event_type: input.eventType,
      aggregate_type: input.aggregateType,
      aggregate_id: input.aggregateId,
      trace_id: input.ctx.traceId,
      correlation_id: null,
      causation_id: null,
      idempotency_key: input.ctx.idempotencyKey,
      visibility: "goal_participants",
      data: { ...input.data, simulated: true },
      occurred_at: timestamp,
      recorded_at: timestamp,
      simulated: true,
    };
    state.ownEvents.push(event);
    return clone(event);
  }

  const store: ExecutionTestStore = {
    // Delegated base commands (reference mock semantics, shared global state).
    ...mockStore,

    async getTask(goalId, sourceSpaceId, taskId): Promise<TaskRecord | null> {
      const task = state.tasks.get(taskId);
      if (!task) return null;
      if (task.goal_id !== goalId || task.source_space_id !== sourceSpaceId) return null;
      return clone(task);
    },

    async getMandate(mandateId): Promise<MandateRecord | null> {
      const mandate = state.mandates.get(mandateId);
      return mandate ? clone(mandate) : null;
    },

    async createExecution(
      input: CreateExecutionInput,
      ctx: CommandContext,
    ): Promise<ExecutionCommandResult<ExecutionRecord>> {
      const task = state.tasks.get(input.task_id);
      if (!task) {
        throw new StoreError("TASK_NOT_FOUND", "Task not found or not visible.", 404, {
          task_id: input.task_id,
        });
      }
      const mandate = state.mandates.get(input.mandate_id);
      if (!mandate) {
        throw new StoreError("MANDATE_NOT_FOUND", "Mandate not found or not visible.", 404, {
          mandate_id: input.mandate_id,
        });
      }
      // Mirrors executions_space_goal_fk / executions_mandate_space_fk.
      if (mandate.source_space_id !== task.source_space_id) {
        throw new StoreError(
          "MANDATE_SCOPE_DENIED",
          "Mandate is scoped to a different Source Space than the task.",
          422,
          { mandate_id: mandate.id, task_id: task.id },
        );
      }
      const timestamp = nowIso();
      const execution: ExecutionRecord = {
        id: crypto.randomUUID(),
        organization_id: task.organization_id,
        goal_id: task.goal_id,
        source_space_id: task.source_space_id,
        task_id: task.id,
        principal_id: input.agent_principal_id,
        mandate_id: mandate.id,
        runtime_id: input.runtime_id ?? "fireworks-nexus",
        provider: input.provider,
        model: input.model,
        status: "running",
        execution_mode: input.execution_mode,
        trace_id: ctx.traceId,
        provider_request_id: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        duration_ms: null,
        error_code: null,
        error_message_safe: null,
        started_at: timestamp,
        finished_at: null,
        created_at: timestamp,
        simulated: true,
      };
      state.executions.set(execution.id, execution);
      const created = emit({
        ctx,
        goalId: execution.goal_id,
        sourceSpaceId: execution.source_space_id,
        eventType: "execution.created",
        aggregateType: "execution",
        aggregateId: execution.id,
        data: {
          execution_id: execution.id,
          task_id: execution.task_id,
          mandate_id: execution.mandate_id,
          agent_principal_id: execution.principal_id,
          provider: execution.provider,
          model: execution.model,
          execution_mode: execution.execution_mode,
          status: execution.status,
        },
      });
      const started = emit({
        ctx,
        goalId: execution.goal_id,
        sourceSpaceId: execution.source_space_id,
        eventType: "execution.started",
        aggregateType: "execution",
        aggregateId: execution.id,
        data: {
          execution_id: execution.id,
          started_at: execution.started_at,
          status: execution.status,
        },
      });
      return { data: clone(execution), events: [created, started] };
    },

    async completeExecutionWithDraftVersion(
      executionId,
      input: ExecutionCompletionInput,
      ctx: CommandContext,
    ) {
      const execution = state.executions.get(executionId);
      if (!execution) {
        throw new StoreError("EXECUTION_NOT_FOUND", "Execution not found or not visible.", 404, {
          execution_id: executionId,
        });
      }
      if (execution.status !== "running") {
        throw new StoreError(
          "EXECUTION_STATE_INVALID",
          `Execution status is "${execution.status}"; only a running execution can be completed.`,
          409,
          { execution_id: executionId, status: execution.status },
        );
      }
      const timestamp = nowIso();
      const events: DomainEventRecord[] = [];

      // Reuse the task's artifact of the same type; append the next version number
      // (unique (artifact_id, version_number) per migration 001).
      let artifact = [...state.artifacts.values()].find(
        (candidate) =>
          candidate.task_id === execution.task_id &&
          candidate.artifact_type === input.artifact.artifact_type,
      );
      if (!artifact) {
        artifact = {
          id: crypto.randomUUID(),
          organization_id: execution.organization_id,
          goal_id: execution.goal_id,
          source_space_id: execution.source_space_id,
          task_id: execution.task_id,
          name: input.artifact.name,
          artifact_type: input.artifact.artifact_type,
          current_version_number: 0,
          created_by_principal_id: ctx.principalId,
          created_at: timestamp,
          updated_at: timestamp,
          simulated: true,
        };
        state.artifacts.set(artifact.id, artifact);
        events.push(
          emit({
            ctx,
            goalId: artifact.goal_id,
            sourceSpaceId: artifact.source_space_id,
            eventType: "artifact.created",
            aggregateType: "artifact",
            aggregateId: artifact.id,
            data: {
              artifact_id: artifact.id,
              task_id: artifact.task_id,
              name: artifact.name,
              artifact_type: artifact.artifact_type,
            },
          }),
        );
      }
      const versionNumber = artifact.current_version_number + 1;
      const version: ArtifactVersionRecord = {
        id: crypto.randomUUID(),
        artifact_id: artifact.id,
        version_number: versionNumber,
        content_type: input.artifact.content_type,
        storage_key: `mock-memory:${artifact.id}/v${versionNumber}.json`,
        content_sha256: input.artifact.content_sha256,
        created_by_principal_id: ctx.principalId,
        execution_id: execution.id,
        status: "draft",
        source_refs: input.artifact.source_refs,
        created_at: timestamp,
        submitted_at: null,
        simulated: true,
      };
      artifact.current_version_number = versionNumber;
      artifact.updated_at = timestamp;
      state.versions.set(version.id, version);
      state.versionContents.set(version.id, clone(input.artifact.content));
      events.push(
        emit({
          ctx,
          goalId: artifact.goal_id,
          sourceSpaceId: artifact.source_space_id,
          eventType: "artifact_version.created",
          aggregateType: "artifact_version",
          aggregateId: version.id,
          data: {
            artifact_version_id: version.id,
            artifact_id: artifact.id,
            version_number: version.version_number,
            status: version.status,
            execution_id: execution.id,
            content_sha256: version.content_sha256,
            source_ref_count: version.source_refs.length,
          },
        }),
      );

      // Candidate evidence rows are stored UNVALIDATED (draft evidence_status) — the
      // verification run records which ones fail. See the divergence note at the top.
      const evidenceRows: EvidenceRecord[] = input.evidence.map((row: EvidenceRowInput) => ({
        id: crypto.randomUUID(),
        artifact_version_id: version.id,
        criterion_id: row.criterion_id,
        evidence_type: row.evidence_type,
        document_id: row.document_id,
        page_number: row.page_number,
        quote_text: row.quote_text,
        locator: row.locator ?? null,
        check_reference: null,
        created_by_principal_id: ctx.principalId,
        created_at: timestamp,
        simulated: true,
      }));
      state.evidence.push(...evidenceRows.map((row) => clone(row)));
      events.push(
        emit({
          ctx,
          goalId: artifact.goal_id,
          sourceSpaceId: artifact.source_space_id,
          eventType: "evidence.recorded",
          aggregateType: "artifact_version",
          aggregateId: version.id,
          data: {
            artifact_version_id: version.id,
            evidence_ids: evidenceRows.map((row) => row.id),
            evidence_count: evidenceRows.length,
            evidence_status: "unvalidated",
          },
        }),
      );

      execution.status = "completed";
      execution.model = input.served_model ?? execution.model;
      execution.provider_request_id = input.provider_request_id;
      execution.input_tokens = input.input_tokens;
      execution.output_tokens = input.output_tokens;
      execution.cost_usd = input.cost_usd;
      execution.duration_ms = input.duration_ms;
      execution.error_code = null;
      execution.error_message_safe = null;
      execution.finished_at = timestamp;
      events.push(
        emit({
          ctx,
          goalId: execution.goal_id,
          sourceSpaceId: execution.source_space_id,
          eventType: "execution.completed",
          aggregateType: "execution",
          aggregateId: execution.id,
          data: {
            execution_id: execution.id,
            artifact_version_id: version.id,
            provider_request_id: execution.provider_request_id,
            served_model: input.served_model,
            finish_reason: input.finish_reason,
            input_tokens: execution.input_tokens,
            output_tokens: execution.output_tokens,
            cost_usd: execution.cost_usd,
            duration_ms: execution.duration_ms,
            status: execution.status,
          },
        }),
      );
      return {
        data: {
          execution: clone(execution),
          artifact_version: clone(version),
          evidence: evidenceRows.map((row) => clone(row)),
        },
        events,
      };
    },

    async failExecution(
      executionId,
      input: ExecutionFailureInput,
      ctx: CommandContext,
    ): Promise<ExecutionCommandResult<ExecutionRecord>> {
      const execution = state.executions.get(executionId);
      if (!execution) {
        throw new StoreError("EXECUTION_NOT_FOUND", "Execution not found or not visible.", 404, {
          execution_id: executionId,
        });
      }
      if (execution.status !== "running") {
        throw new StoreError(
          "EXECUTION_STATE_INVALID",
          `Execution status is "${execution.status}"; only a running execution can fail.`,
          409,
          { execution_id: executionId, status: execution.status },
        );
      }
      const timestamp = nowIso();
      execution.status = "failed";
      execution.error_code = input.error_code;
      execution.error_message_safe = input.error_message_safe;
      execution.duration_ms = input.duration_ms;
      execution.finished_at = timestamp;
      const event = emit({
        ctx,
        goalId: execution.goal_id,
        sourceSpaceId: execution.source_space_id,
        eventType: "execution.failed",
        aggregateType: "execution",
        aggregateId: execution.id,
        data: {
          execution_id: execution.id,
          error_code: execution.error_code,
          error_message_safe: execution.error_message_safe,
          duration_ms: execution.duration_ms,
          status: execution.status,
        },
      });
      return { data: clone(execution), events: [event] };
    },

    async getArtifactVersionContext(versionId): Promise<ArtifactVersionContext | null> {
      const version = state.versions.get(versionId);
      if (!version) return null;
      const artifact = state.artifacts.get(version.artifact_id);
      if (!artifact) return null;
      const goal = await mockStore.getGoal(artifact.goal_id);
      if (!goal) return null;
      const goalDocuments = await mockStore.listDocuments(artifact.goal_id);
      return {
        version: clone(version),
        artifact: clone(artifact),
        goal: clone(goal),
        evidence: state.evidence
          .filter((row) => row.artifact_version_id === versionId)
          .map((row) => clone(row)),
        goal_documents: goalDocuments.map((doc) => clone(doc)),
      };
    },

    async recordVerificationRun(
      artifactVersionId,
      input: VerificationRunInput,
      ctx: CommandContext,
    ): Promise<ExecutionCommandResult<VerificationRunRecord>> {
      const version = state.versions.get(artifactVersionId);
      if (!version) {
        throw new StoreError(
          "ARTIFACT_VERSION_NOT_FOUND",
          "Artifact version not found or not visible.",
          404,
          { artifact_version_id: artifactVersionId },
        );
      }
      if (Date.parse(input.completed_at) < Date.parse(input.started_at)) {
        throw new StoreError(
          "VALIDATION_FAILED",
          "verification_runs requires completed_at >= started_at (migration 001).",
          422,
          { started_at: input.started_at, completed_at: input.completed_at },
        );
      }
      const timestamp = nowIso();
      const run: VerificationRunRecord = {
        id: crypto.randomUUID(),
        artifact_version_id: artifactVersionId,
        check_set_id: input.check_set_id,
        check_set_revision: input.check_set_revision,
        result: input.result,
        findings: clone(input.findings),
        started_at: input.started_at,
        completed_at: input.completed_at,
        created_by_principal_id: ctx.principalId,
        created_at: timestamp,
        simulated: true,
      };
      state.verificationRuns.set(run.id, run);
      const event = emit({
        ctx,
        goalId: (state.artifacts.get(version.artifact_id) as ArtifactRecord).goal_id,
        sourceSpaceId: (state.artifacts.get(version.artifact_id) as ArtifactRecord)
          .source_space_id,
        eventType: "verification_run.recorded",
        aggregateType: "verification_run",
        aggregateId: run.id,
        data: {
          verification_run_id: run.id,
          artifact_version_id: run.artifact_version_id,
          check_set_id: run.check_set_id,
          check_set_revision: run.check_set_revision,
          result: run.result,
          findings_count: Array.isArray(run.findings) ? run.findings.length : 0,
        },
      });
      return { data: clone(run), events: [event] };
    },

    async recordAcceptance(
      artifactVersionId,
      input: AcceptanceDecisionInput,
      ctx: CommandContext,
    ): Promise<
      ExecutionCommandResult<{
        acceptance: AcceptanceDecisionRecord;
        artifact_version: ArtifactVersionRecord;
      }>
    > {
      const version = state.versions.get(artifactVersionId);
      if (!version) {
        throw new StoreError(
          "ARTIFACT_VERSION_NOT_FOUND",
          "Artifact version not found or not visible.",
          404,
          { artifact_version_id: artifactVersionId },
        );
      }
      // Mirror of acceptance_decision_guard (migration 001): state, run ownership, reviewer type.
      if (version.status !== "submitted" && version.status !== "under_review") {
        throw new StoreError(
          "ARTIFACT_VERSION_STATE_INVALID",
          `Acceptance requires a submitted or under_review artifact version (current: ${version.status}).`,
          409,
          { artifact_version_id: version.id, current_status: version.status },
        );
      }
      if (input.verification_run_id !== undefined) {
        const run = state.verificationRuns.get(input.verification_run_id);
        if (!run || run.artifact_version_id !== version.id) {
          throw new StoreError(
            "ACCEPTANCE_VERIFICATION_MISMATCH",
            "Referenced verification run does not exist or belongs to a different artifact version.",
            422,
            {
              verification_run_id: input.verification_run_id,
              artifact_version_id: version.id,
            },
          );
        }
      }
      const artifact = state.artifacts.get(version.artifact_id) as ArtifactRecord;
      const goal = await mockStore.getGoal(artifact.goal_id);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: artifact.goal_id,
        });
      }
      const timestamp = nowIso();
      const decision: AcceptanceDecisionRecord = {
        id: crypto.randomUUID(),
        artifact_version_id: version.id,
        decision: input.decision,
        reviewer_principal_id: ctx.principalId,
        criteria_revision: goal.criteria_revision,
        reason: input.reason,
        verification_run_id: input.verification_run_id ?? null,
        created_at: timestamp,
        simulated: true,
      };
      state.acceptanceDecisions.set(decision.id, decision);
      // The decision advances the version status; only the status column changes, which the
      // migration's protect_submitted_artifact_version trigger allows.
      version.status =
        input.decision === "accepted"
          ? "accepted"
          : input.decision === "rejected"
            ? "rejected"
            : "revision_requested";
      const event = emit({
        ctx,
        goalId: artifact.goal_id,
        sourceSpaceId: artifact.source_space_id,
        eventType: "acceptance.decision.recorded",
        aggregateType: "acceptance_decision",
        aggregateId: decision.id,
        data: {
          acceptance_decision_id: decision.id,
          artifact_version_id: version.id,
          decision: decision.decision,
          reviewer_principal_id: decision.reviewer_principal_id,
          criteria_revision: decision.criteria_revision,
          verification_run_id: decision.verification_run_id,
          resulting_version_status: version.status,
        },
      });
      return {
        data: { acceptance: clone(decision), artifact_version: clone(version) },
        events: [event],
      };
    },

    async submitArtifactVersion(
      artifactVersionId: string,
      ctx: CommandContext,
    ): Promise<CommandResult<ArtifactVersionRecord> & { events: DomainEventRecord[] }> {
      const version = state.versions.get(artifactVersionId);
      if (!version) {
        throw new StoreError(
          "ARTIFACT_VERSION_NOT_FOUND",
          "Artifact version not found or not visible.",
          404,
          { artifact_version_id: artifactVersionId },
        );
      }
      if (version.status !== "draft") {
        throw new StoreError(
          "ARTIFACT_VERSION_STATE_INVALID",
          `Only a draft version can be submitted (current: ${version.status}).`,
          409,
          { artifact_version_id: version.id, current_status: version.status },
        );
      }
      const timestamp = nowIso();
      version.status = "submitted";
      version.submitted_at = timestamp;
      const artifact = state.artifacts.get(version.artifact_id) as ArtifactRecord;
      const event = emit({
        ctx,
        goalId: artifact.goal_id,
        sourceSpaceId: artifact.source_space_id,
        eventType: "artifact_version.submitted",
        aggregateType: "artifact_version",
        aggregateId: version.id,
        data: {
          artifact_version_id: version.id,
          status: version.status,
          submitted_at: version.submitted_at,
        },
      });
      return { data: clone(version), event, events: [event] };
    },

    seedTask(input: SeedTaskInput): TaskRecord {
      const timestamp = nowIso();
      const task: TaskRecord = {
        id: crypto.randomUUID(),
        organization_id: "00000000-0000-4000-8000-000000000001",
        goal_id: input.goal_id,
        source_space_id: input.source_space_id,
        title: input.title,
        description: input.description ?? "",
        assignee_principal_id: null,
        mandate_id: input.mandate_id ?? null,
        acceptance_criteria: input.acceptance_criteria ?? [],
        priority: "normal",
        status: input.status ?? "ready",
        created_by_principal_id:
          input.created_by_principal_id ?? "00000000-0000-4000-8000-000000000002",
        created_at: timestamp,
        updated_at: timestamp,
        simulated: true,
      };
      state.tasks.set(task.id, task);
      return clone(task);
    },

    seedMandate(input: SeedMandateInput): MandateRecord {
      const timestamp = nowIso();
      const mandate: MandateRecord = {
        id: crypto.randomUUID(),
        organization_id: "00000000-0000-4000-8000-000000000001",
        goal_id: input.goal_id,
        source_space_id: input.source_space_id,
        subject_principal_id: input.subject_principal_id,
        issued_by_principal_id:
          input.issued_by_principal_id ?? "00000000-0000-4000-8000-000000000002",
        scope_json: input.scope_json ?? {},
        allowed_operations: input.allowed_operations ?? [],
        denied_operations: input.denied_operations ?? [],
        allowed_models: input.allowed_models ?? [],
        allowed_tools: [],
        resource_limits: {},
        approval_gates: [],
        status: input.status ?? "active",
        issued_at: timestamp,
        expires_at: input.expires_at ?? null,
        simulated: true,
      };
      state.mandates.set(mandate.id, mandate);
      return clone(mandate);
    },

    getStoredVersionContent(artifactVersionId: string): Record<string, unknown> | null {
      const content = state.versionContents.get(artifactVersionId);
      return content ? clone(content) : null;
    },

    ownEvents(): DomainEventRecord[] {
      return state.ownEvents.map((event) => clone(event));
    },

    getAcceptanceDecision(decisionId: string): AcceptanceDecisionRecord | null {
      const decision = state.acceptanceDecisions.get(decisionId);
      return decision ? clone(decision) : null;
    },

    // listEvents merges the delegated mock-store ledger with this harness's own ledger so the
    // events route sees one ordered history.
    async listEvents(goalId: string, after: number, limit: number): Promise<EventPage> {
      const basePage = await mockStore.listEvents(goalId, 0, 500);
      const baseEvents = basePage.events.filter((event) => event.event_seq > after);
      const own = state.ownEvents.filter(
        (event) => event.goal_id === goalId && event.event_seq > after,
      );
      const merged = [...baseEvents, ...own]
        .sort((a, b) => a.event_seq - b.event_seq)
        .slice(0, limit);
      const last = merged[merged.length - 1];
      const remaining = baseEvents.length + own.length - merged.length;
      return {
        events: merged.map((event) => clone(event)),
        next_cursor: remaining > 0 && last ? last.event_seq : null,
      };
    },
  };

  return store;
}
