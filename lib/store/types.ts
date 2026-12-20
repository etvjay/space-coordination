/**
 * Storage seam for SpaceCoord.
 *
 * The route handlers in app/api/v1/** only talk to this interface. Two implementations exist:
 *   - lib/store/mock-store.ts: in-memory, clearly labelled (`simulated: true`), used whenever
 *     required live env vars are absent.
 *   - lib/store/live-store.ts: Postgres-backed implementation (`pg` Pool over DATABASE_URL),
 *     executing the same semantics inside transactions against supabase/migrations/001.
 *
 * Field names follow docs/implementation/02-domain-model-and-database.md and
 * supabase/migrations/001_initial_schema.sql so the live implementation is a drop-in.
 */

import type {
  AgentCreateInput,
  CoordinationDeclineInput,
  CoordinationRequestCreateInput,
  CoordinationRequestType,
  CoordinationRespondInput,
  DependencyCreateInput,
  DossierAssembleInput,
  GoalCreateInput,
  GoalStatus,
  MandateCreateInput,
  SourceSpaceCreateInput,
  TaskCreateInput,
  TaskTransitionInput,
} from "../validation/schemas";

export interface Criterion {
  id: string;
  title: string;
  mandatory: boolean;
}

export interface GoalRecord {
  id: string;
  organization_id: string;
  owner_principal_id: string;
  title: string;
  objective: string;
  constraints: string[];
  definition_of_done: Criterion[];
  criteria_revision: string;
  status: GoalStatus;
  created_at: string;
  updated_at: string;
  /** Always true in mock mode. */
  simulated: boolean;
}

export interface SourceSpaceRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  parent_space_id: string | null;
  name: string;
  purpose: string;
  responsibility_statement: string;
  context_policy: Record<string, unknown>;
  lifecycle_status: "draft" | "active" | "paused" | "archived";
  created_by_principal_id: string;
  created_at: string;
  updated_at: string;
  simulated: boolean;
}

/**
 * An agent principal created through the API so a self-serve owner can issue mandates to it.
 * Org-scoped row; the creation command is goal-scoped so the domain event has a Goal Space.
 */
export interface AgentPrincipalRecord {
  id: string;
  organization_id: string;
  principal_type: "agent";
  display_name: string;
  status: "active";
  created_at: string;
  simulated: boolean;
}

export type CoordinationRequestState =
  | "open"
  | "acknowledged"
  | "in_progress"
  | "resolved"
  | "declined"
  | "disputed"
  | "canceled"
  | "expired";

export interface CoordinationRequestRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  requester_space_id: string;
  target_space_id: string;
  requester_principal_id: string;
  recipient_principal_id: string | null;
  request_type: CoordinationRequestType;
  title: string;
  description: string;
  required_output: Record<string, unknown>;
  linked_objects: Record<string, unknown>;
  state: CoordinationRequestState;
  trace_id: string;
  created_at: string;
  updated_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  simulated: boolean;
}

/**
 * A response row on a coordination request (migration 001 `coordination_responses`).
 * Acknowledgements, answers and declines each record one immutable response row; the
 * request's state machine moves with them.
 */
export interface CoordinationResponseRecord {
  id: string;
  request_id: string;
  responder_principal_id: string;
  /** Response kind derived from the command that created the row. */
  response_kind: "acknowledgement" | "response" | "decline";
  response_text: string;
  artifact_version_id: string | null;
  created_at: string;
  simulated: boolean;
}

export interface DomainEventRecord {
  event_id: string;
  event_seq: number;
  schema_version: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string | null;
  target_space_id: string | null;
  actor_principal_id: string | null;
  actor_type: "human" | "agent" | "system";
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  trace_id: string;
  correlation_id: string | null;
  causation_id: string | null;
  idempotency_key: string | null;
  visibility: "goal_participants" | "involved_spaces" | "private";
  data: Record<string, unknown>;
  occurred_at: string;
  recorded_at: string;
  simulated: boolean;
}

export interface MetricView {
  /** Measurement definition from docs/product-definitions.md §6. */
  definition: string;
  /** Null when no sample exists. Never a fabricated number. */
  value_seconds: number | null;
  /** Number of measurements contributing to the value. */
  sample_size: number;
  /** Number of items the metric is measured over (required by the product definition). */
  denominator: number;
  /** ISO timestamp of the newest underlying record, or null when no data. */
  freshness: string | null;
  state: "no_data" | "measured";
}

export interface SpaceViewProjection {
  goal_id: string;
  generated_at: string;
  backend: "mock" | "supabase";
  simulated: boolean;
  note: string;
  goal: {
    id: string;
    title: string;
    status: GoalStatus;
    criteria_revision: string;
  };
  topology: {
    source_spaces: SourceSpaceRecord[];
    tasks: unknown[];
    dependencies: unknown[];
  };
  coordination: {
    requests: CoordinationRequestRecord[];
  };
  metrics: {
    acknowledgement_latency: MetricView;
    blocked_duration: MetricView;
    evidence_completeness: MetricView;
  };
  /** Highest event_seq recorded for this goal, or null when no events exist. */
  event_cursor: number | null;
  /** Live agent executions on this goal — the visible Fireworks Nexus activity feed. */
  agent_activity: SpaceViewAgentActivity;
}

/**
 * One agent execution as shown in the public activity feed. `model` is the model that
 * SERVED the call (recorded from the provider response); `requested_model` is what the app
 * asked for — always "auto": the Fireworks Nexus Auto router picks the serving model per
 * call, and the pair is the router proof shown in the UI.
 */
export interface SpaceViewExecutionSummary {
  id: string;
  task_id: string;
  task_title: string;
  provider: string;
  /** Runtime adapter that served this execution (executions.runtime_id). */
  runtime_id: string | null;
  requested_model: string;
  model: string | null;
  status: string;
  execution_mode: string | null;
  cost_usd: number | null;
  duration_ms: number | null;
  /** Draft artifact version the execution produced, when it completed. */
  artifact_version_id: string | null;
  /** Candidate evidence rows the execution recorded. */
  evidence_count: number | null;
  /** Latest deterministic verification result on that version, when one was run. */
  verification_result: "passed" | "failed" | "inconclusive" | null;
  simulated: boolean;
  created_at: string;
}

/** The agent-activity section of the Space View projection (public read). */
export interface SpaceViewAgentActivity {
  /** Most recent first, capped (20). */
  executions: SpaceViewExecutionSummary[];
  /** Sum of recorded per-execution costs, rounded to 4 decimals. */
  total_cost_usd: number;
  /** Distinct models that served executions on this goal (the router story). */
  served_models: string[];
  /** True only in live mode when the public demo-run action may be offered right now. */
  demo_run_available: boolean;
  /** Human-readable reason when demo_run_available is false (shown by the UI). */
  demo_run_note: string;
}

/** Marker title of the seeded task the public demo-run action executes. */
export const DEMO_RUN_TASK_TITLE = "Live demo — run the agent";

export interface CommandContext {
  principalId: string;
  organizationId: string;
  /** True when the caller identity is the simulated mock owner. */
  simulated: boolean;
  idempotencyKey: string;
  traceId: string;
}

export interface CommandResult<T> {
  data: T;
  event: DomainEventRecord;
}

export interface EventPage {
  events: DomainEventRecord[];
  next_cursor: number | null;
}

export type DocumentExtractionStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed"
  | "unsupported";

export type DocumentStorageBackend = "supabase" | "local_disk" | "mock_memory" | "unknown";

export interface DocumentRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string | null;
  original_filename: string;
  content_type: string;
  byte_size: number;
  /** Prefixed object key: `supabase:<bucket>/<path>`, `local-disk:<path>` or `mock-memory:<path>`. */
  storage_key: string;
  /** Derived from the storage_key prefix so the active backend is always explicit. */
  storage_backend: DocumentStorageBackend;
  content_sha256: string;
  /** Document date printed on the document (YYYY-MM-DD) when the uploader recorded it; used for freshness checks. */
  document_date: string | null;
  extraction_status: DocumentExtractionStatus;
  extraction_error: string | null;
  uploaded_by_principal_id: string;
  /** Number of document_pages rows currently stored for this document. */
  page_count: number;
  created_at: string;
  simulated: boolean;
}

export interface DocumentPageRecord {
  id: string;
  document_id: string;
  /** One-based physical page index (02 §3, 04 §5). */
  page_number: number;
  /** Matches the `document_pages.extracted_text` column in migration 001. */
  extracted_text: string;
  /** sha256 of extracted_text recorded at extraction (migration 004); null for legacy rows. */
  text_sha256: string | null;
  created_at: string;
  simulated: boolean;
}

export interface DocumentCreateInput {
  source_space_id?: string | null;
  original_filename: string;
  content_type: string;
  byte_size: number;
  storage_key: string;
  content_sha256: string;
  /** Optional document date (YYYY-MM-DD) printed on the document; used for freshness checks. */
  document_date?: string | null;
}

export interface DocumentPageInput {
  page_number: number;
  extracted_text: string;
}

export type DocumentExtractionUpdate =
  | { status: "processing" }
  | { status: "completed"; pages: DocumentPageInput[] }
  | { status: "failed" | "unsupported"; error: string };

export type StoreErrorCode =
  | "GOAL_NOT_FOUND"
  | "SOURCE_SPACE_NOT_FOUND"
  | "SOURCE_SPACE_GOAL_MISMATCH"
  | "PARENT_SPACE_INVALID"
  | "PARENT_SPACE_DEPTH_EXCEEDED"
  | "SPACE_NOT_IN_GOAL"
  | "DOCUMENT_NOT_FOUND"
  | "IDEMPOTENCY_KEY_REUSED"
  | "DATABASE_CONSTRAINT_VIOLATION"
  | "VALIDATION_FAILED"
  | "BACKEND_NOT_CONFIGURED"
  | "BACKEND_UNAVAILABLE"
  // Phase 2 execution surface (PILOT seat, additive)
  | "TASK_NOT_FOUND"
  | "TASK_NOT_EXECUTABLE"
  | "TASK_HAS_NO_MANDATE"
  | "TASK_RUBRIC_EMPTY"
  | "MANDATE_NOT_FOUND"
  | "MANDATE_NOT_ACTIVE"
  | "MANDATE_SCOPE_DENIED"
  | "EXECUTION_NOT_FOUND"
  | "EXECUTION_STATE_INVALID"
  | "ARTIFACT_VERSION_NOT_FOUND"
  | "ARTIFACT_VERSION_STATE_INVALID"
  | "ACCEPTANCE_REVIEWER_NOT_HUMAN"
  | "ACCEPTANCE_VERIFICATION_MISMATCH"
  // Phase 3/4 P0 commands (PILOT seat, additive): coordination lifecycle, tasks,
  // dependencies, mandates, artifact submit. Codes mirror the migration-001 trigger
  // prefixes and doc 03 §5 error contract.
  | "PRINCIPAL_NOT_FOUND"
  | "MANDATE_SUBJECT_MUST_BE_AGENT"
  | "ASSIGNEE_NOT_MEMBER"
  | "PREREQUISITE_NOT_FOUND"
  | "DEPENDENCY_CYCLE"
  | "DEPENDENCY_SCOPE"
  | "DEPENDENCY_PREREQUISITE_NOT_FOUND"
  | "COORDINATION_REQUEST_NOT_FOUND"
  | "COORDINATION_REQUEST_NOT_ACKNOWLEDGEABLE"
  | "COORDINATION_REQUEST_NOT_RESPONDABLE"
  | "COORDINATION_REQUEST_NOT_DECLINABLE"
  | "ARTIFACT_VERSION_NOT_SUBMITTABLE"
  // Gap-closing (2026-12-18): task state machine + decision dossier export.
  | "TASK_TRANSITION_INVALID"
  | "TASK_STILL_BLOCKED"
  | "TASK_NOT_COMPLETABLE"
  | "DOSSIER_NOT_COMPOSABLE"
  | "DOSSIER_SPACE_NOT_FOUND"
  // Public demo-run invariants, enforced inside the createExecution transaction
  // (2026-12-20 hardening: race-safe budget + single-in-flight guard).
  | "DEMO_RUN_ALREADY_RUNNING"
  | "DEMO_RUN_BUDGET_EXCEEDED"
  // Per-Space authorization (2026-12-20): the caller's membership does not cover the target.
  | "FORBIDDEN"
  // Membership management + account security (2026-12-20).
  | "MEMBERSHIP_ALREADY_EXISTS"
  | "MEMBERSHIP_ALREADY_REVOKED"
  | "MEMBERSHIP_NOT_FOUND"
  | "EMAIL_VERIFICATION_REQUIRED"
  | "AUTH_TOKEN_INVALID"
  | "RECOVERY_CODE_INVALID";

export class StoreError extends Error {
  readonly code: StoreErrorCode;
  readonly httpStatus: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: StoreErrorCode,
    message: string,
    httpStatus: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "StoreError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

/** Per-agent row of the goal performance view (see lib/performance/aggregate.ts for definitions). */
export interface GoalPerformanceAgent {
  principal_id: string;
  display_name: string;
  scope: {
    source_space_ids: string[];
    source_space_names: string[];
    mandates_total: number;
    mandates_active: number;
  };
  executions: {
    total: number;
    completed: number;
    failed: number;
    success_rate: number | null;
    avg_duration_ms: number | null;
    total_cost_usd: number;
    total_input_tokens: number;
    total_output_tokens: number;
    models_served: string[];
    runtimes_served: string[];
  };
  artifacts: {
    versions_produced: number;
    accepted: number;
    revision_requested: number;
    rejected: number;
    pending_review: number;
    acceptance_rate: number | null;
  };
  evidence_anchors_recorded: number;
  last_active_at: string | null;
}

/** Per-human row of the goal performance view. */
export interface GoalPerformanceHuman {
  principal_id: string;
  display_name: string;
  roles: {
    role: string;
    scope: "goal" | "source_space";
    source_space_id: string | null;
    source_space_name: string | null;
    status: string;
  }[];
  commands: { total: number; by_type: Record<string, number> };
  acceptance_decisions: {
    accepted: number;
    revision_requested: number;
    rejected: number;
    total: number;
  };
  verifications_run: number;
  documents_uploaded: number;
  last_active_at: string | null;
}

export type SupportVerdict = "supports" | "partial" | "contradicts" | "unclear";

export interface AdvisoryAssessmentFinding {
  evidence_index: number;
  criterion_id: string;
  criterion_title: string;
  verdict: SupportVerdict;
  rationale: string;
  quote_text: string;
  document_id: string;
  page_number: number;
}

/** A model-assisted, advisory support assessment of one artifact version (never an acceptance). */
export interface AdvisoryAssessmentRecord {
  id: string;
  organization_id: string;
  artifact_version_id: string;
  runtime_id: string;
  model: string;
  summary: string;
  findings: AdvisoryAssessmentFinding[];
  created_by_principal_id: string;
  created_at: string;
  simulated: boolean;
}

export interface AdvisoryAssessmentInput {
  runtime_id: string;
  model: string;
  summary: string;
  findings: AdvisoryAssessmentFinding[];
}

/** GET /api/v1/goals/{goalId}/performance — who did what on this goal, and how it turned out. */
export interface GoalPerformance {
  goal_id: string;
  generated_at: string;
  backend: "mock" | "supabase";
  simulated: boolean;
  note: string;
  agents: GoalPerformanceAgent[];
  humans: GoalPerformanceHuman[];
  totals: {
    executions: number;
    total_cost_usd: number;
    artifact_versions: number;
    accepted_versions: number;
  };
}

/** Normalized rows a store hands to aggregatePerformance (lib/performance/aggregate.ts). */
export interface PerformanceInput {
  goalId: string;
  generatedAt: string;
  backend: "mock" | "supabase";
  simulated: boolean;
  sourceSpaces: { id: string; name: string }[];
  principals: { id: string; display_name: string; principal_type: "human" | "agent" | "system" }[];
  memberships: { principal_id: string; role: string; source_space_id: string | null; status: string }[];
  mandates: { id: string; subject_principal_id: string; source_space_id: string; status: string }[];
  executions: {
    id: string;
    principal_id: string;
    status: string;
    model: string;
    runtime_id: string | null;
    duration_ms: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cost_usd: number | null;
    created_at: string;
    finished_at: string | null;
  }[];
  versions: {
    id: string;
    created_by_principal_id: string;
    execution_id: string | null;
    status: string;
    created_at: string;
  }[];
  acceptances: {
    reviewer_principal_id: string;
    decision: string;
    artifact_version_id: string;
    created_at: string;
  }[];
  verificationRuns: { created_by_principal_id: string; result: string }[];
  documents: { uploaded_by_principal_id: string }[];
  events: {
    actor_principal_id: string | null;
    actor_type: string;
    event_type: string;
    occurred_at: string;
  }[];
  evidence: { artifact_version_id: string }[];
}

export interface SpaceCoordStore {
  readonly kind: "mock" | "live";
  createGoal(input: GoalCreateInput, ctx: CommandContext): Promise<CommandResult<GoalRecord>>;
  /**
   * Reads a Goal Space. When `organizationId` is given the read is tenant-scoped: a goal in
   * another organization answers null (indistinguishable from missing).
   */
  getGoal(goalId: string, organizationId?: string): Promise<GoalRecord | null>;
  createSourceSpace(
    goalId: string,
    input: SourceSpaceCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<SourceSpaceRecord>>;
  /** Creates an agent principal in the caller's organization (emits agent_principal.created). */
  createAgentPrincipal(
    goalId: string,
    input: AgentCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<AgentPrincipalRecord>>;
  createCoordinationRequest(
    input: CoordinationRequestCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<CoordinationRequestRecord>>;
  /** Creates a task in a Source Space and emits task.created (doc 05 §4). */
  createTask(
    goalId: string,
    sourceSpaceId: string,
    input: TaskCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<TaskRecord>>;
  /**
   * Creates a dependency and emits dependency.created. A required dependency in pending
   * state blocks the dependent task (task.blocked, doc 05 §8).
   */
  createDependency(
    goalId: string,
    input: DependencyCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<DependencyRecord>>;
  /** Issues a mandate to a principal scoped to a Source Space (doc 03: mandate.issue). */
  createMandate(
    goalId: string,
    sourceSpaceId: string,
    input: MandateCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<MandateRecord>>;
  /** open → acknowledged: sets acknowledged_at, records a response row, emits the transition. */
  acknowledgeCoordinationRequest(
    requestId: string,
    ctx: CommandContext,
  ): Promise<CommandResult<CoordinationRequestRecord>>;
  /**
   * Records a response (text and/or artifact version). With resolve: true the request moves
   * to resolved, dependencies whose prerequisite is this request are satisfied and the
   * dependent tasks unblock (task.unblocked, doc 05 §8).
   */
  respondToCoordinationRequest(
    requestId: string,
    input: CoordinationRespondInput,
    ctx: CommandContext,
  ): Promise<CommandResult<CoordinationResponseRecord>>;
  /** Moves an open/acknowledged/in_progress request to declined with a reason. */
  declineCoordinationRequest(
    requestId: string,
    input: CoordinationDeclineInput,
    ctx: CommandContext,
  ): Promise<CommandResult<CoordinationRequestRecord>>;
  /** draft → submitted: sets submitted_at; the version becomes immutable (doc 03: artifact.submit). */
  submitArtifactVersion(
    versionId: string,
    ctx: CommandContext,
  ): Promise<CommandResult<ArtifactVersionRecord>>;
  /**
   * Task state machine (doc 02 §6): draft → ready → in_progress → submitted → completed,
   * plus ready/in_progress → blocked, blocked → ready and in_progress → canceled.
   * Guard failures: illegal edge → 409 TASK_TRANSITION_INVALID; blocked → ready with a
   * pending required dependency → 409 TASK_STILL_BLOCKED; submitted → completed without an
   * accepted artifact version for the task → 409 TASK_NOT_COMPLETABLE.
   * Side effects: started_at set on first in_progress, completed_at set on completed;
   * emits task.transitioned (and task.completed when the task completes).
   */
  transitionTask(
    taskId: string,
    input: TaskTransitionInput,
    ctx: CommandContext,
  ): Promise<CommandResult<TaskRecord>>;
  /**
   * Assembles the decision dossier export (doc 10 §3F) from ACCEPTED artifact versions only
   * plus explicit unresolved items; creates a `decision_dossier` artifact + submitted
   * version whose stored JSON content is DecisionDossierContent (markdown included).
   * 404 GOAL_NOT_FOUND; 409 DOSSIER_NOT_COMPOSABLE when the goal has no accepted version;
   * 422 DOSSIER_SPACE_NOT_FOUND when source_space_id is not in the goal and no space named
   * "Decision Dossier" exists. Emits artifact.created, artifact_version.created,
   * dossier.assembled.
   */
  assembleDecisionDossier(
    goalId: string,
    input: DossierAssembleInput,
    ctx: CommandContext,
  ): Promise<CommandResult<DecisionDossierRecord>>;
  /** Latest assembled dossier for a goal (reads the stored version content), or null. */
  getDecisionDossier(goalId: string): Promise<DecisionDossierRecord | null>;
  listEvents(goalId: string, after: number, limit: number): Promise<EventPage>;
  getSpaceView(goalId: string): Promise<SpaceViewProjection | null>;
  /**
   * Who did what on this goal and how it turned out: per-agent execution and acceptance
   * outcomes, per-human commands and decisions, each with the scope they held. Returns null
   * when the goal does not exist (indistinguishable from missing, as everywhere else).
   */
  getGoalPerformance(goalId: string): Promise<GoalPerformance | null>;
  /**
   * Records a model-assisted, advisory support assessment for an artifact version. Separate
   * from verification_runs on purpose: it never changes the deterministic verification result
   * and never sets acceptance.
   */
  recordAdvisoryAssessment(
    artifactVersionId: string,
    input: AdvisoryAssessmentInput,
    ctx: CommandContext,
  ): Promise<CommandResult<AdvisoryAssessmentRecord>>;
  /** Assessments for an artifact version, newest first; null when the version does not exist. */
  listAdvisoryAssessments(artifactVersionId: string): Promise<AdvisoryAssessmentRecord[] | null>;
  /** Agent-execution summaries for the public activity feed (most recent first). Throws GOAL_NOT_FOUND (404). */
  listGoalExecutionSummaries(goalId: string, limit?: number): Promise<SpaceViewExecutionSummary[]>;
  /** The seeded live-demo task the public demo-run action executes, or null when absent. */
  getDemoRunTask(goalId: string): Promise<TaskRecord | null>;
  /** Executions on the demo task within the last `hours` (budget check for the public demo action). */
  countRecentDemoRuns(goalId: string, hours: number): Promise<number>;
  /** Creates a document metadata row (idempotent per goal + content_sha256) and emits document.uploaded. */
  createDocument(
    goalId: string,
    input: DocumentCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<DocumentRecord>>;
  /** Tenant-scoped when `organizationId` is given (another tenant's document answers null). */
  getDocument(documentId: string, organizationId?: string): Promise<DocumentRecord | null>;
  /**
   * Lists documents for a Goal Space. Throws GOAL_NOT_FOUND (404) for an unknown goal, and
   * for a goal outside `organizationId` when it is given.
   */
  listDocuments(goalId: string, organizationId?: string): Promise<DocumentRecord[]>;
  getDocumentPages(documentId: string): Promise<DocumentPageRecord[]>;
  /** Atomically advances extraction_status and, for completed, upserts one-based page rows. */
  updateDocumentExtraction(
    documentId: string,
    update: DocumentExtractionUpdate,
  ): Promise<DocumentRecord | null>;
}

// ---------------------------------------------------------------------------
// Phase 2 execution surface — ADDITIVE (PILOT seat, docs/implementation/04 §6,
// 12 and 17). Existing SpaceCoordStore implementations are unaffected: routes
// that need this surface narrow the store with `asExecutionStore`. Record
// fields mirror supabase/migrations/001_initial_schema.sql (tasks, mandates,
// executions, artifacts, artifact_versions, evidence, verification_runs,
// acceptance_decisions) so the live implementation is a drop-in.
// ---------------------------------------------------------------------------

/** Rubric entry stored in tasks.acceptance_criteria (jsonb array in migration 001). */
export interface TaskCriterion {
  id: string;
  title: string;
  description?: string;
  mandatory: boolean;
}

export type TaskStatus =
  | "draft"
  | "ready"
  | "in_progress"
  | "blocked"
  | "submitted"
  | "completed"
  | "canceled";

export interface TaskRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  title: string;
  description: string;
  assignee_principal_id: string | null;
  mandate_id: string | null;
  acceptance_criteria: TaskCriterion[];
  priority: "low" | "normal" | "high" | "urgent";
  status: TaskStatus;
  /**
   * Task due date (tasks.due_at, migration 001). Supplied by the client on task.create
   * (taskCreateSchema.due_at) and persisted by both stores; null when unset. Optional on
   * the interface only so test fixtures written before the field existed still typecheck —
   * every record returned by a store carries it.
   */
  due_at?: string | null;
  created_by_principal_id: string;
  created_at: string;
  updated_at: string;
  simulated: boolean;
}

/**
 * A dependency row (migration 001 `dependencies`). A required dependency in `pending`
 * or `failed` state blocks the dependent task (doc 05 §8).
 */
export interface DependencyRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  dependent_task_id: string;
  prerequisite_type: "task" | "artifact_version" | "coordination_request" | "acceptance_decision";
  prerequisite_id: string;
  dependency_kind: "required" | "informational";
  state: "pending" | "satisfied" | "waived" | "failed";
  created_by_principal_id: string;
  resolution_reason: string | null;
  resolved_by_principal_id: string | null;
  created_at: string;
  resolved_at: string | null;
  simulated: boolean;
}

export type MandateStatus = "active" | "revoked" | "expired";

export interface MandateRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  subject_principal_id: string;
  issued_by_principal_id: string;
  /**
   * Free-form mandate scope (migration 001 `mandates.scope_json`). The execution orchestrator
   * honours two optional keys: `authorized_document_ids` (subset of the goal's documents the
   * agent may receive) and `summary` (mandate summary line for the prompt). Anything else is
   * ignored, never executed.
   */
  scope_json: Record<string, unknown>;
  allowed_operations: string[];
  denied_operations: string[];
  allowed_models: string[];
  allowed_tools: string[];
  resource_limits: Record<string, unknown>;
  approval_gates: unknown[];
  status: MandateStatus;
  issued_at: string;
  expires_at: string | null;
  simulated: boolean;
}

export type ExecutionStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "canceled"
  | "timed_out";

export interface ExecutionRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  task_id: string;
  /** Agent principal the execution runs under (mandates.subject_principal_id, doc 03 §2). */
  principal_id: string;
  mandate_id: string;
  provider: string;
  /** Runtime adapter that served this execution (executions.runtime_id). */
  runtime_id: string;
  /** Model recorded for the execution: the requested model while running, the served model once completed. */
  model: string;
  status: ExecutionStatus;
  /** "inline" for the demo path (no queue); QStash dispatch is the documented production path (doc 17 §6). */
  execution_mode: "inline" | "queued";
  trace_id: string;
  provider_request_id: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  /**
   * Provider-reported usage.cost only (never computed from tokens). Migration 001 has no
   * executions cost column, so live implementations persist it inside the draft artifact
   * version's stored content provenance; the record still exposes it for the API response.
   */
  cost_usd: number | null;
  duration_ms: number | null;
  error_code: string | null;
  error_message_safe: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  simulated: boolean;
}

export interface ArtifactRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  task_id: string | null;
  name: string;
  artifact_type: string;
  current_version_number: number;
  created_by_principal_id: string;
  created_at: string;
  updated_at: string;
  simulated: boolean;
}

export type ArtifactVersionStatus =
  | "draft"
  | "submitted"
  | "under_review"
  | "revision_requested"
  | "accepted"
  | "rejected";

export interface ArtifactVersionSourceRef {
  document_id: string;
  page_number: number;
  locator?: string;
}

export interface ArtifactVersionRecord {
  id: string;
  artifact_id: string;
  version_number: number;
  content_type: string;
  storage_key: string;
  content_sha256: string;
  created_by_principal_id: string;
  execution_id: string | null;
  status: ArtifactVersionStatus;
  source_refs: ArtifactVersionSourceRef[];
  created_at: string;
  submitted_at: string | null;
  simulated: boolean;
}

// ---------------------------------------------------------------------------
// Decision dossier export (doc 10 §3F): composed ONLY from accepted artifact versions plus
// explicit unresolved items. Never from draft or submitted versions.
// ---------------------------------------------------------------------------

export interface DossierEvidenceAnchor {
  criterion_id: string;
  artifact_version_id: string;
  document_id: string;
  document_filename: string | null;
  page_number: number;
  quote_text: string;
  locator: string | null;
}

export interface DossierAcceptedVersion {
  artifact_version_id: string;
  artifact_id: string;
  artifact_name: string;
  artifact_type: string;
  version_number: number;
  acceptance_decision_id: string | null;
  accepted_by_principal_id: string | null;
  accepted_at: string | null;
  reason: string | null;
}

export interface DossierCriterionState {
  criterion_id: string;
  title: string;
  required: boolean;
  state: "supported" | "missing";
  evidence: DossierEvidenceAnchor[];
  accepted_versions: DossierAcceptedVersion[];
}

export interface DossierUnresolvedRequest {
  id: string;
  title: string;
  state: string;
  target_space_id: string;
}

export interface DossierUnresolvedTask {
  id: string;
  title: string;
  status: string;
}

export interface DossierPendingDecision {
  acceptance_decision_id: string;
  artifact_version_id: string;
  decision: string;
  reason: string;
  created_at: string;
}

export interface DossierVerificationRun {
  id: string;
  artifact_version_id: string;
  result: string;
  check_set_id: string;
  check_set_revision: string;
  completed_at: string | null;
}

export interface DossierHumanDecision {
  acceptance_decision_id: string;
  artifact_version_id: string;
  decision: string;
  reviewer_principal_id: string;
  reviewer_display_name: string | null;
  reason: string;
  created_at: string;
}

export interface DossierEvidenceWarning {
  kind:
    | "stale_document"
    | "undated_document"
    | "page_text_mismatch"
    | "page_text_hash_not_recorded"
    | "document_bytes_mismatch";
  document_id: string;
  document_filename: string | null;
  message: string;
}

export interface DecisionDossierContent {
  schema_version: "spacecoord.dossier.v1";
  generated_at: string;
  goal: { id: string; title: string; objective: string; criteria_revision: string };
  assembled_by_principal_id: string;
  basis: "accepted_versions_only";
  executive_summary: string;
  accepted_versions: DossierAcceptedVersion[];
  criteria: DossierCriterionState[];
  unresolved: {
    open_requests: DossierUnresolvedRequest[];
    blocked_tasks: DossierUnresolvedTask[];
    uncovered_criteria: string[];
    pending_decisions: DossierPendingDecision[];
    unverified_anchor_count: number;
  };
  verification_runs: DossierVerificationRun[];
  evidence_warnings: DossierEvidenceWarning[];
  human_decisions: DossierHumanDecision[];
  limitations: string[];
  disclaimer: string;
  markdown: string;
}

export interface DecisionDossierRecord {
  artifact: ArtifactRecord;
  artifact_version: ArtifactVersionRecord;
  content: DecisionDossierContent;
}

export interface EvidenceRecord {
  id: string;
  artifact_version_id: string;
  criterion_id: string;
  evidence_type: "document_quote" | "test_result" | "human_attestation" | "api_record" | "other";
  document_id: string | null;
  page_number: number | null;
  quote_text: string | null;
  locator: string | null;
  check_reference: Record<string, unknown> | null;
  created_by_principal_id: string;
  created_at: string;
  simulated: boolean;
}

export type VerificationRunResult = "passed" | "failed" | "inconclusive" | "error";

export interface VerificationRunRecord {
  id: string;
  artifact_version_id: string;
  check_set_id: string;
  check_set_revision: string;
  result: VerificationRunResult;
  /** Structured findings: per-candidate check results (pass/fail codes) + evidence completeness. */
  findings: unknown[];
  started_at: string;
  completed_at: string;
  created_by_principal_id: string;
  created_at: string;
  simulated: boolean;
}

export type AcceptanceDecisionValue = "accepted" | "revision_requested" | "rejected";

export interface AcceptanceDecisionRecord {
  id: string;
  artifact_version_id: string;
  decision: AcceptanceDecisionValue;
  reviewer_principal_id: string;
  criteria_revision: string;
  reason: string;
  verification_run_id: string | null;
  created_at: string;
  simulated: boolean;
}

export interface CreateExecutionInput {
  task_id: string;
  mandate_id: string;
  agent_principal_id: string;
  provider: string;
  model: string;
  /** Runtime adapter id (e.g. "fireworks-nexus", "openai-compatible"); defaults to fireworks-nexus. */
  runtime_id?: string;
  execution_mode: "inline" | "queued";
  /**
   * Public demo-run invariants, enforced atomically inside the createExecution transaction
   * (the task row is locked FOR UPDATE first, so concurrent requests serialize):
   *   - at most one running execution per task (DEMO_RUN_ALREADY_RUNNING, 409)
   *   - at most `limit` demo runs per `window_hours` per goal (DEMO_RUN_BUDGET_EXCEEDED, 429)
   * The handler-level preconditions stay as a fast-fail; this is the enforcement that closes
   * the check-then-act race under concurrent bursts.
   */
  demo_run_budget?: { limit: number; window_hours: number };
}

export interface EvidenceRowInput {
  criterion_id: string;
  evidence_type: "document_quote";
  document_id: string;
  page_number: number;
  quote_text: string;
  locator?: string;
}

export interface ExecutionCompletionInput {
  provider_request_id: string | null;
  served_model: string | null;
  finish_reason: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  duration_ms: number | null;
  artifact: {
    name: string;
    artifact_type: string;
    content_type: string;
    /** sha256 of the canonical serialized content, computed by the orchestrator. */
    content_sha256: string;
    /** Full draft artifact payload (findings + provenance). The store decides where it is stored. */
    content: Record<string, unknown>;
    source_refs: ArtifactVersionSourceRef[];
  };
  evidence: EvidenceRowInput[];
}

export interface ExecutionFailureInput {
  /** Stable error class, e.g. FIREWORKS_HTTP_RETRYABLE or DUE_DILIGENCE_SCHEMA_INVALID. */
  error_code: string;
  /** Safe message: no secrets, no provider body, no prompt content. */
  error_message_safe: string;
  duration_ms: number | null;
}

export interface ArtifactVersionContext {
  version: ArtifactVersionRecord;
  artifact: ArtifactRecord;
  goal: GoalRecord;
  evidence: EvidenceRecord[];
  /** Documents in the same Goal Space — the authorized set for verification checks. */
  goal_documents: DocumentRecord[];
}

export interface VerificationRunInput {
  check_set_id: string;
  check_set_revision: string;
  result: VerificationRunResult;
  findings: unknown[];
  started_at: string;
  completed_at: string;
}

export interface AcceptanceDecisionInput {
  decision: AcceptanceDecisionValue;
  reason: string;
  verification_run_id?: string;
}

/** Command result for execution-surface mutations, which append more than one domain event. */
export interface ExecutionCommandResult<T> {
  data: T;
  events: DomainEventRecord[];
  /**
   * True when the record was returned from the DB-level idempotency replay (same key already
   * created this execution on an earlier process). The orchestrator must NOT re-run the
   * provider call for a replayed execution — that would bill a second generation.
   */
  replayed?: boolean;
}

/**
 * Execution + verification + acceptance surface. `completeExecutionWithDraftVersion` is
 * deliberately one call: the live implementation persists the completed execution, the draft
 * artifact version and its evidence rows in ONE transaction (docs/implementation/03 §7).
 */
export interface ExecutionStore extends SpaceCoordStore {
  /** Task scoped by (goal, source space, task) — the composite uniqueness of migration 001. Null when not found in that scope. */
  getTask(goalId: string, sourceSpaceId: string, taskId: string): Promise<TaskRecord | null>;
  getMandate(mandateId: string): Promise<MandateRecord | null>;
  /** Creates the executions row (status running, started_at set) and emits execution.created + execution.started. */
  createExecution(
    input: CreateExecutionInput,
    ctx: CommandContext,
  ): Promise<ExecutionCommandResult<ExecutionRecord>>;
  /**
   * Marks the execution completed with provider usage metadata and atomically appends the
   * DRAFT artifact version + candidate evidence rows. Emits execution.completed,
   * artifact.created (first version only), artifact_version.created and evidence.recorded.
   */
  completeExecutionWithDraftVersion(
    executionId: string,
    input: ExecutionCompletionInput,
    ctx: CommandContext,
  ): Promise<
    ExecutionCommandResult<{
      execution: ExecutionRecord;
      artifact_version: ArtifactVersionRecord;
      evidence: EvidenceRecord[];
    }>
  >;
  /** Marks the execution failed with the error class; never swallows the cause. Emits execution.failed. */
  failExecution(
    executionId: string,
    input: ExecutionFailureInput,
    ctx: CommandContext,
  ): Promise<ExecutionCommandResult<ExecutionRecord>>;
  /** Loads a version with its artifact, goal (rubric + criteria_revision), evidence rows and goal documents. */
  getArtifactVersionContext(versionId: string): Promise<ArtifactVersionContext | null>;
  /** Persists a verification run (findings + per-check results). NEVER sets acceptance. Emits verification_run.recorded. */
  recordVerificationRun(
    artifactVersionId: string,
    input: VerificationRunInput,
    ctx: CommandContext,
  ): Promise<ExecutionCommandResult<VerificationRunRecord>>;
  /**
   * Records a human/policy acceptance decision on a submitted or under_review version and
   * advances the version status to the decision outcome. Enforces the migration-001 trigger
   * rules: version state, verification-run ownership, reviewer not an agent principal.
   * Returns the decision and the resulting artifact version. Emits acceptance.decision.recorded.
   */
  recordAcceptance(
    artifactVersionId: string,
    input: AcceptanceDecisionInput,
    ctx: CommandContext,
  ): Promise<
    ExecutionCommandResult<{
      acceptance: AcceptanceDecisionRecord;
      artifact_version: ArtifactVersionRecord;
    }>
  >;
}

/** Narrows a SpaceCoordStore to the execution surface, or null when the backend does not implement it. */
export function asExecutionStore(store: SpaceCoordStore): ExecutionStore | null {
  const candidate = store as Partial<ExecutionStore>;
  if (
    typeof candidate.getTask === "function" &&
    typeof candidate.createExecution === "function" &&
    typeof candidate.completeExecutionWithDraftVersion === "function" &&
    typeof candidate.failExecution === "function" &&
    typeof candidate.getArtifactVersionContext === "function" &&
    typeof candidate.recordVerificationRun === "function" &&
    typeof candidate.recordAcceptance === "function"
  ) {
    return store as ExecutionStore;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Account provisioning (self-serve sign-up): narrow store seam, live store only.
// ---------------------------------------------------------------------------

export interface AccountProvisionInput {
  /** Supabase Auth user id (auth.users.id) of the newly created account. */
  auth_user_id: string;
  /** Login email; stored on the principal (principals.email, unique, unverified until verified). */
  email: string;
  /** 1..160 chars, shown as the principal display name. */
  display_name: string;
}

export interface AccountProvisionResult {
  principal_id: string;
  organization_id: string;
  /** False when a principal already existed for this auth user (re-run of sign-up). */
  created: boolean;
}

export interface AccountProvisioningStore extends SpaceCoordStore {
  /**
   * Creates (or returns, when it already exists) the organization + ACTIVE HUMAN principal
   * for a Supabase auth user: one personal organization per signup, deterministic slug
   * `ws-<auth_user_id prefix>`. The principal starts with NO memberships — lib/auth.ts
   * grants it the single bootstrap capability `goal.create` until its first Goal Space.
   */
  provisionAccount(input: AccountProvisionInput): Promise<AccountProvisionResult>;
}

export function asAccountProvisioningStore(store: SpaceCoordStore): AccountProvisioningStore | null {
  const candidate = store as Partial<AccountProvisioningStore>;
  if (typeof candidate.provisionAccount === "function") {
    return store as AccountProvisioningStore;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Membership management (per-Space authorization surface)
// ---------------------------------------------------------------------------

export type MembershipRole = "owner" | "space_lead" | "contributor" | "reviewer" | "observer";

export interface MembershipRecord {
  id: string;
  organization_id: string;
  goal_id: string;
  /** null = the whole Goal Space; otherwise only this Source Space. */
  source_space_id: string | null;
  principal_id: string;
  /** The member's email (principals.email), when recorded. */
  email: string | null;
  display_name: string;
  role: MembershipRole;
  status: "active" | "revoked";
  granted_by_principal_id: string;
  created_at: string;
  revoked_at: string | null;
}

export interface MembershipGrantInput {
  /** Email of an ACTIVE HUMAN principal in the same organization. */
  email: string;
  role: MembershipRole;
  /** null/absent = the whole Goal Space; a Source Space id = that Source Space only. */
  source_space_id?: string | null;
}

export interface MembershipStore extends SpaceCoordStore {
  /**
   * Grants an active membership in a Goal Space (goal-wide or scoped to one Source Space) to
   * an existing principal of the same organization. The caller must hold a grant covering the
   * target scope with `member.grant`, and may only grant roles whose capabilities are a
   * subset of the caller's capabilities at that scope (no privilege escalation).
   */
  grantMembership(
    goalId: string,
    input: MembershipGrantInput,
    ctx: CommandContext,
  ): Promise<CommandResult<MembershipRecord>>;
  /** Revokes a membership (status → revoked). Same scope and role rules as granting. */
  revokeMembership(membershipId: string, ctx: CommandContext): Promise<CommandResult<MembershipRecord>>;
  /** Lists memberships of a Goal Space, optionally tenant-scoped. */
  listMemberships(goalId: string, organizationId?: string): Promise<MembershipRecord[]>;
}

export function asMembershipStore(store: SpaceCoordStore): MembershipStore | null {
  const candidate = store as Partial<MembershipStore>;
  if (
    typeof candidate.grantMembership === "function" &&
    typeof candidate.revokeMembership === "function" &&
    typeof candidate.listMemberships === "function"
  ) {
    return store as MembershipStore;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Account security: email verification, password reset, recovery codes
// ---------------------------------------------------------------------------

export type AuthTokenPurpose = "password_reset" | "email_verification";

export interface AccountIdentityRecord {
  principal_id: string;
  organization_id: string;
  auth_user_id: string | null;
  email: string | null;
  display_name: string;
  email_verified_at: string | null;
}

export interface AuthTokenCreateInput {
  principal_id: string;
  organization_id: string;
  purpose: AuthTokenPurpose;
  /** sha256 hex digest of the raw token (the raw value only exists in the emailed link). */
  token_hash: string;
  /** ISO timestamp. */
  expires_at: string;
}

export interface AccountSecurityStore extends SpaceCoordStore {
  /** Global lookup by email (email is unique across principals): the forgot-password entry. */
  findAccountByEmail(email: string): Promise<AccountIdentityRecord | null>;
  getAccountIdentity(principalId: string, organizationId: string): Promise<AccountIdentityRecord | null>;
  createAuthToken(input: AuthTokenCreateInput): Promise<void>;
  /**
   * Atomically consumes a token: unconsumed, unexpired, matching purpose. Returns the owning
   * principal, or null when the token is unknown, used or expired.
   */
  consumeAuthToken(
    purpose: AuthTokenPurpose,
    token_hash: string,
  ): Promise<{ principal_id: string; organization_id: string } | null>;
  /** Sets principals.email_verified_at when unset. True when this call transitioned it. */
  markEmailVerified(principalId: string, organizationId: string): Promise<boolean>;
  /** How many Goal Spaces this principal owns in the organization (verification gate). */
  countOwnedGoals(principalId: string, organizationId: string): Promise<number>;
  /** Inserts one-time recovery codes (sha256 hashes) for a principal. */
  replaceRecoveryCodes(
    principalId: string,
    organizationId: string,
    code_hashes: readonly string[],
  ): Promise<void>;
  /**
   * Consumes a recovery code for the account with this email: returns the principal when the
   * hash matches an unconsumed code, otherwise null.
   */
  consumeRecoveryCode(
    email: string,
    code_hash: string,
  ): Promise<{ principal_id: string; organization_id: string } | null>;
}

export function asAccountSecurityStore(store: SpaceCoordStore): AccountSecurityStore | null {
  const candidate = store as Partial<AccountSecurityStore>;
  if (
    typeof candidate.findAccountByEmail === "function" &&
    typeof candidate.consumeAuthToken === "function" &&
    typeof candidate.markEmailVerified === "function" &&
    typeof candidate.consumeRecoveryCode === "function"
  ) {
    return store as AccountSecurityStore;
  }
  return null;
}
