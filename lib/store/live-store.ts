/**
 * Live store — Postgres-backed implementation of SpaceCoordStore.
 *
 * Client choice: node-postgres (`pg`) with ONE pool per DATABASE_URL, no ORM. Every command
 * runs in a single transaction that writes the current row(s), appends the domain event and
 * records the idempotency key response (docs/implementation/02 §1, 03 §7). The store honours
 * the same interface and semantics as lib/store/mock-store.ts.
 *
 * RLS honesty note: migration 001 enables RLS on every table with NO client policies. The
 * server connects with DATABASE_URL, which in the intended deployment is the table owner /
 * postgres role. PostgreSQL table owners bypass RLS unless FORCE ROW LEVEL SECURITY is set,
 * so RLS is a second line of defence against anon/client roles — explicit server-side checks
 * in this store remain the first line. Never expose DATABASE_URL to the browser.
 *
 * Fail-closed rule: when live mode is selected (DATABASE_URL present) and the database is
 * missing or unreachable, every method throws StoreError 503 (BACKEND_NOT_CONFIGURED /
 * BACKEND_UNAVAILABLE). There is NO fallback to the mock store.
 */

import { createHash } from "node:crypto";
import type {
  AcceptanceDecisionInput,
  AgentPrincipalRecord,
  AcceptanceDecisionRecord,
  AccountProvisionInput,
  AccountProvisionResult,
  AccountProvisioningStore,
  ArtifactRecord,
  ArtifactVersionContext,
  ArtifactVersionRecord,
  ArtifactVersionSourceRef,
  CommandContext,
  CommandResult,
  CoordinationRequestRecord,
  CoordinationRequestState,
  CoordinationResponseRecord,
  CreateExecutionInput,
  Criterion,
  DecisionDossierContent,
  DecisionDossierRecord,
  DependencyRecord,
  DocumentCreateInput,
  DocumentExtractionStatus,
  DocumentExtractionUpdate,
  DocumentPageRecord,
  DocumentRecord,
  DomainEventRecord,
  DossierAcceptedVersion,
  DossierCriterionState,
  DossierEvidenceAnchor,
  DossierHumanDecision,
  DossierPendingDecision,
  DossierUnresolvedRequest,
  DossierUnresolvedTask,
  DossierVerificationRun,
  DossierEvidenceWarning,
  EventPage,
  EvidenceRecord,
  EvidenceRowInput,
  ExecutionCommandResult,
  ExecutionCompletionInput,
  ExecutionFailureInput,
  ExecutionRecord,
  ExecutionStore,
  GoalRecord,
  MandateRecord,
  MetricView,
  SourceSpaceRecord,
  SpaceCoordStore,
  SpaceViewAgentActivity,
  SpaceViewExecutionSummary,
  SpaceViewProjection,
  GoalPerformance,
  AdvisoryAssessmentInput,
  AdvisoryAssessmentRecord,
  TaskCriterion,
  TaskRecord,
  VerificationRunInput,
  VerificationRunRecord,
  AccountIdentityRecord,
  AccountSecurityStore,
  AuthTokenCreateInput,
  AuthTokenPurpose,
  MembershipGrantInput,
  MembershipRecord,
  MembershipRole,
  MembershipStore,
} from "./types";
import { DEMO_RUN_TASK_TITLE, StoreError, type StoreErrorCode } from "./types";
import type {
  CoordinationDeclineInput,
  CoordinationRequestCreateInput,
  CoordinationRespondInput,
  DependencyCreateInput,
  DossierAssembleInput,
  AgentCreateInput,
  GoalCreateInput,
  MandateCreateInput,
  SourceSpaceCreateInput,
  TaskCreateInput,
  TaskTransitionInput,
} from "../validation/schemas";
import type { DbClient, DbExecutor } from "../db/client";
import { getPgDbClientFromEnv } from "../db/client";
import { beginIdempotent, completeIdempotent } from "../db/idempotency";
import { hashOperationInput } from "../db/request-hash";
import { storageBackendFromKey } from "../storage/keys";
import { computeEvidenceCompleteness } from "../checks/completeness";
import { aggregatePerformance } from "../performance/aggregate";
import { checkQuoteVerbatim } from "../checks/validators/quote";
import { resolveDocumentStorage } from "../storage";
import { getConfig } from "../config";
import { ROLE_CAPABILITIES, roleGrantsCapability } from "../auth";

// ---------------------------------------------------------------------------
// Row shapes (snake_case matches migration 001)
// ---------------------------------------------------------------------------

interface GoalRow {
  id: string;
  organization_id: string;
  owner_principal_id: string;
  title: string;
  objective: string;
  constraints_json: unknown;
  definition_of_done: unknown;
  criteria_revision: string;
  status: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface SourceSpaceRow {
  id: string;
  organization_id: string;
  goal_id: string;
  parent_space_id: string | null;
  name: string;
  purpose: string;
  responsibility_statement: string;
  context_policy: unknown;
  lifecycle_status: string;
  created_by_principal_id: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface CoordinationRequestRow {
  id: string;
  organization_id: string;
  goal_id: string;
  requester_space_id: string;
  target_space_id: string;
  requester_principal_id: string;
  recipient_principal_id: string | null;
  request_type: string;
  title: string;
  description: string;
  required_output: unknown;
  linked_objects: unknown;
  state: string;
  trace_id: string;
  created_at: Date | string;
  updated_at: Date | string;
  acknowledged_at: Date | string | null;
  resolved_at: Date | string | null;
}

interface EventRow {
  event_id: string;
  event_seq: number | string | bigint;
  schema_version: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string | null;
  target_space_id: string | null;
  actor_principal_id: string | null;
  actor_type: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  trace_id: string;
  correlation_id: string | null;
  causation_id: string | null;
  idempotency_key: string | null;
  visibility: string;
  data: unknown;
  occurred_at: Date | string;
  recorded_at: Date | string;
}

interface DocumentRow {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string | null;
  original_filename: string;
  content_type: string;
  byte_size: number | string | bigint;
  storage_key: string;
  content_sha256: string;
  document_date?: string | Date | null;
  extraction_status: string;
  extraction_error: string | null;
  uploaded_by_principal_id: string;
  created_at: Date | string;
  page_count?: number | string;
}

interface DocumentPageRow {
  id: string;
  document_id: string;
  page_number: number;
  extracted_text: string;
  text_sha256?: string | null;
  created_at: Date | string;
}

// ---------------------------------------------------------------------------
// Mapping helpers
// ---------------------------------------------------------------------------

function iso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function asCriteria(value: unknown): Criterion[] {
  if (!Array.isArray(value)) return [];
  const out: Criterion[] = [];
  for (const item of value) {
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.title !== "string") continue;
    out.push({ id: record.id, title: record.title, mandatory: record.mandatory === true });
  }
  return out;
}

function mapGoal(row: GoalRow): GoalRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    owner_principal_id: row.owner_principal_id,
    title: row.title,
    objective: row.objective,
    constraints: asStringArray(row.constraints_json),
    definition_of_done: asCriteria(row.definition_of_done),
    criteria_revision: row.criteria_revision,
    status: row.status as GoalRecord["status"],
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    simulated: false,
  };
}

function mapSourceSpace(row: SourceSpaceRow): SourceSpaceRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    parent_space_id: row.parent_space_id,
    name: row.name,
    purpose: row.purpose,
    responsibility_statement: row.responsibility_statement,
    context_policy: asRecord(row.context_policy),
    lifecycle_status: row.lifecycle_status as SourceSpaceRecord["lifecycle_status"],
    created_by_principal_id: row.created_by_principal_id,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    simulated: false,
  };
}

function mapCoordinationRequest(row: CoordinationRequestRow): CoordinationRequestRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    requester_space_id: row.requester_space_id,
    target_space_id: row.target_space_id,
    requester_principal_id: row.requester_principal_id,
    recipient_principal_id: row.recipient_principal_id,
    request_type: row.request_type as CoordinationRequestRecord["request_type"],
    title: row.title,
    description: row.description,
    required_output: asRecord(row.required_output),
    linked_objects: asRecord(row.linked_objects),
    state: row.state as CoordinationRequestState,
    trace_id: row.trace_id,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    acknowledged_at: row.acknowledged_at === null ? null : iso(row.acknowledged_at),
    resolved_at: row.resolved_at === null ? null : iso(row.resolved_at),
    simulated: false,
  };
}

function mapEvent(row: EventRow): DomainEventRecord {
  return {
    event_id: row.event_id,
    event_seq: Number(row.event_seq),
    schema_version: row.schema_version,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    source_space_id: row.source_space_id,
    target_space_id: row.target_space_id,
    actor_principal_id: row.actor_principal_id,
    actor_type: row.actor_type as DomainEventRecord["actor_type"],
    event_type: row.event_type,
    aggregate_type: row.aggregate_type,
    aggregate_id: row.aggregate_id,
    trace_id: row.trace_id,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id,
    idempotency_key: row.idempotency_key,
    visibility: row.visibility as DomainEventRecord["visibility"],
    data: asRecord(row.data),
    occurred_at: iso(row.occurred_at),
    recorded_at: iso(row.recorded_at),
    simulated: false,
  };
}

interface AdvisoryAssessmentRow {
  id: string;
  organization_id: string;
  artifact_version_id: string;
  runtime_id: string;
  model: string;
  summary: string;
  findings: unknown;
  created_by_principal_id: string;
  created_at: Date | string;
}

function mapAdvisoryAssessment(row: AdvisoryAssessmentRow): AdvisoryAssessmentRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    artifact_version_id: row.artifact_version_id,
    runtime_id: row.runtime_id,
    model: row.model,
    summary: row.summary,
    findings: Array.isArray(row.findings) ? (row.findings as AdvisoryAssessmentRecord["findings"]) : [],
    created_by_principal_id: row.created_by_principal_id,
    created_at: iso(row.created_at),
    simulated: false,
  };
}

function mapDocument(row: DocumentRow): DocumentRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    source_space_id: row.source_space_id,
    original_filename: row.original_filename,
    content_type: row.content_type,
    byte_size: Number(row.byte_size),
    storage_key: row.storage_key,
    storage_backend: storageBackendFromKey(row.storage_key),
    content_sha256: row.content_sha256,
    document_date: toDateOnly(row.document_date ?? null),
    extraction_status: row.extraction_status as DocumentExtractionStatus,
    extraction_error: row.extraction_error,
    uploaded_by_principal_id: row.uploaded_by_principal_id,
    page_count: Number(row.page_count ?? 0),
    created_at: iso(row.created_at),
    simulated: false,
  };
}

function mapDocumentPage(row: DocumentPageRow): DocumentPageRecord {
  return {
    id: row.id,
    document_id: row.document_id,
    page_number: Number(row.page_number),
    extracted_text: row.extracted_text,
    text_sha256: row.text_sha256 ?? null,
    created_at: iso(row.created_at),
    simulated: false,
  };
}

/** Normalizes a pg `date` (Date at UTC midnight or 'YYYY-MM-DD') to a plain date string. */
function toDateOnly(value: string | Date | null): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value);
  return text.length >= 10 ? text.slice(0, 10) : text;
}

// ---------------------------------------------------------------------------
// P0 + execution-surface row shapes and mappers (tasks, mandates, dependencies,
// executions, artifacts, artifact_versions, evidence, verification_runs,
// acceptance_decisions, coordination_responses)
// ---------------------------------------------------------------------------

interface TaskRow {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  title: string;
  description: string;
  assignee_principal_id: string | null;
  mandate_id: string | null;
  acceptance_criteria: unknown;
  priority: string;
  status: string;
  due_at: Date | string | null;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_by_principal_id: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface MandateRow {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  subject_principal_id: string;
  issued_by_principal_id: string;
  scope_json: unknown;
  allowed_operations: unknown;
  denied_operations: unknown;
  allowed_models: unknown;
  allowed_tools: unknown;
  resource_limits: unknown;
  approval_gates: unknown;
  status: string;
  issued_at: Date | string;
  expires_at: Date | string | null;
}

interface DependencyRow {
  id: string;
  organization_id: string;
  goal_id: string;
  dependent_task_id: string;
  prerequisite_type: string;
  prerequisite_id: string;
  dependency_kind: string;
  state: string;
  created_by_principal_id: string;
  resolution_reason: string | null;
  resolved_by_principal_id: string | null;
  created_at: Date | string;
  resolved_at: Date | string | null;
}

interface ExecutionRow {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  task_id: string;
  principal_id: string;
  mandate_id: string;
  provider: string;
  runtime_id: string | null;
  model: string;
  status: string;
  // NOTE: executions has NO execution_mode column (migration 001) — the mode is a
  // per-command input; records reconstruct it as "inline" (doc 17 §6: inline is the
  // demo path, QStash the documented production path).
  trace_id: string;
  provider_request_id: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  duration_ms: number | null;
  error_code: string | null;
  error_message_safe: string | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

/** Row shape of the public agent-activity query (executions + task title + draft version). */
interface ExecutionSummaryRow {
  id: string;
  task_id: string;
  task_title: string;
  provider: string;
  runtime_id: string | null;
  model: string;
  status: string;
  duration_ms: number | string | null;
  created_at: Date | string;
  draft_version_id: string | null;
  evidence_count: number | string | null;
  verification_result: string | null;
  /** Numeric comes back as a string from node-postgres. */
  cost_usd: string | number | null;
}

interface ArtifactRow {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string;
  task_id: string | null;
  name: string;
  artifact_type: string;
  current_version_number: number;
  created_by_principal_id: string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ArtifactVersionRow {
  id: string;
  artifact_id: string;
  version_number: number;
  content_type: string;
  storage_key: string;
  content_sha256: string;
  created_by_principal_id: string;
  execution_id: string | null;
  status: string;
  source_refs: unknown;
  submitted_at: Date | string | null;
  created_at: Date | string;
}

interface EvidenceRow {
  id: string;
  artifact_version_id: string;
  criterion_id: string;
  evidence_type: string;
  document_id: string | null;
  page_number: number | null;
  quote_text: string | null;
  locator: string | null;
  check_reference: unknown;
  created_by_principal_id: string;
  created_at: Date | string;
}

interface VerificationRunRow {
  id: string;
  artifact_version_id: string;
  check_set_id: string;
  check_set_revision: string;
  result: string;
  findings: unknown;
  started_at: Date | string;
  completed_at: Date | string;
  created_by_principal_id: string;
  created_at: Date | string;
}

interface AcceptanceDecisionRow {
  id: string;
  artifact_version_id: string;
  decision: string;
  reviewer_principal_id: string;
  criteria_revision: string;
  reason: string;
  verification_run_id: string | null;
  created_at: Date | string;
}

interface CoordinationResponseRow {
  id: string;
  request_id: string;
  responder_principal_id: string;
  response_text: string;
  artifact_version_id: string | null;
  created_at: Date | string;
}

function asTaskCriteria(value: unknown): TaskCriterion[] {
  if (!Array.isArray(value)) return [];
  const out: TaskCriterion[] = [];
  for (const item of value) {
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.title !== "string") continue;
    out.push({
      id: record.id,
      title: record.title,
      description: typeof record.description === "string" ? record.description : undefined,
      mandatory: record.mandatory === true,
    });
  }
  return out;
}

function mapTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    source_space_id: row.source_space_id,
    title: row.title,
    description: row.description,
    assignee_principal_id: row.assignee_principal_id,
    mandate_id: row.mandate_id,
    acceptance_criteria: asTaskCriteria(row.acceptance_criteria),
    priority: row.priority as TaskRecord["priority"],
    status: row.status as TaskRecord["status"],
    due_at: row.due_at === null ? null : iso(row.due_at),
    created_by_principal_id: row.created_by_principal_id,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    simulated: false,
  };
}

function mapMandate(row: MandateRow): MandateRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    source_space_id: row.source_space_id,
    subject_principal_id: row.subject_principal_id,
    issued_by_principal_id: row.issued_by_principal_id,
    scope_json: asRecord(row.scope_json),
    allowed_operations: asStringArray(row.allowed_operations),
    denied_operations: asStringArray(row.denied_operations),
    allowed_models: asStringArray(row.allowed_models),
    allowed_tools: asStringArray(row.allowed_tools),
    resource_limits: asRecord(row.resource_limits),
    approval_gates: Array.isArray(row.approval_gates) ? row.approval_gates : [],
    status: row.status as MandateRecord["status"],
    issued_at: iso(row.issued_at),
    expires_at: row.expires_at === null ? null : iso(row.expires_at),
    simulated: false,
  };
}

function mapDependency(row: DependencyRow): DependencyRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    dependent_task_id: row.dependent_task_id,
    prerequisite_type: row.prerequisite_type as DependencyRecord["prerequisite_type"],
    prerequisite_id: row.prerequisite_id,
    dependency_kind: row.dependency_kind as DependencyRecord["dependency_kind"],
    state: row.state as DependencyRecord["state"],
    created_by_principal_id: row.created_by_principal_id,
    resolution_reason: row.resolution_reason,
    resolved_by_principal_id: row.resolved_by_principal_id,
    created_at: iso(row.created_at),
    resolved_at: row.resolved_at === null ? null : iso(row.resolved_at),
    simulated: false,
  };
}

/**
 * cost_usd is NOT a DB column (migration 001): the value is persisted inside the stored
 * draft artifact version content provenance and re-exposed on the record from the
 * completion input (docs/implementation/17 §4).
 */
function mapExecution(
  row: ExecutionRow,
  costUsd: number | null,
  executionMode: ExecutionRecord["execution_mode"] = "inline",
): ExecutionRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    source_space_id: row.source_space_id,
    task_id: row.task_id,
    principal_id: row.principal_id,
    mandate_id: row.mandate_id,
    provider: row.provider,
    runtime_id: typeof row.runtime_id === "string" && row.runtime_id !== "" ? row.runtime_id : "fireworks-nexus",
    model: row.model,
    status: row.status as ExecutionRecord["status"],
    // No DB column: the requested mode is carried on the record at creation; every
    // execution in this build is inline (doc 17 §6).
    execution_mode: executionMode,
    trace_id: row.trace_id,
    provider_request_id: row.provider_request_id,
    input_tokens: row.input_tokens === null ? null : Number(row.input_tokens),
    output_tokens: row.output_tokens === null ? null : Number(row.output_tokens),
    cost_usd: costUsd,
    duration_ms: row.duration_ms === null ? null : Number(row.duration_ms),
    error_code: row.error_code,
    error_message_safe: row.error_message_safe,
    started_at: row.started_at === null ? null : iso(row.started_at),
    finished_at: row.finished_at === null ? null : iso(row.finished_at),
    created_at: iso(row.created_at),
    simulated: false,
  };
}

/**
 * Public activity-feed row → SpaceViewExecutionSummary. `model` is the row's recorded model
 * (the SERVED model once the provider answered — completeExecutionWithDraftVersion writes
 * the served model back to executions.model); `requested_model` is always "auto" because
 * the Fireworks Nexus Auto router is what the app asks for. `cost_usd` is not a migration-001
 * column: it is read back from the recorded execution.completed event data (provider-reported
 * usage.cost), never recomputed or invented. `simulated` is always false: live rows only.
 */
function mapExecutionSummary(row: ExecutionSummaryRow): SpaceViewExecutionSummary {
  const verification =
    row.verification_result === "passed" ||
    row.verification_result === "failed" ||
    row.verification_result === "inconclusive"
      ? row.verification_result
      : null;
  return {
    id: row.id,
    task_id: row.task_id,
    task_title: row.task_title,
    provider: row.provider,
    runtime_id: typeof row.runtime_id === "string" && row.runtime_id !== "" ? row.runtime_id : null,
    requested_model: "auto",
    model: row.model === null || row.model === undefined || row.model === "" ? null : row.model,
    status: row.status,
    execution_mode: "inline",
    cost_usd:
      row.cost_usd === null || row.cost_usd === undefined ? null : round4(Number(row.cost_usd)),
    duration_ms:
      row.duration_ms === null || row.duration_ms === undefined
        ? null
        : Number(row.duration_ms),
    artifact_version_id: row.draft_version_id,
    // No draft version → no evidence rows to count: null, not a fabricated zero.
    evidence_count:
      row.draft_version_id === null || row.evidence_count === null || row.evidence_count === undefined
        ? null
        : Number(row.evidence_count),
    verification_result: verification,
    simulated: false,
    created_at: iso(row.created_at),
  };
}

/** Most recent first, capped by the caller's limit. Shared by the store method and getSpaceView. */
const EXECUTION_SUMMARY_SQL = `
  select e.id,
         e.task_id,
         t.title as task_title,
         e.provider,
         e.runtime_id,
         e.model,
         e.status,
         e.duration_ms,
         e.created_at,
         av.id as draft_version_id,
         (select count(*)::int from evidence ev where ev.artifact_version_id = av.id) as evidence_count,
         (select vr.result from verification_runs vr
           where vr.artifact_version_id = av.id
           order by vr.created_at desc, vr.id desc
           limit 1) as verification_result,
         (select (evt.data->>'cost_usd')::numeric from domain_events evt
           where evt.aggregate_id = e.id and evt.event_type = 'execution.completed'
           order by evt.recorded_at desc
           limit 1) as cost_usd
    from executions e
    join tasks t on t.id = e.task_id
    left join artifact_versions av on av.execution_id = e.id
   where e.goal_id = $1
   order by e.created_at desc, e.id desc
   limit $2
`;

async function selectExecutionSummaries(
  db: DbExecutor,
  goalId: string,
  limit: number,
): Promise<SpaceViewExecutionSummary[]> {
  const result = await db.query<ExecutionSummaryRow>(EXECUTION_SUMMARY_SQL, [goalId, limit]);
  return result.rows.map(mapExecutionSummary);
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Env name for the public demo-run daily budget (per 24h, per goal). */
export const DEMO_RUN_DAILY_LIMIT_ENV = "SPACECOORD_DEMO_RUN_DAILY_LIMIT";
export const DEFAULT_DEMO_RUN_DAILY_LIMIT = 20;
export const DEMO_RUN_BUDGET_WINDOW_HOURS = 24;
/** Shown by the mock store (and by the live store when the deployment runs in mock mode). */
export const DEMO_RUN_MOCK_NOTE =
  "Mock mode: no live Fireworks calls; run the live deployment for the real thing.";

/** Parses SPACECOORD_DEMO_RUN_DAILY_LIMIT: positive integer, default 20, minimum 1. */
export function readDemoRunDailyLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[DEMO_RUN_DAILY_LIMIT_ENV];
  if (typeof raw !== "string" || raw.trim() === "") return DEFAULT_DEMO_RUN_DAILY_LIMIT;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_DEMO_RUN_DAILY_LIMIT;
  return Math.max(1, parsed);
}

function mapArtifact(row: ArtifactRow): ArtifactRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    source_space_id: row.source_space_id,
    task_id: row.task_id,
    name: row.name,
    artifact_type: row.artifact_type,
    current_version_number: Number(row.current_version_number),
    created_by_principal_id: row.created_by_principal_id,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    simulated: false,
  };
}

function mapArtifactVersion(row: ArtifactVersionRow): ArtifactVersionRecord {
  const refs: ArtifactVersionSourceRef[] = [];
  if (Array.isArray(row.source_refs)) {
    for (const item of row.source_refs) {
      if (item === null || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (typeof record.document_id !== "string" || typeof record.page_number !== "number") continue;
      refs.push({
        document_id: record.document_id,
        page_number: record.page_number,
        locator: typeof record.locator === "string" ? record.locator : undefined,
      });
    }
  }
  return {
    id: row.id,
    artifact_id: row.artifact_id,
    version_number: Number(row.version_number),
    content_type: row.content_type,
    storage_key: row.storage_key,
    content_sha256: row.content_sha256,
    created_by_principal_id: row.created_by_principal_id,
    execution_id: row.execution_id,
    status: row.status as ArtifactVersionRecord["status"],
    source_refs: refs,
    created_at: iso(row.created_at),
    submitted_at: row.submitted_at === null ? null : iso(row.submitted_at),
    simulated: false,
  };
}

function mapEvidence(row: EvidenceRow): EvidenceRecord {
  return {
    id: row.id,
    artifact_version_id: row.artifact_version_id,
    criterion_id: row.criterion_id,
    evidence_type: row.evidence_type as EvidenceRecord["evidence_type"],
    document_id: row.document_id,
    page_number: row.page_number === null ? null : Number(row.page_number),
    quote_text: row.quote_text,
    locator: row.locator,
    check_reference:
      row.check_reference !== null && typeof row.check_reference === "object"
        ? asRecord(row.check_reference)
        : null,
    created_by_principal_id: row.created_by_principal_id,
    created_at: iso(row.created_at),
    simulated: false,
  };
}

function mapVerificationRun(row: VerificationRunRow): VerificationRunRecord {
  return {
    id: row.id,
    artifact_version_id: row.artifact_version_id,
    check_set_id: row.check_set_id,
    check_set_revision: row.check_set_revision,
    result: row.result as VerificationRunRecord["result"],
    findings: Array.isArray(row.findings) ? row.findings : [],
    started_at: iso(row.started_at),
    completed_at: iso(row.completed_at),
    created_by_principal_id: row.created_by_principal_id,
    created_at: iso(row.created_at),
    simulated: false,
  };
}

function mapAcceptanceDecision(row: AcceptanceDecisionRow): AcceptanceDecisionRecord {
  return {
    id: row.id,
    artifact_version_id: row.artifact_version_id,
    decision: row.decision as AcceptanceDecisionRecord["decision"],
    reviewer_principal_id: row.reviewer_principal_id,
    criteria_revision: row.criteria_revision,
    reason: row.reason,
    verification_run_id: row.verification_run_id,
    created_at: iso(row.created_at),
    simulated: false,
  };
}

/**
 * coordination_responses has no response_kind column; the kind is derived from the
 * command that inserted the row (types.ts CoordinationResponseRecord).
 */
function mapCoordinationResponse(
  row: CoordinationResponseRow,
  responseKind: CoordinationResponseRecord["response_kind"],
): CoordinationResponseRecord {
  return {
    id: row.id,
    request_id: row.request_id,
    responder_principal_id: row.responder_principal_id,
    response_kind: responseKind,
    response_text: row.response_text,
    artifact_version_id: row.artifact_version_id,
    created_at: iso(row.created_at),
    simulated: false,
  };
}

// ---------------------------------------------------------------------------
// Gap-closing command shapes and helpers (task state machine + decision dossier)
// ---------------------------------------------------------------------------

/**
 * Task state machine (docs/implementation/02-domain-model-and-database.md §6): the allowed
 * edges are exactly these eight. Same-state transitions and every other pair are rejected
 * with TASK_TRANSITION_INVALID.
 */
const TASK_TRANSITION_EDGES: ReadonlySet<string> = new Set([
  "draft->ready",
  "ready->in_progress",
  "ready->blocked",
  "in_progress->blocked",
  "blocked->ready",
  "in_progress->submitted",
  "submitted->completed",
  "in_progress->canceled",
]);

function isAllowedTaskTransition(fromStatus: string, toStatus: string): boolean {
  return TASK_TRANSITION_EDGES.has(`${fromStatus}->${toStatus}`);
}

interface AcceptedVersionRow extends ArtifactVersionRow {
  artifact_name: string;
  artifact_type: string;
  acceptance_decision_id: string | null;
  reviewer_principal_id: string | null;
  acceptance_reason: string | null;
  accepted_at: Date | string | null;
}

interface DossierEvidenceRow {
  criterion_id: string;
  artifact_version_id: string;
  document_id: string | null;
  page_number: number | string | null;
  quote_text: string | null;
  locator: string | null;
  original_filename: string | null;
}

interface DossierOpenRequestRow {
  id: string;
  title: string;
  state: string;
  target_space_id: string;
}

interface DossierBlockedTaskRow {
  id: string;
  title: string;
  status: string;
}

interface DossierPendingDecisionRow {
  acceptance_decision_id: string;
  artifact_version_id: string;
  decision: string;
  reason: string;
  created_at: Date | string;
}

interface DossierVerificationRunRow {
  id: string;
  artifact_version_id: string;
  result: string;
  check_set_id: string;
  check_set_revision: string;
  completed_at: Date | string | null;
}

interface DossierHumanDecisionRow {
  acceptance_decision_id: string;
  artifact_version_id: string;
  decision: string;
  reviewer_principal_id: string;
  reviewer_display_name: string | null;
  reason: string;
  created_at: Date | string;
}

/** Explicit limitations carried by every dossier (doc 10 §3F: limitations/disclaimer). */
const DOSSIER_LIMITATIONS: readonly string[] = [
  "Verification is structural and integrity-bound only: a valid page anchor proves the quoted passage occurs on the cited document page, and the integrity check proves the stored page text and document bytes still match the sha256 recorded at extraction and upload. It does not certify truth, authenticity, compliance or correct interpretation; currency is reported separately from an optional document date and never fails a run.",
  "This dossier is composed exclusively from accepted artifact versions; draft, submitted, under_review, revision_requested and rejected versions are excluded.",
  "Unresolved items are listed explicitly and are never averaged as zero or collapsed into a score: open requests, blocked tasks, uncovered criteria and pending decisions remain visible gaps.",
  "There is no deterministic conflict detection: contradicting sources or statements are not automatically reconciled or flagged by this composition.",
];

const DOSSIER_DISCLAIMER =
  "Demonstration dossier — this is a buildathon demonstration artefact, not legal, security or investment advice. Where the goal's source documents are real public documents, every quote is anchored to the vendor's own published page.";

/** Deterministic markdown rendering of a composed dossier (doc 10 §3F). */
function renderDecisionDossierMarkdown(
  content: Omit<DecisionDossierContent, "markdown">,
): string {
  const lines: string[] = [];
  lines.push(`# Decision dossier — ${content.goal.title}`);
  lines.push("");
  lines.push("## Executive summary");
  lines.push("");
  lines.push(content.executive_summary);
  lines.push("");
  lines.push(`- Goal: ${content.goal.title}`);
  lines.push(`- Objective: ${content.goal.objective}`);
  lines.push(`- Criteria revision: ${content.goal.criteria_revision}`);
  lines.push(
    `- Basis: accepted versions only (${content.accepted_versions.length} accepted artifact version(s))`,
  );
  lines.push(`- Assembled by principal: ${content.assembled_by_principal_id}`);
  lines.push(`- Generated at: ${content.generated_at}`);
  lines.push("");
  lines.push("## Criteria");
  lines.push("");
  for (const criterion of content.criteria) {
    lines.push(`### ${criterion.title} (${criterion.criterion_id}) — ${criterion.state}`);
    if (criterion.evidence.length === 0) {
      lines.push("- no valid evidence in accepted versions");
    } else {
      for (const anchor of criterion.evidence) {
        const source = anchor.document_filename ?? anchor.document_id;
        lines.push(
          `- "${anchor.quote_text}" — ${source} p.${anchor.page_number} (version ${anchor.artifact_version_id})`,
        );
      }
    }
    lines.push("");
  }
  lines.push("## Unresolved items");
  lines.push("");
  lines.push(
    `- Open requests: ${
      content.unresolved.open_requests.length === 0
        ? "none"
        : String(content.unresolved.open_requests.length)
    }`,
  );
  for (const request of content.unresolved.open_requests) {
    lines.push(`  - ${request.title} (${request.state}, target space ${request.target_space_id})`);
  }
  lines.push(
    `- Blocked tasks: ${
      content.unresolved.blocked_tasks.length === 0
        ? "none"
        : String(content.unresolved.blocked_tasks.length)
    }`,
  );
  for (const task of content.unresolved.blocked_tasks) {
    lines.push(`  - ${task.title} (${task.status})`);
  }
  lines.push(
    `- Uncovered required criteria: ${
      content.unresolved.uncovered_criteria.length === 0
        ? "none"
        : content.unresolved.uncovered_criteria.join(", ")
    }`,
  );
  lines.push(
    `- Pending decisions: ${
      content.unresolved.pending_decisions.length === 0
        ? "none"
        : String(content.unresolved.pending_decisions.length)
    }`,
  );
  for (const decision of content.unresolved.pending_decisions) {
    lines.push(
      `  - ${decision.decision} on version ${decision.artifact_version_id}: ${decision.reason}`,
    );
  }
  lines.push(
    `- Unverified evidence anchors excluded: ${content.unresolved.unverified_anchor_count}`,
  );
  lines.push("");
  lines.push("## Verification results");
  lines.push("");
  if (content.verification_runs.length === 0) {
    lines.push("- none");
  } else {
    for (const run of content.verification_runs) {
      lines.push(
        `- ${run.result} — ${run.check_set_id} ${run.check_set_revision} (version ${run.artifact_version_id}, completed ${run.completed_at ?? "unknown"})`,
      );
    }
  }
  lines.push("");
  lines.push("## Evidence warnings");
  lines.push("");
  if (content.evidence_warnings.length === 0) {
    lines.push("- none");
  } else {
    for (const warning of content.evidence_warnings) {
      lines.push(`- [${warning.kind}] ${warning.message}`);
    }
  }
  lines.push("");
  lines.push("## Human decisions");
  lines.push("");
  if (content.human_decisions.length === 0) {
    lines.push("- none");
  } else {
    for (const decision of content.human_decisions) {
      lines.push(
        `- ${decision.decision} — ${
          decision.reviewer_display_name ?? decision.reviewer_principal_id
        } (version ${decision.artifact_version_id}, ${decision.created_at}): ${decision.reason}`,
      );
    }
  }
  lines.push("");
  lines.push("## Limitations");
  lines.push("");
  for (const limitation of content.limitations) {
    lines.push(`- ${limitation}`);
  }
  lines.push("");
  lines.push(content.disclaimer);
  return lines.join("\n");
}

/**
 * Parses a stored dossier JSON payload. Returns null when the bytes are not a
 * spacecoord.dossier.v1 document so callers can answer 503 instead of serving garbage.
 */
function parseDecisionDossierContent(text: string): DecisionDossierContent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (
    record.schema_version !== "spacecoord.dossier.v1" ||
    typeof record.markdown !== "string" ||
    !Array.isArray(record.criteria) ||
    !Array.isArray(record.accepted_versions)
  ) {
    return null;
  }
  return parsed as DecisionDossierContent;
}

// ---------------------------------------------------------------------------
// Error mapping — never leak SQL text, params or credentials
// ---------------------------------------------------------------------------

const UNAVAILABLE_CODES = new Set([
  "28P01",
  "28000",
  "3D000",
  "53300",
  "57P03",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "EAI_AGAIN",
]);

function errorCode(error: unknown): string | undefined {
  if (error !== null && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

/**
 * Migration-001 guard triggers raise exceptions with stable prefixes (sqlstate P0001,
 * which the generic mapping below would otherwise downgrade to a 503). Every command
 * pre-validates the same rules; this mapping is the defence-in-depth net so a trigger
 * failure surfaces as a stable StoreError code instead.
 */
const TRIGGER_ERROR_ENTRIES: Array<{
  prefix: string;
  code: StoreError["code"];
  message: string;
  httpStatus: number;
}> = [
  {
    prefix: "TASK_ASSIGNEE_NOT_MEMBER",
    code: "ASSIGNEE_NOT_MEMBER",
    message: "Assignee must hold an active membership in the task's Source Space (or its Goal Space).",
    httpStatus: 422,
  },
  {
    prefix: "DEPENDENCY_CYCLE",
    code: "DEPENDENCY_CYCLE",
    message: "The dependency would create a cycle in the required-dependency graph.",
    httpStatus: 422,
  },
  {
    prefix: "DEPENDENCY_SCOPE",
    code: "DEPENDENCY_SCOPE",
    message: "The dependency prerequisite is not in scope for this Goal Space.",
    httpStatus: 422,
  },
  {
    prefix: "DEPENDENCY_PREREQUISITE_NOT_FOUND",
    code: "DEPENDENCY_PREREQUISITE_NOT_FOUND",
    message: "The dependency prerequisite does not exist.",
    httpStatus: 422,
  },
  {
    prefix: "ACCEPTANCE_INVALID_STATE",
    code: "ARTIFACT_VERSION_STATE_INVALID",
    message: "Acceptance requires a submitted or under_review artifact version.",
    httpStatus: 409,
  },
  {
    prefix: "ACCEPTANCE_VERIFICATION_MISMATCH",
    code: "ACCEPTANCE_VERIFICATION_MISMATCH",
    message:
      "Referenced verification run does not exist or belongs to a different artifact version.",
    httpStatus: 422,
  },
  {
    prefix: "ACCEPTANCE_REVIEWER_NOT_HUMAN",
    code: "ACCEPTANCE_REVIEWER_NOT_HUMAN",
    message:
      "Acceptance must be recorded by a human or system policy principal, not an agent.",
    httpStatus: 403,
  },
  {
    prefix: "EVIDENCE_SCOPE",
    code: "VALIDATION_FAILED",
    message: "Evidence document must belong to the same Goal Space as the artifact version.",
    httpStatus: 422,
  },
];

function mapTriggerError(error: unknown): StoreError | null {
  if (!(error instanceof Error)) return null;
  const message = error.message ?? "";
  for (const entry of TRIGGER_ERROR_ENTRIES) {
    if (message.startsWith(entry.prefix)) {
      return new StoreError(
        entry.code,
        `${entry.message} (database guard)`,
        entry.httpStatus,
        { guard: entry.prefix },
      );
    }
  }
  return null;
}

function mapDbError(operation: string, error: unknown): StoreError {
  if (error instanceof StoreError) return error;
  const triggered = mapTriggerError(error);
  if (triggered) return triggered;
  const code = errorCode(error);
  if (code && (UNAVAILABLE_CODES.has(code) || code.startsWith("08"))) {
    return new StoreError(
      "BACKEND_UNAVAILABLE",
      "Live database is unreachable or rejected the connection.",
      503,
      { operation, cause_code: code },
    );
  }
  if (code && (code.startsWith("22") || code.startsWith("23"))) {
    return new StoreError(
      "DATABASE_CONSTRAINT_VIOLATION",
      "The database rejected the write because it violated an integrity constraint.",
      409,
      { operation, sqlstate: code },
    );
  }
  // Log the operation + code only; never the message (it can contain row values).
  console.error(
    `[store] database error operation=${operation} code=${code ?? "UNKNOWN"} name=${
      error instanceof Error ? error.name : "UnknownError"
    }`,
  );
  return new StoreError("BACKEND_UNAVAILABLE", "Live database operation failed.", 503, {
    operation,
    cause_code: code ?? "UNKNOWN",
  });
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

async function insertEvent(
  tx: DbExecutor,
  input: {
    organizationId: string;
    goalId: string;
    sourceSpaceId?: string | null;
    targetSpaceId?: string | null;
    actorPrincipalId: string | null;
    actorType: "human" | "agent" | "system";
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    traceId: string;
    idempotencyKey: string | null;
    data: Record<string, unknown>;
  },
): Promise<DomainEventRecord> {
  const result = await tx.query<EventRow>(
    `insert into domain_events (
       schema_version, organization_id, goal_id, source_space_id, target_space_id,
       actor_principal_id, actor_type, event_type, aggregate_type, aggregate_id,
       trace_id, correlation_id, causation_id, idempotency_key, visibility, data, occurred_at
     ) values (
       '1.0', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, null, null, $11,
       'goal_participants', $12::jsonb, now()
     )
     returning *`,
    [
      input.organizationId,
      input.goalId,
      input.sourceSpaceId ?? null,
      input.targetSpaceId ?? null,
      input.actorPrincipalId,
      input.actorType,
      input.eventType,
      input.aggregateType,
      input.aggregateId,
      input.traceId,
      input.idempotencyKey,
      JSON.stringify(input.data),
    ],
  );
  const row = result.rows[0];
  if (!row) throw new Error("domain_events insert returned no row");
  return mapEvent(row);
}

async function insertSystemEvent(
  tx: DbExecutor,
  input: {
    organizationId: string;
    goalId: string;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    data: Record<string, unknown>;
  },
): Promise<DomainEventRecord> {
  return insertEvent(tx, {
    ...input,
    actorPrincipalId: null,
    actorType: "system",
    traceId: crypto.randomUUID(),
    idempotencyKey: null,
  });
}

async function selectDocumentById(
  executor: DbExecutor,
  documentId: string,
  organizationId?: string,
): Promise<DocumentRecord | null> {
  const result =
    organizationId === undefined
      ? await executor.query<DocumentRow>(
          `select d.*,
                  (select count(*)::int from document_pages p where p.document_id = d.id) as page_count
             from documents d
            where d.id = $1`,
          [documentId],
        )
      : await executor.query<DocumentRow>(
          `select d.*,
                  (select count(*)::int from document_pages p where p.document_id = d.id) as page_count
             from documents d
            where d.id = $1 and d.organization_id = $2`,
          [documentId, organizationId],
        );
  const row = result.rows[0];
  return row ? mapDocument(row) : null;
}

async function selectUploadEventForDocument(
  executor: DbExecutor,
  documentId: string,
): Promise<DomainEventRecord | null> {
  const result = await executor.query<EventRow>(
    `select * from domain_events
      where aggregate_type = 'document' and aggregate_id = $1 and event_type = 'document.uploaded'
      order by event_seq asc
      limit 1`,
    [documentId],
  );
  const row = result.rows[0];
  return row ? mapEvent(row) : null;
}

function idempotencyConflict(operation: string): StoreError {
  return new StoreError(
    "IDEMPOTENCY_KEY_REUSED",
    "Idempotency-Key was already used with a different request body for this operation.",
    409,
    { operation },
  );
}

// ---------------------------------------------------------------------------
// Store factory
// ---------------------------------------------------------------------------

const NO_DATA_DEFINITIONS = {
  acknowledgement_latency: "Request creation → first valid acknowledgement",
  blocked_duration: "Time a task remains blocked by an unresolved dependency",
  evidence_completeness:
    "Required criteria with valid mapped evidence ÷ total required criteria",
} as const;

function noDataMetric(definition: string): MetricView {
  return {
    definition,
    value_seconds: null,
    sample_size: 0,
    denominator: 0,
    freshness: null,
    state: "no_data",
  };
}

/** Postgres numerics arrive as strings; medians are reported to millisecond precision. */
function roundSeconds(value: string | number): number {
  return Math.round(Number(value) * 1000) / 1000;
}

/**
 * The live store implements the execution surface, self-serve account provisioning, membership
 * management (per-Space authorization surface) and account security (verification, reset).
 */
export interface LiveStore
  extends ExecutionStore,
    AccountProvisioningStore,
    MembershipStore,
    AccountSecurityStore {}

/**
 * Tenant guard for command targets: the target row must belong to the caller's organization.
 * Capabilities are org-wide role grants (lib/auth.ts maps memberships to capability strings
 * without per-object scoping), so without this check any member of any organization — a fresh
 * self-serve signup holds `owner` in its own workspace — could act on another tenant's object
 * by id. A cross-tenant id answers as "not found or not visible" (404) so other tenants' ids
 * are never confirmed. Backed in SQL by the composite (goal_id, organization_id) foreign keys.
 */
function assertTenant(
  organizationId: string | null | undefined,
  ctx: CommandContext,
  code: StoreErrorCode,
  message: string,
  details: Record<string, unknown>,
): void {
  if (organizationId !== ctx.organizationId) {
    throw new StoreError(code, message, 404, details);
  }
}


/**
 * Per-Space authorization boundary (2026-12-20). Capabilities say WHAT a principal may do;
 * the membership row says WHERE: a membership carries a Goal Space (goal_id, NOT NULL) and
 * optionally a Source Space (source_space_id). A null source_space_id covers the whole Goal
 * Space; a non-null one covers only that Source Space.
 *
 * Checked from the database on every command (not from the token's grants) so a revoked or
 * narrowed membership takes effect on the next request. The session layer (lib/auth.ts
 * principalCoversScope) enforces the same rule for handlers that do not go through a store
 * command (document extraction).
 *
 * - A principal with NO active membership in the organization is the self-serve bootstrap
 *   (the session layer grants it goal.create only) or an internal fixture context: allowed
 *   here, gated at the handler's capability check.
 * - Otherwise a membership must cover the target Goal Space and Source Space and its role
 *   must grant the capability; anything else is 403 FORBIDDEN with the scope in details.
 */
async function assertScope(
  executor: DbExecutor,
  ctx: CommandContext,
  capability: string,
  goalId: string,
  sourceSpaceId: string | null,
): Promise<void> {
  if (ctx.simulated) return;
  // Memberships are a human RBAC boundary. Agent principals are authorized by their
  // mandates and the execution rules, not by memberships, so they fall through here.
  const principal = await executor.query<{ principal_type: string }>(
    "select principal_type from principals where id = $1 and organization_id = $2",
    [ctx.principalId, ctx.organizationId],
  );
  if (principal.rows[0]?.principal_type === "agent") return;
  const result = await executor.query<{
    role: string;
    goal_id: string;
    source_space_id: string | null;
  }>(
    `select role, goal_id, source_space_id
       from memberships
      where principal_id = $1 and organization_id = $2 and status = 'active'`,
    [ctx.principalId, ctx.organizationId],
  );
  if (result.rows.length === 0) {
    // No active membership anywhere in the organization: the principal holds only the
    // bootstrap grant (goal.create), which never reaches a scoped command. Deny — a revoked
    // member (zero remaining grants) must not fall through as if it were a fresh signup.
    throw new StoreError(
      "FORBIDDEN",
      "Your role does not cover this operation in the target Source Space.",
      403,
      { capability, goal_id: goalId, source_space_id: sourceSpaceId },
    );
  }
  const covered = result.rows.some(
    (grant) =>
      grant.goal_id === goalId &&
      (grant.source_space_id === null || grant.source_space_id === sourceSpaceId) &&
      roleGrantsCapability(grant.role, capability),
  );
  if (!covered) {
    throw new StoreError(
      "FORBIDDEN",
      "Your role does not cover this operation in the target Source Space.",
      403,
      { capability, goal_id: goalId, source_space_id: sourceSpaceId },
    );
  }
}

/**
 * No privilege escalation through membership grants: the caller may only grant a role whose
 * capabilities are a subset of the caller's own capabilities at that scope (a wildcard
 * grantee role needs a wildcard caller). A bootstrap principal (no memberships) holds
 * nothing to grant from, so it is denied.
 */
async function assertCanGrantRole(
  executor: DbExecutor,
  ctx: CommandContext,
  goalId: string,
  sourceSpaceId: string | null,
  role: MembershipRole,
): Promise<void> {
  const result = await executor.query<{ role: string; goal_id: string; source_space_id: string | null }>(
    `select role, goal_id, source_space_id
       from memberships
      where principal_id = $1 and organization_id = $2 and status = 'active'`,
    [ctx.principalId, ctx.organizationId],
  );
  const callerCaps = new Set<string>();
  for (const grant of result.rows) {
    if (grant.goal_id !== goalId) continue;
    if (grant.source_space_id !== null && grant.source_space_id !== sourceSpaceId) continue;
    for (const capability of ROLE_CAPABILITIES[grant.role] ?? []) callerCaps.add(capability);
  }
  const targetCaps = ROLE_CAPABILITIES[role] ?? [];
  const escalates =
    !callerCaps.has("*") &&
    (targetCaps.includes("*") || targetCaps.some((capability) => !callerCaps.has(capability)));
  if (escalates) {
    throw new StoreError(
      "FORBIDDEN",
      "You cannot grant a role with capabilities you do not hold at this scope.",
      403,
      { reason: "role_escalation", role, goal_id: goalId, source_space_id: sourceSpaceId },
    );
  }
}

function mapMembershipRow(row: {
  id: string;
  organization_id: string;
  goal_id: string;
  source_space_id: string | null;
  principal_id: string;
  email: string | null;
  display_name: string;
  role: MembershipRole;
  status: "active" | "revoked";
  granted_by_principal_id: string;
  created_at: Date | string;
  revoked_at: Date | string | null;
}): MembershipRecord {
  return {
    id: row.id,
    organization_id: row.organization_id,
    goal_id: row.goal_id,
    source_space_id: row.source_space_id,
    principal_id: row.principal_id,
    email: row.email,
    display_name: row.display_name,
    role: row.role,
    status: row.status,
    granted_by_principal_id: row.granted_by_principal_id,
    created_at: typeof row.created_at === "string" ? row.created_at : row.created_at.toISOString(),
    revoked_at:
      row.revoked_at === null
        ? null
        : typeof row.revoked_at === "string"
          ? row.revoked_at
          : row.revoked_at.toISOString(),
  };
}


function buildLiveStore(resolveDb: () => DbClient): LiveStore {
  async function withDb<T>(
    operation: string,
    work: (db: DbClient) => Promise<T>,
  ): Promise<T> {
    let db: DbClient;
    try {
      db = resolveDb();
    } catch (error) {
      throw mapDbError(operation, error);
    }
    try {
      return await work(db);
    } catch (error) {
      throw mapDbError(operation, error);
    }
  }

  return {
    kind: "live",

    async createGoal(
      input: GoalCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<GoalRecord>> {
      return withDb("createGoal", (db) =>
        db.transaction(async (tx) => {
          const operation = "goal.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, input),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<GoalRecord>;

          // Email verification gate: an unverified account may hold ONE Goal Space (its
          // first). Creating a second one requires a verified email address.
          if (!ctx.simulated) {
            const verification = await tx.query<{ email_verified_at: Date | string | null }>(
              "select email_verified_at from principals where id = $1 and organization_id = $2",
              [ctx.principalId, ctx.organizationId],
            );
            const verified = verification.rows[0]?.email_verified_at !== null && verification.rows[0] !== undefined;
            if (!verified) {
              const owned = await tx.query<{ count: number }>(
                "select count(*)::int as count from goal_spaces where owner_principal_id = $1 and organization_id = $2",
                [ctx.principalId, ctx.organizationId],
              );
              if (Number(owned.rows[0]?.count ?? 0) >= 1) {
                throw new StoreError(
                  "EMAIL_VERIFICATION_REQUIRED",
                  "Verify your email address to create more than one Goal Space.",
                  403,
                  { principal_id: ctx.principalId },
                );
              }
            }
          }

          const definition = input.definition_of_done.map((criterion) => ({
            id: criterion.id,
            title: criterion.title,
            mandatory: criterion.mandatory,
          }));
          const inserted = await tx.query<GoalRow>(
            `insert into goal_spaces (
               organization_id, owner_principal_id, title, objective,
               constraints_json, definition_of_done, criteria_revision, status
             ) values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 'v1', 'draft')
             returning *`,
            [
              ctx.organizationId,
              ctx.principalId,
              input.title,
              input.objective,
              JSON.stringify(input.constraints ?? []),
              JSON.stringify(definition),
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("goal_spaces insert returned no row");
          const goal = mapGoal(row);
          // The creator becomes the goal's owner (same row the seeder writes): capabilities
          // are membership-derived, so without this a freshly signed-up principal could
          // create a goal and then do nothing inside it. Idempotent via the partial unique
          // index memberships_goal_scope_unique.
          await tx.query(
            `insert into memberships (
               organization_id, goal_id, source_space_id, principal_id, role, status,
               granted_by_principal_id
             ) select $1, $2, null, $3, 'owner', 'active', $3
              where not exists (
                select 1 from memberships
                 where goal_id = $2 and principal_id = $3
                   and source_space_id is null and status = 'active' and role = 'owner'
              )`,
            [ctx.organizationId, goal.id, ctx.principalId],
          );
          const event = await insertEvent(tx, {
            organizationId: ctx.organizationId,
            goalId: goal.id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "goal.created",
            aggregateType: "goal_space",
            aggregateId: goal.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goal.id,
              title: goal.title,
              status: goal.status,
              criteria_revision: goal.criteria_revision,
              definition_of_done_count: goal.definition_of_done.length,
              mandatory_criteria_count: goal.definition_of_done.filter((c) => c.mandatory).length,
              simulated: false,
            },
          });
          const result: CommandResult<GoalRecord> = { data: goal, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async getGoal(goalId: string, organizationId?: string): Promise<GoalRecord | null> {
      return withDb("getGoal", async (db) => {
        const result =
          organizationId === undefined
            ? await db.query<GoalRow>("select * from goal_spaces where id = $1", [goalId])
            : await db.query<GoalRow>(
                "select * from goal_spaces where id = $1 and organization_id = $2",
                [goalId, organizationId],
              );
        const row = result.rows[0];
        return row ? mapGoal(row) : null;
      });
    },

    async createSourceSpace(
      goalId: string,
      input: SourceSpaceCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<SourceSpaceRecord>> {
      return withDb("createSourceSpace", (db) =>
        db.transaction(async (tx) => {
          const operation = "space.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goalId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as CommandResult<SourceSpaceRecord>;
          }

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(goalResult.rows[0].organization_id, ctx, "GOAL_NOT_FOUND", "Goal Space not found or not visible.", { goal_id: goalId });
          await assertScope(tx, ctx, "space.create", goalId, null);

          const parentSpaceId = input.parent_space_id ?? null;
          if (parentSpaceId !== null) {
            const parentResult = await tx.query<{
              id: string;
              goal_id: string;
              parent_space_id: string | null;
            }>("select id, goal_id, parent_space_id from source_spaces where id = $1", [
              parentSpaceId,
            ]);
            const parent = parentResult.rows[0];
            if (!parent || parent.goal_id !== goalId) {
              throw new StoreError(
                "PARENT_SPACE_INVALID",
                "parent_space_id must reference a Source Space in the same Goal Space.",
                422,
                { parent_space_id: parentSpaceId, goal_id: goalId },
              );
            }
            if (parent.parent_space_id !== null) {
              throw new StoreError(
                "PARENT_SPACE_DEPTH_EXCEEDED",
                "This MVP supports one child Source Space level only.",
                422,
                { parent_space_id: parentSpaceId },
              );
            }
          }

          const contextPolicy = input.context_policy ?? {
            read_goal_context: true,
            read_other_drafts: false,
          };
          const inserted = await tx.query<SourceSpaceRow>(
            `insert into source_spaces (
               organization_id, goal_id, parent_space_id, name, purpose,
               responsibility_statement, context_policy, lifecycle_status, created_by_principal_id
             ) values ($1, $2, $3, $4, $5, $6, $7::jsonb, 'draft', $8)
             returning *`,
            [
              ctx.organizationId,
              goalId,
              parentSpaceId,
              input.name,
              input.purpose,
              input.responsibility_statement,
              JSON.stringify(contextPolicy),
              ctx.principalId,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("source_spaces insert returned no row");
          const space = mapSourceSpace(row);
          const event = await insertEvent(tx, {
            organizationId: ctx.organizationId,
            goalId,
            sourceSpaceId: space.id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "source_space.created",
            aggregateType: "source_space",
            aggregateId: space.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goalId,
              source_space_id: space.id,
              name: space.name,
              lifecycle_status: space.lifecycle_status,
              parent_space_id: space.parent_space_id,
              simulated: false,
            },
          });
          const result: CommandResult<SourceSpaceRecord> = { data: space, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async createAgentPrincipal(
      goalId: string,
      input: AgentCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<AgentPrincipalRecord>> {
      return withDb("createAgentPrincipal", (db) =>
        db.transaction(async (tx) => {
          const operation = "agent.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goalId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as CommandResult<AgentPrincipalRecord>;
          }

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(
            goalResult.rows[0].organization_id,
            ctx,
            "GOAL_NOT_FOUND",
            "Goal Space not found or not visible.",
            { goal_id: goalId },
          );
          await assertScope(tx, ctx, "agent.create", goalId, null);

          const inserted = await tx.query<{
            id: string;
            organization_id: string;
            principal_type: "agent";
            display_name: string;
            status: "active";
            created_at: string | Date;
          }>(
            `insert into principals (organization_id, principal_type, display_name, status)
             values ($1, 'agent', $2, 'active')
             returning id, organization_id, principal_type, display_name, status, created_at`,
            [ctx.organizationId, input.display_name],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("principals insert returned no row");
          const agent: AgentPrincipalRecord = {
            id: row.id,
            organization_id: row.organization_id,
            principal_type: "agent",
            display_name: row.display_name,
            status: "active",
            created_at:
              typeof row.created_at === "string" ? row.created_at : row.created_at.toISOString(),
            simulated: false,
          };
          const event = await insertEvent(tx, {
            organizationId: ctx.organizationId,
            goalId,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "agent_principal.created",
            aggregateType: "principal",
            aggregateId: agent.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goalId,
              agent_principal_id: agent.id,
              display_name: agent.display_name,
              simulated: false,
            },
          });
          const result: CommandResult<AgentPrincipalRecord> = { data: agent, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async createCoordinationRequest(
      input: CoordinationRequestCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationRequestRecord>> {
      return withDb("createCoordinationRequest", (db) =>
        db.transaction(async (tx) => {
          const operation = "coordination.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, input),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as CommandResult<CoordinationRequestRecord>;
          }

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [input.goal_id],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: input.goal_id,
            });
          }
          assertTenant(goalResult.rows[0].organization_id, ctx, "GOAL_NOT_FOUND", "Goal Space not found or not visible.", { goal_id: input.goal_id });
          await assertScope(tx, ctx, "coordination.create", input.goal_id, input.requester_space_id);
          const requesterResult = await tx.query<{ id: string; goal_id: string }>(
            "select id, goal_id from source_spaces where id = $1",
            [input.requester_space_id],
          );
          const requester = requesterResult.rows[0];
          if (!requester) {
            throw new StoreError(
              "SOURCE_SPACE_NOT_FOUND",
              "Requester Source Space not found or not visible.",
              404,
              { requester_space_id: input.requester_space_id },
            );
          }
          const targetResult = await tx.query<{ id: string; goal_id: string }>(
            "select id, goal_id from source_spaces where id = $1",
            [input.target_space_id],
          );
          const target = targetResult.rows[0];
          if (!target) {
            throw new StoreError(
              "SOURCE_SPACE_NOT_FOUND",
              "Target Source Space not found or not visible.",
              404,
              { target_space_id: input.target_space_id },
            );
          }
          if (requester.goal_id !== input.goal_id || target.goal_id !== input.goal_id) {
            throw new StoreError(
              "SPACE_NOT_IN_GOAL",
              "Requester and target Source Spaces must both belong to the stated Goal Space.",
              422,
              {
                goal_id: input.goal_id,
                requester_goal_id: requester.goal_id,
                target_goal_id: target.goal_id,
              },
            );
          }

          const inserted = await tx.query<CoordinationRequestRow>(
            `insert into coordination_requests (
               organization_id, goal_id, requester_space_id, target_space_id,
               requester_principal_id, request_type, title, description,
               required_output, linked_objects, state, trace_id
             ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, 'open', $11)
             returning *`,
            [
              ctx.organizationId,
              input.goal_id,
              input.requester_space_id,
              input.target_space_id,
              ctx.principalId,
              input.type,
              input.title,
              input.description,
              JSON.stringify(input.required_output),
              JSON.stringify(input.linked_objects ?? {}),
              ctx.traceId,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("coordination_requests insert returned no row");
          const request = mapCoordinationRequest(row);
          const event = await insertEvent(tx, {
            organizationId: ctx.organizationId,
            goalId: request.goal_id,
            sourceSpaceId: request.requester_space_id,
            targetSpaceId: request.target_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "coordination_request.created",
            aggregateType: "coordination_request",
            aggregateId: request.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: request.goal_id,
              coordination_request_id: request.id,
              requester_space_id: request.requester_space_id,
              target_space_id: request.target_space_id,
              request_type: request.request_type,
              state: request.state,
              simulated: false,
            },
          });
          const result: CommandResult<CoordinationRequestRecord> = { data: request, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async createTask(
      goalId: string,
      sourceSpaceId: string,
      input: TaskCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<TaskRecord>> {
      return withDb("createTask", (db) =>
        db.transaction(async (tx) => {
          const operation = "task.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goalId, sourceSpaceId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<TaskRecord>;

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [goalId],
          );
          const goal = goalResult.rows[0];
          if (!goal) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(goal.organization_id, ctx, "GOAL_NOT_FOUND", "Goal Space not found or not visible.", { goal_id: goalId });
          await assertScope(tx, ctx, "task.create", goalId, sourceSpaceId);
          const spaceResult = await tx.query<{ id: string; goal_id: string }>(
            "select id, goal_id from source_spaces where id = $1",
            [sourceSpaceId],
          );
          const space = spaceResult.rows[0];
          if (!space) {
            throw new StoreError("SOURCE_SPACE_NOT_FOUND", "Source Space not found or not visible.", 404, {
              source_space_id: sourceSpaceId,
            });
          }
          if (space.goal_id !== goalId) {
            throw new StoreError(
              "SOURCE_SPACE_GOAL_MISMATCH",
              "source_space_id must reference a Source Space in the same Goal Space.",
              422,
              { source_space_id: sourceSpaceId, goal_id: goalId },
            );
          }

          if (input.mandate_id !== undefined && input.mandate_id !== null) {
            const mandateResult = await tx.query<{
              id: string;
              goal_id: string;
              source_space_id: string;
              status: string;
            }>("select id, goal_id, source_space_id, status from mandates where id = $1", [
              input.mandate_id,
            ]);
            const mandate = mandateResult.rows[0];
            if (!mandate) {
              throw new StoreError("MANDATE_NOT_FOUND", "Mandate not found or not visible.", 404, {
                mandate_id: input.mandate_id,
              });
            }
            if (mandate.status !== "active") {
              throw new StoreError(
                "MANDATE_NOT_ACTIVE",
                `Task execution requires an active mandate (current: ${mandate.status}).`,
                422,
                { mandate_id: mandate.id, status: mandate.status },
              );
            }
            if (mandate.goal_id !== goalId || mandate.source_space_id !== sourceSpaceId) {
              throw new StoreError(
                "MANDATE_SCOPE_DENIED",
                "The mandate is not scoped to this Source Space.",
                422,
                { mandate_id: mandate.id, source_space_id: sourceSpaceId },
              );
            }
          }

          const criteria = (input.acceptance_criteria ?? []).map((criterion) => ({
            id: criterion.id,
            title: criterion.title,
            ...(criterion.description === undefined ? {} : { description: criterion.description }),
            mandatory: criterion.mandatory,
          }));
          // task_assignee_membership_guard (migration 001) is the assignee backstop; its
          // exception maps to ASSIGNEE_NOT_MEMBER via mapTriggerError.
          const inserted = await tx.query<TaskRow>(
            `insert into tasks (
               organization_id, goal_id, source_space_id, title, description,
               assignee_principal_id, mandate_id, acceptance_criteria, priority, due_at,
               status, created_by_principal_id
             ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, 'draft', $11)
             returning *`,
            [
              goal.organization_id,
              goalId,
              sourceSpaceId,
              input.title,
              input.description ?? "",
              input.assignee_principal_id ?? null,
              input.mandate_id ?? null,
              JSON.stringify(criteria),
              input.priority ?? "normal",
              input.due_at ?? null,
              ctx.principalId,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("tasks insert returned no row");
          const task = mapTask(row);
          const event = await insertEvent(tx, {
            organizationId: goal.organization_id,
            goalId,
            sourceSpaceId,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "task.created",
            aggregateType: "task",
            aggregateId: task.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goalId,
              source_space_id: sourceSpaceId,
              task_id: task.id,
              title: task.title,
              status: task.status,
              simulated: false,
            },
          });
          const result: CommandResult<TaskRecord> = { data: task, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async createDependency(
      goalId: string,
      input: DependencyCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<DependencyRecord>> {
      return withDb("createDependency", (db) =>
        db.transaction(async (tx) => {
          const operation = "dependency.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goalId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<DependencyRecord>;

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [goalId],
          );
          const goal = goalResult.rows[0];
          if (!goal) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(goal.organization_id, ctx, "GOAL_NOT_FOUND", "Goal Space not found or not visible.", { goal_id: goalId });
          const dependentResult = await tx.query<TaskRow>(
            "select * from tasks where id = $1 and goal_id = $2",
            [input.dependent_task_id, goalId],
          );
          const dependent = dependentResult.rows[0];
          if (!dependent) {
            throw new StoreError(
              "TASK_NOT_FOUND",
              "Dependent task not found in this Goal Space.",
              404,
              { dependent_task_id: input.dependent_task_id, goal_id: goalId },
            );
          }
          await assertScope(tx, ctx, "dependency.create", goalId, dependent.source_space_id);

          // Prerequisite existence/scope by type (doc 05 §8).
          if (input.prerequisite_type === "task") {
            const prereqResult = await tx.query<{ id: string; goal_id: string }>(
              "select id, goal_id from tasks where id = $1",
              [input.prerequisite_id],
            );
            const prereq = prereqResult.rows[0];
            if (!prereq) {
              throw new StoreError(
                "PREREQUISITE_NOT_FOUND",
                "Prerequisite task not found.",
                404,
                { prerequisite_id: input.prerequisite_id },
              );
            }
            if (prereq.goal_id !== goalId) {
              throw new StoreError(
                "DEPENDENCY_SCOPE",
                "A task prerequisite must belong to the same Goal Space.",
                422,
                { prerequisite_id: input.prerequisite_id, goal_id: goalId },
              );
            }
          } else if (input.prerequisite_type === "coordination_request") {
            const prereqResult = await tx.query<{ id: string; goal_id: string }>(
              "select id, goal_id from coordination_requests where id = $1",
              [input.prerequisite_id],
            );
            const prereq = prereqResult.rows[0];
            if (!prereq || prereq.goal_id !== goalId) {
              throw new StoreError(
                "PREREQUISITE_NOT_FOUND",
                "Prerequisite coordination request not found in this Goal Space.",
                404,
                { prerequisite_id: input.prerequisite_id },
              );
            }
          } else if (input.prerequisite_type === "artifact_version") {
            const prereqResult = await tx.query<{ id: string }>(
              "select id from artifact_versions where id = $1",
              [input.prerequisite_id],
            );
            if (!prereqResult.rows[0]) {
              throw new StoreError(
                "PREREQUISITE_NOT_FOUND",
                "Prerequisite artifact version not found.",
                404,
                { prerequisite_id: input.prerequisite_id },
              );
            }
          } else {
            const prereqResult = await tx.query<{ id: string }>(
              "select id from acceptance_decisions where id = $1",
              [input.prerequisite_id],
            );
            if (!prereqResult.rows[0]) {
              throw new StoreError(
                "PREREQUISITE_NOT_FOUND",
                "Prerequisite acceptance decision not found.",
                404,
                { prerequisite_id: input.prerequisite_id },
              );
            }
          }

          // dependency_integrity_guard (cycle/scope/prerequisite) maps via mapTriggerError.
          const inserted = await tx.query<DependencyRow>(
            `insert into dependencies (
               organization_id, goal_id, dependent_task_id, prerequisite_type, prerequisite_id,
               dependency_kind, state, created_by_principal_id
             ) values ($1, $2, $3, $4, $5, $6, 'pending', $7)
             returning *`,
            [
              goal.organization_id,
              goalId,
              input.dependent_task_id,
              input.prerequisite_type,
              input.prerequisite_id,
              input.dependency_kind ?? "required",
              ctx.principalId,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("dependencies insert returned no row");
          const dependency = mapDependency(row);
          const event = await insertEvent(tx, {
            organizationId: goal.organization_id,
            goalId,
            sourceSpaceId: dependent.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "dependency.created",
            aggregateType: "dependency",
            aggregateId: dependency.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goalId,
              dependency_id: dependency.id,
              dependent_task_id: dependency.dependent_task_id,
              prerequisite_type: dependency.prerequisite_type,
              prerequisite_id: dependency.prerequisite_id,
              dependency_kind: dependency.dependency_kind,
              state: dependency.state,
              simulated: false,
            },
          });

          // A required pending dependency blocks the dependent task (doc 05 §8).
          const blockableStatuses = ["draft", "ready", "in_progress"];
          if (dependency.dependency_kind === "required" && blockableStatuses.includes(dependent.status)) {
            const blocked = await tx.query<TaskRow>(
              `update tasks
                  set status = 'blocked', updated_at = now()
                where id = $1 and status = any($2)
                returning *`,
              [dependent.id, blockableStatuses],
            );
            const blockedTask = blocked.rows[0];
            if (blockedTask) {
              await insertEvent(tx, {
                organizationId: goal.organization_id,
                goalId,
                sourceSpaceId: blockedTask.source_space_id,
                actorPrincipalId: ctx.principalId,
                actorType: "human",
                eventType: "task.blocked",
                aggregateType: "task",
                aggregateId: blockedTask.id,
                traceId: ctx.traceId,
                idempotencyKey: ctx.idempotencyKey,
                data: {
                  goal_id: goalId,
                  source_space_id: blockedTask.source_space_id,
                  task_id: blockedTask.id,
                  dependency_id: dependency.id,
                  from_status: dependent.status,
                  to_status: "blocked",
                  simulated: false,
                },
              });
            }
          }

          const result: CommandResult<DependencyRecord> = { data: dependency, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async transitionTask(
      taskId: string,
      input: TaskTransitionInput,
      ctx: CommandContext,
    ): Promise<CommandResult<TaskRecord>> {
      return withDb("transitionTask", (db) =>
        db.transaction(async (tx) => {
          const operation = "task.transition";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { task_id: taskId, ...input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<TaskRecord>;

          const currentResult = await tx.query<TaskRow>(
            "select * from tasks where id = $1 for update",
            [taskId],
          );
          const current = currentResult.rows[0];
          if (!current) {
            throw new StoreError("TASK_NOT_FOUND", "Task not found or not visible.", 404, {
              task_id: taskId,
            });
          }
          assertTenant(current.organization_id, ctx, "TASK_NOT_FOUND", "Task not found or not visible.", { task_id: taskId });
          await assertScope(tx, ctx, "task.transition", current.goal_id, current.source_space_id);

          const fromStatus = current.status;
          const toStatus = input.status;
          if (!isAllowedTaskTransition(fromStatus, toStatus)) {
            throw new StoreError(
              "TASK_TRANSITION_INVALID",
              `Task transition ${fromStatus} → ${toStatus} is not permitted by the task state machine (doc 02 §6).`,
              409,
              { task_id: taskId, from_status: fromStatus, to_status: toStatus },
            );
          }

          // blocked → ready requires every required dependency to be resolved (doc 05 §8).
          if (fromStatus === "blocked" && toStatus === "ready") {
            const pendingResult = await tx.query<{ count: number }>(
              `select count(*)::int as count
                 from dependencies
                where dependent_task_id = $1
                  and dependency_kind = 'required'
                  and state = 'pending'`,
              [taskId],
            );
            const pendingRequired = pendingResult.rows[0]?.count ?? 0;
            if (pendingRequired > 0) {
              throw new StoreError(
                "TASK_STILL_BLOCKED",
                `Task still has ${pendingRequired} pending required ${
                  pendingRequired === 1 ? "dependency" : "dependencies"
                }; it cannot return to ready.`,
                409,
                { task_id: taskId, pending_required_dependencies: pendingRequired },
              );
            }
          }

          // submitted → completed requires at least one accepted artifact version for the task.
          if (fromStatus === "submitted" && toStatus === "completed") {
            const acceptedResult = await tx.query<{ id: string }>(
              `select av.id
                 from artifact_versions av
                 join artifacts a on a.id = av.artifact_id
                where a.task_id = $1 and av.status = 'accepted'
                limit 1`,
              [taskId],
            );
            if (!acceptedResult.rows[0]) {
              throw new StoreError(
                "TASK_NOT_COMPLETABLE",
                "A task can only be completed when it has at least one accepted artifact version.",
                409,
                { task_id: taskId },
              );
            }
          }

          // Side effects: started_at on first in_progress, completed_at on completed
          // (tasks check: completed requires completed_at and completed_at >= started_at).
          const updatedResult = await tx.query<TaskRow>(
            `update tasks
                set status = $2,
                    updated_at = now(),
                    started_at = case
                      when $2 = 'in_progress' and started_at is null then now()
                      else started_at
                    end,
                    completed_at = case
                      when $2 = 'completed' then now()
                      else completed_at
                    end
              where id = $1
              returning *`,
            [taskId, toStatus],
          );
          const updated = updatedResult.rows[0];
          if (!updated) throw new Error("tasks update returned no row");
          const task = mapTask(updated);

          const event = await insertEvent(tx, {
            organizationId: current.organization_id,
            goalId: current.goal_id,
            sourceSpaceId: current.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "task.transitioned",
            aggregateType: "task",
            aggregateId: task.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              task_id: task.id,
              goal_id: task.goal_id,
              source_space_id: task.source_space_id,
              from_status: fromStatus,
              to_status: toStatus,
              ...(input.note === undefined ? {} : { note: input.note }),
              simulated: false,
            },
          });

          if (toStatus === "completed") {
            await insertEvent(tx, {
              organizationId: current.organization_id,
              goalId: current.goal_id,
              sourceSpaceId: current.source_space_id,
              actorPrincipalId: ctx.principalId,
              actorType: "human",
              eventType: "task.completed",
              aggregateType: "task",
              aggregateId: task.id,
              traceId: ctx.traceId,
              idempotencyKey: ctx.idempotencyKey,
              data: {
                task_id: task.id,
                goal_id: task.goal_id,
                source_space_id: task.source_space_id,
                completed_at: updated.completed_at === null ? null : iso(updated.completed_at),
                simulated: false,
              },
            });
          }

          const result: CommandResult<TaskRecord> = { data: task, event };
          await completeIdempotent(tx, idem.id, 200, result);
          return result;
        }),
      );
    },

    async createMandate(
      goalId: string,
      sourceSpaceId: string,
      input: MandateCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<MandateRecord>> {
      return withDb("createMandate", (db) =>
        db.transaction(async (tx) => {
          const operation = "mandate.issue";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goalId, sourceSpaceId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<MandateRecord>;

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [goalId],
          );
          const goal = goalResult.rows[0];
          if (!goal) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(goal.organization_id, ctx, "GOAL_NOT_FOUND", "Goal Space not found or not visible.", { goal_id: goalId });
          await assertScope(tx, ctx, "mandate.issue", goalId, sourceSpaceId);
          const spaceResult = await tx.query<{ id: string; goal_id: string }>(
            "select id, goal_id from source_spaces where id = $1",
            [sourceSpaceId],
          );
          const space = spaceResult.rows[0];
          if (!space) {
            throw new StoreError("SOURCE_SPACE_NOT_FOUND", "Source Space not found or not visible.", 404, {
              source_space_id: sourceSpaceId,
            });
          }
          if (space.goal_id !== goalId) {
            throw new StoreError(
              "SOURCE_SPACE_GOAL_MISMATCH",
              "source_space_id must reference a Source Space in the same Goal Space.",
              422,
              { source_space_id: sourceSpaceId, goal_id: goalId },
            );
          }

          // The buildathon demo issues agent mandates only (doc 03 §2).
          const subjectResult = await tx.query<{ id: string; principal_type: string }>(
            "select id, principal_type from principals where id = $1",
            [input.subject_principal_id],
          );
          const subject = subjectResult.rows[0];
          if (!subject) {
            throw new StoreError(
              "PRINCIPAL_NOT_FOUND",
              "Mandate subject principal not found or not visible.",
              404,
              { subject_principal_id: input.subject_principal_id },
            );
          }
          if (subject.principal_type !== "agent") {
            throw new StoreError(
              "MANDATE_SUBJECT_MUST_BE_AGENT",
              `Mandates are issued to agent principals only (current type: ${subject.principal_type}).`,
              422,
              { subject_principal_id: subject.id, principal_type: subject.principal_type },
            );
          }

          const inserted = await tx.query<MandateRow>(
            `insert into mandates (
               organization_id, goal_id, source_space_id, subject_principal_id,
               issued_by_principal_id, scope_json, allowed_operations, denied_operations,
               allowed_models, allowed_tools, resource_limits, approval_gates, status,
               expires_at
             ) values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11::jsonb, $12::jsonb, 'active', $13)
             returning *`,
            [
              goal.organization_id,
              goalId,
              sourceSpaceId,
              input.subject_principal_id,
              ctx.principalId,
              JSON.stringify(input.scope_json ?? {}),
              input.allowed_operations ?? [],
              input.denied_operations ?? [],
              input.allowed_models ?? [],
              [],
              JSON.stringify({}),
              JSON.stringify([]),
              input.expires_at ?? null,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("mandates insert returned no row");
          const mandate = mapMandate(row);
          const event = await insertEvent(tx, {
            organizationId: goal.organization_id,
            goalId,
            sourceSpaceId,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "mandate.issued",
            aggregateType: "mandate",
            aggregateId: mandate.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goalId,
              source_space_id: sourceSpaceId,
              mandate_id: mandate.id,
              subject_principal_id: mandate.subject_principal_id,
              status: mandate.status,
              simulated: false,
            },
          });
          const result: CommandResult<MandateRecord> = { data: mandate, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async acknowledgeCoordinationRequest(
      requestId: string,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationRequestRecord>> {
      return withDb("acknowledgeCoordinationRequest", (db) =>
        db.transaction(async (tx) => {
          const operation = "coordination.acknowledge";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { requestId }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as CommandResult<CoordinationRequestRecord>;
          }

          const currentResult = await tx.query<CoordinationRequestRow>(
            "select * from coordination_requests where id = $1",
            [requestId],
          );
          const current = currentResult.rows[0];
          if (!current) {
            throw new StoreError(
              "COORDINATION_REQUEST_NOT_FOUND",
              "Coordination request not found or not visible.",
              404,
              { request_id: requestId },
            );
          }
          assertTenant(current.organization_id, ctx, "COORDINATION_REQUEST_NOT_FOUND", "Coordination request not found or not visible.", { request_id: requestId });
          await assertScope(tx, ctx, "coordination.respond", current.goal_id, current.target_space_id);
          if (current.state !== "open") {
            throw new StoreError(
              "COORDINATION_REQUEST_NOT_ACKNOWLEDGEABLE",
              `Only an open request can be acknowledged (current: ${current.state}).`,
              409,
              { request_id: requestId, state: current.state },
            );
          }

          // coordination_responses requires content: text or an artifact version. An
          // acknowledgement carries neither client field, so the store records the
          // constant acknowledgement line as the response row's text.
          const responseResult = await tx.query<CoordinationResponseRow>(
            `insert into coordination_responses (request_id, responder_principal_id, response_text, artifact_version_id)
             values ($1, $2, $3, null)
             returning *`,
            [requestId, ctx.principalId, "Acknowledged."],
          );
          const responseRow = responseResult.rows[0];
          if (!responseRow) throw new Error("coordination_responses insert returned no row");

          const updatedResult = await tx.query<CoordinationRequestRow>(
            `update coordination_requests
                set state = 'acknowledged', acknowledged_at = now(), updated_at = now()
              where id = $1
              returning *`,
            [requestId],
          );
          const updated = updatedResult.rows[0];
          if (!updated) throw new Error("coordination_requests update returned no row");
          const request = mapCoordinationRequest(updated);
          const event = await insertEvent(tx, {
            organizationId: current.organization_id,
            goalId: current.goal_id,
            sourceSpaceId: current.requester_space_id,
            targetSpaceId: current.target_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "coordination_request.acknowledged",
            aggregateType: "coordination_request",
            aggregateId: requestId,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              request_id: requestId,
              from_state: current.state,
              to_state: request.state,
              response_id: responseRow.id,
              simulated: false,
            },
          });
          const result: CommandResult<CoordinationRequestRecord> = { data: request, event };
          await completeIdempotent(tx, idem.id, 200, result);
          return result;
        }),
      );
    },

    async respondToCoordinationRequest(
      requestId: string,
      input: CoordinationRespondInput,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationResponseRecord>> {
      return withDb("respondToCoordinationRequest", (db) =>
        db.transaction(async (tx) => {
          const operation = "coordination.respond";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { requestId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as CommandResult<CoordinationResponseRecord>;
          }

          const currentResult = await tx.query<CoordinationRequestRow>(
            "select * from coordination_requests where id = $1",
            [requestId],
          );
          const current = currentResult.rows[0];
          if (!current) {
            throw new StoreError(
              "COORDINATION_REQUEST_NOT_FOUND",
              "Coordination request not found or not visible.",
              404,
              { request_id: requestId },
            );
          }
          assertTenant(current.organization_id, ctx, "COORDINATION_REQUEST_NOT_FOUND", "Coordination request not found or not visible.", { request_id: requestId });
          await assertScope(tx, ctx, "coordination.respond", current.goal_id, current.target_space_id);
          const respondableStates = ["open", "acknowledged", "in_progress"];
          if (!respondableStates.includes(current.state)) {
            throw new StoreError(
              "COORDINATION_REQUEST_NOT_RESPONDABLE",
              `Only an open, acknowledged or in_progress request can be answered (current: ${current.state}).`,
              409,
              { request_id: requestId, state: current.state },
            );
          }

          // coordination_responses.artifact_version_id is an FK: without this explicit check a
          // well-formed but unknown UUID would surface as 409 DATABASE_CONSTRAINT_VIOLATION
          // (sqlstate 23503) instead of the 404 the contract promises.
          if (input.artifact_version_id !== undefined) {
            const versionResult = await tx.query<{ id: string }>(
              "select id from artifact_versions where id = $1",
              [input.artifact_version_id],
            );
            if (!versionResult.rows[0]) {
              throw new StoreError(
                "ARTIFACT_VERSION_NOT_FOUND",
                "Artifact version not found or not visible.",
                404,
                { artifact_version_id: input.artifact_version_id },
              );
            }
          }

          const responseResult = await tx.query<CoordinationResponseRow>(
            `insert into coordination_responses (request_id, responder_principal_id, response_text, artifact_version_id)
             values ($1, $2, $3, $4)
             returning *`,
            [
              requestId,
              ctx.principalId,
              input.response_text ?? "",
              input.artifact_version_id ?? null,
            ],
          );
          const responseRow = responseResult.rows[0];
          if (!responseRow) throw new Error("coordination_responses insert returned no row");

          const resolve = input.resolve === true;
          const updatedResult = await tx.query<CoordinationRequestRow>(
            `update coordination_requests
                set state = $2,
                    acknowledged_at = coalesce(acknowledged_at, now()),
                    resolved_at = case when $2 = 'resolved' then now() else resolved_at end,
                    updated_at = now()
              where id = $1
              returning *`,
            [requestId, resolve ? "resolved" : "in_progress"],
          );
          const updated = updatedResult.rows[0];
          if (!updated) throw new Error("coordination_requests update returned no row");
          const request = mapCoordinationRequest(updated);

          const events: DomainEventRecord[] = [];
          events.push(
            await insertEvent(tx, {
              organizationId: current.organization_id,
              goalId: current.goal_id,
              sourceSpaceId: current.requester_space_id,
              targetSpaceId: current.target_space_id,
              actorPrincipalId: ctx.principalId,
              actorType: "human",
              eventType: "coordination_request.responded",
              aggregateType: "coordination_request",
              aggregateId: requestId,
              traceId: ctx.traceId,
              idempotencyKey: ctx.idempotencyKey,
              data: {
                request_id: requestId,
                from_state: current.state,
                to_state: request.state,
                response_id: responseRow.id,
                responder_principal_id: ctx.principalId,
                resolved: resolve,
                simulated: false,
              },
            }),
          );

          // Resolving satisfies pending coordination_request dependencies and unblocks
          // dependent tasks that have no remaining pending required dependency (doc 05 §8).
          if (resolve) {
            const satisfiedResult = await tx.query<{ id: string; dependent_task_id: string }>(
              `update dependencies
                  set state = 'satisfied', resolved_at = now(),
                      resolution_reason = 'coordination request resolved',
                      resolved_by_principal_id = $2
                where goal_id = $1
                  and prerequisite_type = 'coordination_request'
                  and prerequisite_id = $3
                  and state = 'pending'
                returning id, dependent_task_id`,
              [current.goal_id, ctx.principalId, requestId],
            );
            const satisfied = satisfiedResult.rows;
            const dependentTaskIds = [
              ...new Set(satisfied.map((row) => row.dependent_task_id)),
            ];
            const unblockedTasks: Array<{ task: TaskRow; dependencyIds: string[] }> = [];
            for (const dependentTaskId of dependentTaskIds) {
              const remainingResult = await tx.query<{ count: number }>(
                `select count(*)::int as count from dependencies
                  where dependent_task_id = $1 and dependency_kind = 'required' and state = 'pending'`,
                [dependentTaskId],
              );
              if ((remainingResult.rows[0]?.count ?? 0) > 0) continue;
              const unblockedResult = await tx.query<TaskRow>(
                `update tasks
                    set status = 'ready', updated_at = now()
                  where id = $1 and status = 'blocked'
                  returning *`,
                [dependentTaskId],
              );
              const unblockedTask = unblockedResult.rows[0];
              if (!unblockedTask) continue;
              unblockedTasks.push({
                task: unblockedTask,
                dependencyIds: satisfied
                  .filter((row) => row.dependent_task_id === dependentTaskId)
                  .map((row) => row.id),
              });
            }
            // Causal ledger order: the request resolves first, then the effects it had on
            // the dependent tasks (task.unblocked events carry the satisfied dep ids).
            events.push(
              await insertEvent(tx, {
                organizationId: current.organization_id,
                goalId: current.goal_id,
                sourceSpaceId: current.requester_space_id,
                targetSpaceId: current.target_space_id,
                actorPrincipalId: ctx.principalId,
                actorType: "human",
                eventType: "coordination_request.resolved",
                aggregateType: "coordination_request",
                aggregateId: requestId,
                traceId: ctx.traceId,
                idempotencyKey: ctx.idempotencyKey,
                data: {
                  request_id: requestId,
                  from_state: current.state,
                  to_state: request.state,
                  resolved_at: request.resolved_at,
                  satisfied_dependency_count: satisfied.length,
                  unblocked_task_ids: unblockedTasks.map((entry) => entry.task.id),
                  simulated: false,
                },
              }),
            );
            for (const { task: unblockedTask, dependencyIds } of unblockedTasks) {
              events.push(
                await insertEvent(tx, {
                  organizationId: unblockedTask.organization_id,
                  goalId: unblockedTask.goal_id,
                  sourceSpaceId: unblockedTask.source_space_id,
                  actorPrincipalId: ctx.principalId,
                  actorType: "human",
                  eventType: "task.unblocked",
                  aggregateType: "task",
                  aggregateId: unblockedTask.id,
                  traceId: ctx.traceId,
                  idempotencyKey: ctx.idempotencyKey,
                  data: {
                    goal_id: unblockedTask.goal_id,
                    source_space_id: unblockedTask.source_space_id,
                    task_id: unblockedTask.id,
                    from_status: "blocked",
                    to_status: "ready",
                    satisfied_dependency_ids: dependencyIds,
                    simulated: false,
                  },
                }),
              );
            }
          }

          const response = mapCoordinationResponse(responseRow, "response");
          const primary = events[0];
          if (!primary) throw new Error("respondToCoordinationRequest recorded no events");
          const result: CommandResult<CoordinationResponseRecord> = { data: response, event: primary };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async declineCoordinationRequest(
      requestId: string,
      input: CoordinationDeclineInput,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationRequestRecord>> {
      return withDb("declineCoordinationRequest", (db) =>
        db.transaction(async (tx) => {
          const operation = "coordination.decline";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { requestId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as CommandResult<CoordinationRequestRecord>;
          }

          const currentResult = await tx.query<CoordinationRequestRow>(
            "select * from coordination_requests where id = $1",
            [requestId],
          );
          const current = currentResult.rows[0];
          if (!current) {
            throw new StoreError(
              "COORDINATION_REQUEST_NOT_FOUND",
              "Coordination request not found or not visible.",
              404,
              { request_id: requestId },
            );
          }
          assertTenant(current.organization_id, ctx, "COORDINATION_REQUEST_NOT_FOUND", "Coordination request not found or not visible.", { request_id: requestId });
          await assertScope(tx, ctx, "coordination.respond", current.goal_id, current.target_space_id);
          const declinableStates = ["open", "acknowledged", "in_progress"];
          if (!declinableStates.includes(current.state)) {
            throw new StoreError(
              "COORDINATION_REQUEST_NOT_DECLINABLE",
              `Only an open, acknowledged or in_progress request can be declined (current: ${current.state}).`,
              409,
              { request_id: requestId, state: current.state },
            );
          }

          const responseResult = await tx.query<CoordinationResponseRow>(
            `insert into coordination_responses (request_id, responder_principal_id, response_text, artifact_version_id)
             values ($1, $2, $3, null)
             returning *`,
            [requestId, ctx.principalId, input.reason],
          );
          if (!responseResult.rows[0]) throw new Error("coordination_responses insert returned no row");

          const updatedResult = await tx.query<CoordinationRequestRow>(
            `update coordination_requests
                set state = 'declined', updated_at = now()
              where id = $1
              returning *`,
            [requestId],
          );
          const updated = updatedResult.rows[0];
          if (!updated) throw new Error("coordination_requests update returned no row");
          const request = mapCoordinationRequest(updated);
          const event = await insertEvent(tx, {
            organizationId: current.organization_id,
            goalId: current.goal_id,
            sourceSpaceId: current.requester_space_id,
            targetSpaceId: current.target_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "coordination_request.declined",
            aggregateType: "coordination_request",
            aggregateId: requestId,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              request_id: requestId,
              from_state: current.state,
              to_state: request.state,
              response_id: responseResult.rows[0].id,
              reason: input.reason,
              simulated: false,
            },
          });
          const result: CommandResult<CoordinationRequestRecord> = { data: request, event };
          await completeIdempotent(tx, idem.id, 200, result);
          return result;
        }),
      );
    },

    async assembleDecisionDossier(
      goalId: string,
      input: DossierAssembleInput,
      ctx: CommandContext,
    ): Promise<CommandResult<DecisionDossierRecord>> {
      return withDb("assembleDecisionDossier", (db) =>
        db.transaction(async (tx) => {
          const operation = "dossier.assemble";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goal_id: goalId, ...input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<DecisionDossierRecord>;

          // 1. Load the goal.
          const goalResult = await tx.query<GoalRow>("select * from goal_spaces where id = $1", [
            goalId,
          ]);
          const goalRow = goalResult.rows[0];
          if (!goalRow) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(goalRow.organization_id, ctx, "GOAL_NOT_FOUND", "Goal Space not found or not visible.", { goal_id: goalId });
          await assertScope(tx, ctx, "dossier.assemble", goalId, null);
          const goal = mapGoal(goalRow);

          // 2. Accepted versions of the goal — the only composable basis.
          const acceptedResult = await tx.query<AcceptedVersionRow>(
            `select av.*, a.name as artifact_name, a.artifact_type,
                    ad.id as acceptance_decision_id, ad.reviewer_principal_id,
                    ad.reason as acceptance_reason, ad.created_at as accepted_at
               from artifact_versions av
               join artifacts a on a.id = av.artifact_id
               left join lateral (
                 select d.*
                   from acceptance_decisions d
                  where d.artifact_version_id = av.id
                    and d.decision = 'accepted'
                  order by d.created_at desc
                  limit 1
               ) ad on true
              where a.goal_id = $1
                and av.status = 'accepted'
              order by av.created_at asc, av.id asc`,
            [goalId],
          );
          if (acceptedResult.rows.length === 0) {
            throw new StoreError(
              "DOSSIER_NOT_COMPOSABLE",
              "The decision dossier composes only from accepted artifact versions; this goal has none yet.",
              409,
              { goal_id: goalId },
            );
          }
          const acceptedVersions: DossierAcceptedVersion[] = acceptedResult.rows.map((row) => ({
            artifact_version_id: row.id,
            artifact_id: row.artifact_id,
            artifact_name: row.artifact_name,
            artifact_type: row.artifact_type,
            version_number: Number(row.version_number),
            acceptance_decision_id: row.acceptance_decision_id,
            accepted_by_principal_id: row.reviewer_principal_id,
            accepted_at: row.accepted_at === null ? null : iso(row.accepted_at),
            reason: row.acceptance_reason,
          }));

          // 3. Resolve the dossier Source Space: explicit id, or by "dossier" name.
          let dossierSpaceId: string | undefined;
          if (input.source_space_id !== undefined) {
            const spaceResult = await tx.query<{ id: string }>(
              "select id from source_spaces where id = $1 and goal_id = $2",
              [input.source_space_id, goalId],
            );
            dossierSpaceId = spaceResult.rows[0]?.id;
            if (!dossierSpaceId) {
              throw new StoreError(
                "DOSSIER_SPACE_NOT_FOUND",
                "source_space_id must reference a Source Space in this Goal Space.",
                422,
                { goal_id: goalId, source_space_id: input.source_space_id },
              );
            }
          } else {
            const spaceResult = await tx.query<{ id: string }>(
              `select id
                 from source_spaces
                where goal_id = $1 and lower(name) like '%dossier%'
                order by created_at asc, id asc
                limit 1`,
              [goalId],
            );
            dossierSpaceId = spaceResult.rows[0]?.id;
            if (!dossierSpaceId) {
              throw new StoreError(
                "DOSSIER_SPACE_NOT_FOUND",
                'No Source Space named like "Decision Dossier" exists in this Goal Space; create one or pass source_space_id.',
                422,
                { goal_id: goalId },
              );
            }
          }

          // 4. Evidence anchors from the accepted versions, validated like evidence_completeness.
          const acceptedVersionIds = acceptedVersions.map((version) => version.artifact_version_id);
          const evidenceResult = await tx.query<DossierEvidenceRow>(
            `select e.criterion_id, e.artifact_version_id, e.document_id, e.page_number,
                    e.quote_text, e.locator, d.original_filename
               from evidence e
               left join documents d on d.id = e.document_id
              where e.artifact_version_id = any($1::uuid[])
              order by e.created_at asc, e.id asc`,
            [acceptedVersionIds],
          );
          const evidenceRows = evidenceResult.rows;
          const documentIds = [
            ...new Set(
              evidenceRows
                .map((row) => row.document_id)
                .filter((id): id is string => id !== null),
            ),
          ];
          const pageTexts = new Map<string, string>();
          if (documentIds.length > 0) {
            const pagesResult = await tx.query<{
              document_id: string;
              page_number: number;
              extracted_text: string;
            }>("select document_id, page_number, extracted_text from document_pages where document_id = any($1)", [
              documentIds,
            ]);
            for (const page of pagesResult.rows) {
              pageTexts.set(`${page.document_id}:${page.page_number}`, page.extracted_text);
            }
          }
          const rubricIds = new Set(goal.definition_of_done.map((criterion) => criterion.id));
          const anchorsByCriterion = new Map<string, DossierEvidenceAnchor[]>();
          let unverifiedAnchorCount = 0;
          for (const row of evidenceRows) {
            const pageText =
              row.document_id !== null && row.page_number !== null
                ? pageTexts.get(`${row.document_id}:${row.page_number}`)
                : undefined;
            const valid =
              rubricIds.has(row.criterion_id) &&
              row.document_id !== null &&
              row.page_number !== null &&
              typeof row.quote_text === "string" &&
              checkQuoteVerbatim({ quote_text: row.quote_text, page_text: pageText ?? "" }).passed;
            if (
              !valid ||
              row.document_id === null ||
              row.page_number === null ||
              typeof row.quote_text !== "string"
            ) {
              unverifiedAnchorCount += 1;
              continue;
            }
            const anchor: DossierEvidenceAnchor = {
              criterion_id: row.criterion_id,
              artifact_version_id: row.artifact_version_id,
              document_id: row.document_id,
              document_filename: row.original_filename,
              page_number: Number(row.page_number),
              quote_text: row.quote_text,
              locator: row.locator,
            };
            const existing = anchorsByCriterion.get(row.criterion_id) ?? [];
            existing.push(anchor);
            anchorsByCriterion.set(row.criterion_id, existing);
          }

          // 5. Criteria straight from the goal rubric.
          const criteria: DossierCriterionState[] = goal.definition_of_done.map((criterion) => {
            const evidence = anchorsByCriterion.get(criterion.id) ?? [];
            const contributing = new Set(evidence.map((anchor) => anchor.artifact_version_id));
            return {
              criterion_id: criterion.id,
              title: criterion.title,
              required: criterion.mandatory !== false,
              state: evidence.length >= 1 ? "supported" : "missing",
              evidence,
              accepted_versions: acceptedVersions.filter((version) =>
                contributing.has(version.artifact_version_id),
              ),
            };
          });
          const requiredCriteria = criteria.filter((criterion) => criterion.required);
          const coveredRequired = requiredCriteria.filter(
            (criterion) => criterion.state === "supported",
          ).length;
          const totalRequired = requiredCriteria.length;
          const uncoveredCriteria = requiredCriteria
            .filter((criterion) => criterion.state === "missing")
            .map((criterion) => criterion.criterion_id);

          // 6. Explicit unresolved items — never averaged as zero.
          const openRequestsResult = await tx.query<DossierOpenRequestRow>(
            `select id, title, state, target_space_id
               from coordination_requests
              where goal_id = $1
                and state in ('open', 'acknowledged', 'in_progress', 'disputed')
              order by created_at asc, id asc`,
            [goalId],
          );
          const blockedTasksResult = await tx.query<DossierBlockedTaskRow>(
            `select id, title, status
               from tasks
              where goal_id = $1 and status = 'blocked'
              order by created_at asc, id asc`,
            [goalId],
          );
          const pendingDecisionsResult = await tx.query<DossierPendingDecisionRow>(
            `select d.id as acceptance_decision_id, d.artifact_version_id, d.decision,
                    d.reason, d.created_at
               from acceptance_decisions d
               join artifact_versions av on av.id = d.artifact_version_id
               join artifacts a on a.id = av.artifact_id
              where a.goal_id = $1 and d.decision in ('revision_requested', 'rejected')
              order by d.created_at desc, d.id desc`,
            [goalId],
          );
          const unresolved = {
            open_requests: openRequestsResult.rows.map(
              (row): DossierUnresolvedRequest => ({
                id: row.id,
                title: row.title,
                state: row.state,
                target_space_id: row.target_space_id,
              }),
            ),
            blocked_tasks: blockedTasksResult.rows.map(
              (row): DossierUnresolvedTask => ({
                id: row.id,
                title: row.title,
                status: row.status,
              }),
            ),
            uncovered_criteria: uncoveredCriteria,
            pending_decisions: pendingDecisionsResult.rows.map(
              (row): DossierPendingDecision => ({
                acceptance_decision_id: row.acceptance_decision_id,
                artifact_version_id: row.artifact_version_id,
                decision: row.decision,
                reason: row.reason,
                created_at: iso(row.created_at),
              }),
            ),
            unverified_anchor_count: unverifiedAnchorCount,
          };

          // 7. Verification history and human decisions.
          const verificationRunsResult = await tx.query<DossierVerificationRunRow>(
            `select vr.id, vr.artifact_version_id, vr.result, vr.check_set_id,
                    vr.check_set_revision, vr.completed_at
               from verification_runs vr
               join artifact_versions av on av.id = vr.artifact_version_id
               join artifacts a on a.id = av.artifact_id
              where a.goal_id = $1
              order by vr.created_at asc, vr.id asc`,
            [goalId],
          );
          const humanDecisionsResult = await tx.query<DossierHumanDecisionRow>(
            `select d.id as acceptance_decision_id, d.artifact_version_id, d.decision,
                    d.reviewer_principal_id, p.display_name as reviewer_display_name,
                    d.reason, d.created_at
               from acceptance_decisions d
               join artifact_versions av on av.id = d.artifact_version_id
               join artifacts a on a.id = av.artifact_id
               left join principals p on p.id = d.reviewer_principal_id
              where a.goal_id = $1
              order by d.created_at asc, d.id asc`,
            [goalId],
          );
          const verificationRuns: DossierVerificationRun[] = verificationRunsResult.rows.map(
            (row) => ({
              id: row.id,
              artifact_version_id: row.artifact_version_id,
              result: row.result,
              check_set_id: row.check_set_id,
              check_set_revision: row.check_set_revision,
              completed_at: row.completed_at === null ? null : iso(row.completed_at),
            }),
          );
          const humanDecisions: DossierHumanDecision[] = humanDecisionsResult.rows.map((row) => ({
            acceptance_decision_id: row.acceptance_decision_id,
            artifact_version_id: row.artifact_version_id,
            decision: row.decision,
            reviewer_principal_id: row.reviewer_principal_id,
            reviewer_display_name: row.reviewer_display_name,
            reason: row.reason,
            created_at: iso(row.created_at),
          }));

          // 7b. Evidence warnings from the latest verification run of each accepted version:
          //     stale/undated documents, page text that no longer matches its extraction hash,
          //     legacy pages without a recorded hash, and stored bytes that no longer match.
          //     Warnings are disclosed, never hidden and never silently folded into a score.
          const acceptedVersionIdsForWarnings = acceptedVersions.map(
            (version) => version.artifact_version_id,
          );
          const filenameByDocumentId = new Map<string, string>();
          for (const criterion of criteria) {
            for (const anchor of criterion.evidence) {
              if (anchor.document_filename && !filenameByDocumentId.has(anchor.document_id)) {
                filenameByDocumentId.set(anchor.document_id, anchor.document_filename);
              }
            }
          }
          const evidenceWarnings: DossierEvidenceWarning[] = [];
          if (acceptedVersionIdsForWarnings.length > 0) {
            const latestRuns = await tx.query<{
              artifact_version_id: string;
              findings: unknown;
            }>(
              `select distinct on (vr.artifact_version_id)
                      vr.artifact_version_id, vr.findings
                 from verification_runs vr
                where vr.artifact_version_id = any($1::uuid[])
                order by vr.artifact_version_id, vr.created_at desc, vr.id desc`,
              [acceptedVersionIdsForWarnings],
            );
            for (const runRow of latestRuns.rows) {
              const findingsList = Array.isArray(runRow.findings)
                ? (runRow.findings as Array<Record<string, unknown>>)
                : [];
              const integrity = findingsList.find((entry) => entry && entry.code === "EVIDENCE_INTEGRITY");
              if (!integrity) continue;
              const nameOf = (documentId: string): string | null =>
                filenameByDocumentId.get(documentId) ?? null;
              const labelOf = (documentId: string): string =>
                filenameByDocumentId.get(documentId) ?? documentId;
              const freshness = Array.isArray(integrity.freshness)
                ? (integrity.freshness as Array<Record<string, unknown>>)
                : [];
              for (const row of freshness) {
                const documentId = String(row.document_id ?? "");
                if (row.status === "stale") {
                  evidenceWarnings.push({
                    kind: "stale_document",
                    document_id: documentId,
                    document_filename: nameOf(documentId),
                    message: `Document "${labelOf(documentId)}" is stale: dated ${String(
                      row.document_date ?? "unknown",
                    )}, ${String(row.age_days ?? "?")} days old at verification (threshold ${String(
                      row.threshold_days ?? "?",
                    )} days).`,
                  });
                } else if (row.status === "undated") {
                  evidenceWarnings.push({
                    kind: "undated_document",
                    document_id: documentId,
                    document_filename: nameOf(documentId),
                    message: `Document "${labelOf(documentId)}" has no recorded document date; freshness could not be assessed.`,
                  });
                }
              }
              const pageText = Array.isArray(integrity.page_text)
                ? (integrity.page_text as Array<Record<string, unknown>>)
                : [];
              for (const row of pageText) {
                const documentId = String(row.document_id ?? "");
                if (row.status === "mismatch") {
                  evidenceWarnings.push({
                    kind: "page_text_mismatch",
                    document_id: documentId,
                    document_filename: nameOf(documentId),
                    message: `Document "${labelOf(documentId)}" page ${String(
                      row.page_number ?? "?",
                    )} text no longer matches the sha256 recorded at extraction.`,
                  });
                } else if (row.status === "not_recorded") {
                  evidenceWarnings.push({
                    kind: "page_text_hash_not_recorded",
                    document_id: documentId,
                    document_filename: nameOf(documentId),
                    message: `Document "${labelOf(documentId)}" page ${String(
                      row.page_number ?? "?",
                    )} was extracted before page hashing existed; its text hash is not recorded.`,
                  });
                }
              }
              const documentBytes = Array.isArray(integrity.document_bytes)
                ? (integrity.document_bytes as Array<Record<string, unknown>>)
                : [];
              for (const row of documentBytes) {
                const documentId = String(row.document_id ?? "");
                if (row.status === "mismatch") {
                  evidenceWarnings.push({
                    kind: "document_bytes_mismatch",
                    document_id: documentId,
                    document_filename: nameOf(documentId),
                    message: `Document "${labelOf(documentId)}" stored bytes no longer match the sha256 recorded at upload.`,
                  });
                }
              }
            }
          }

          // 8. Compose the deterministic dossier content.
          const baseContent: Omit<DecisionDossierContent, "markdown"> = {
            schema_version: "spacecoord.dossier.v1",
            generated_at: new Date().toISOString(),
            goal: {
              id: goal.id,
              title: goal.title,
              objective: goal.objective,
              criteria_revision: goal.criteria_revision,
            },
            assembled_by_principal_id: ctx.principalId,
            basis: "accepted_versions_only",
            accepted_versions: acceptedVersions,
            executive_summary: `Decision dossier for "${goal.title}" (criteria ${goal.criteria_revision}): ${coveredRequired} of ${totalRequired} required criteria are supported by valid page-anchored evidence in ${acceptedVersions.length} accepted artifact version(s). Explicit unresolved items: ${unresolved.open_requests.length} open request(s), ${unresolved.blocked_tasks.length} blocked task(s), ${uncoveredCriteria.length} uncovered criterion/criteria, ${unresolved.pending_decisions.length} pending decision(s). Composed from accepted versions only; verification is structural and does not certify truth, authenticity or compliance. Evidence warnings: ${evidenceWarnings.length} (see Evidence warnings).`,
            criteria,
            unresolved,
            verification_runs: verificationRuns,
            evidence_warnings: evidenceWarnings,
            human_decisions: humanDecisions,
            limitations: [...DOSSIER_LIMITATIONS],
            disclaimer: DOSSIER_DISCLAIMER,
          };
          const content: DecisionDossierContent = {
            ...baseContent,
            markdown: renderDecisionDossierMarkdown(baseContent),
          };

          // 9. Persist artifact + submitted version through the storage seam.
          const storage = resolveDocumentStorage();
          if (!storage) {
            throw new StoreError(
              "BACKEND_NOT_CONFIGURED",
              "Decision dossier content storage is not configured. Set the Supabase storage env vars or SPACECOORD_DOCUMENT_DIR, matching the document pipeline requirements.",
              503,
              { backend: "none" },
            );
          }
          const artifactName = `Decision dossier — ${goal.title}`.slice(0, 200);
          const artifactInsert = await tx.query<ArtifactRow>(
            `insert into artifacts (
               organization_id, goal_id, source_space_id, task_id, name, artifact_type,
               current_version_number, created_by_principal_id
             ) values ($1, $2, $3, null, $4, 'decision_dossier', 1, $5)
             returning *`,
            [goal.organization_id, goalId, dossierSpaceId, artifactName, ctx.principalId],
          );
          const artifactRow = artifactInsert.rows[0];
          if (!artifactRow) throw new Error("artifacts insert returned no row");

          const objectPath = `goals/${goalId}/artifacts/${artifactRow.id}/v1.json`;
          const storageKey =
            storage.backend === "supabase"
              ? `supabase:${getConfig().supabaseStorageBucket ?? "documents"}/${objectPath}`
              : storage.backend === "local_disk"
                ? `local-disk:${objectPath}`
                : `mock-memory:${objectPath}`;
          const contentBytes = new TextEncoder().encode(JSON.stringify(content));
          const contentSha256 = createHash("sha256").update(contentBytes).digest("hex");
          try {
            await storage.put(storageKey, contentBytes, "application/json");
          } catch {
            throw new StoreError(
              "BACKEND_UNAVAILABLE",
              "Persisting the decision dossier content failed.",
              503,
              { backend: storage.backend },
            );
          }

          const sourceRefs = acceptedVersions.map((version) => ({
            type: "artifact_version",
            id: version.artifact_version_id,
          }));
          const versionInsert = await tx.query<ArtifactVersionRow>(
            `insert into artifact_versions (
               artifact_id, version_number, content_type, storage_key, content_sha256,
               created_by_principal_id, execution_id, status, source_refs, submitted_at
             ) values ($1, 1, 'application/json', $2, $3, $4, null, 'submitted', $5::jsonb, now())
             returning *`,
            [artifactRow.id, storageKey, contentSha256, ctx.principalId, JSON.stringify(sourceRefs)],
          );
          const versionRow = versionInsert.rows[0];
          if (!versionRow) throw new Error("artifact_versions insert returned no row");

          const artifact = mapArtifact(artifactRow);
          const artifactVersion = mapArtifactVersion(versionRow);

          await insertEvent(tx, {
            organizationId: artifact.organization_id,
            goalId: artifact.goal_id,
            sourceSpaceId: artifact.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "artifact.created",
            aggregateType: "artifact",
            aggregateId: artifact.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              artifact_id: artifact.id,
              task_id: artifact.task_id,
              name: artifact.name,
              artifact_type: artifact.artifact_type,
              simulated: false,
            },
          });
          await insertEvent(tx, {
            organizationId: artifact.organization_id,
            goalId: artifact.goal_id,
            sourceSpaceId: artifact.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "artifact_version.created",
            aggregateType: "artifact_version",
            aggregateId: artifactVersion.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              artifact_version_id: artifactVersion.id,
              artifact_id: artifact.id,
              version_number: artifactVersion.version_number,
              status: artifactVersion.status,
              execution_id: null,
              content_sha256: artifactVersion.content_sha256,
              source_ref_count: sourceRefs.length,
              simulated: false,
            },
          });
          const assembledEvent = await insertEvent(tx, {
            organizationId: artifact.organization_id,
            goalId,
            sourceSpaceId: artifact.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "dossier.assembled",
            aggregateType: "goal",
            aggregateId: goalId,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goalId,
              artifact_id: artifact.id,
              artifact_version_id: artifactVersion.id,
              accepted_version_count: acceptedVersions.length,
              criteria_supported: coveredRequired,
              criteria_required: totalRequired,
              unresolved_count:
                unresolved.open_requests.length +
                unresolved.blocked_tasks.length +
                unresolved.uncovered_criteria.length +
                unresolved.pending_decisions.length,
              simulated: false,
            },
          });

          const result: CommandResult<DecisionDossierRecord> = {
            data: { artifact, artifact_version: artifactVersion, content },
            event: assembledEvent,
          };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async getDecisionDossier(goalId: string): Promise<DecisionDossierRecord | null> {
      const stored = await withDb(
        "getDecisionDossier",
        (db) =>
          db.transaction(async (tx) => {
            const artifactResult = await tx.query<ArtifactRow>(
              `select * from artifacts
                where goal_id = $1 and artifact_type = 'decision_dossier'
                order by created_at desc, id desc
                limit 1`,
              [goalId],
            );
            const artifactRow = artifactResult.rows[0];
            if (!artifactRow) return null;
            const versionResult = await tx.query<ArtifactVersionRow>(
              `select * from artifact_versions
                where artifact_id = $1 and version_number = $2`,
              [artifactRow.id, artifactRow.current_version_number],
            );
            const versionRow = versionResult.rows[0];
            if (!versionRow) {
              throw new StoreError(
                "BACKEND_UNAVAILABLE",
                "The stored decision dossier version is missing.",
                503,
                { goal_id: goalId, artifact_id: artifactRow.id },
              );
            }
            return {
              artifact: mapArtifact(artifactRow),
              artifact_version: mapArtifactVersion(versionRow),
              storage_key: versionRow.storage_key,
            };
          }),
      );
      if (!stored) return null;

      const storage = resolveDocumentStorage();
      if (!storage) {
        throw new StoreError(
          "BACKEND_UNAVAILABLE",
          "Decision dossier content storage is not configured.",
          503,
          { backend: "none" },
        );
      }
      let bytes: Uint8Array | null;
      try {
        bytes = await storage.get(stored.storage_key);
      } catch {
        throw new StoreError(
          "BACKEND_UNAVAILABLE",
          "Reading the stored decision dossier content failed.",
          503,
          { backend: storage.backend },
        );
      }
      if (!bytes) {
        throw new StoreError(
          "BACKEND_UNAVAILABLE",
          "The stored decision dossier content was not found.",
          503,
          { backend: storage.backend },
        );
      }
      const content = parseDecisionDossierContent(new TextDecoder().decode(bytes));
      if (!content) {
        throw new StoreError(
          "BACKEND_UNAVAILABLE",
          "The stored decision dossier content could not be parsed.",
          503,
          { backend: storage.backend },
        );
      }
      return {
        artifact: stored.artifact,
        artifact_version: stored.artifact_version,
        content,
      };
    },

    async listEvents(goalId: string, after: number, limit: number): Promise<EventPage> {
      return withDb("listEvents", (db) =>
        db.transaction(async (tx) => {
          const goalResult = await tx.query<{ id: string }>(
            "select id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          const result = await tx.query<EventRow>(
            `select * from domain_events
              where goal_id = $1 and event_seq > $2
              order by event_seq asc
              limit $3`,
            [goalId, after, limit + 1],
          );
          const hasMore = result.rows.length > limit;
          const pageRows = result.rows.slice(0, limit);
          const events = pageRows.map(mapEvent);
          const last = events[events.length - 1];
          return {
            events,
            next_cursor: hasMore && last ? last.event_seq : null,
          };
        }),
      );
    },

    async getGoalPerformance(goalId: string): Promise<GoalPerformance | null> {
      return withDb("getGoalPerformance", (db) =>
        db.transaction(async (tx) => {
          const goalResult = await tx.query<{ id: string }>(
            "select id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) return null;

          const spaces = await tx.query<{ id: string; name: string }>(
            "select id, name from source_spaces where goal_id = $1 order by created_at asc, id asc",
            [goalId],
          );
          const membershipRows = await tx.query<{
            principal_id: string;
            role: string;
            source_space_id: string | null;
            status: string;
          }>(
            "select principal_id, role, source_space_id, status from memberships where goal_id = $1",
            [goalId],
          );
          const mandateRows = await tx.query<{
            id: string;
            subject_principal_id: string;
            source_space_id: string;
            status: string;
          }>(
            "select id, subject_principal_id, source_space_id, status from mandates where goal_id = $1",
            [goalId],
          );
          const executionRows = await tx.query<{
            id: string;
            principal_id: string;
            status: string;
            model: string;
            runtime_id: string | null;
            duration_ms: number | string | null;
            input_tokens: number | string | null;
            output_tokens: number | string | null;
            created_at: Date | string;
            finished_at: Date | string | null;
            cost_usd: string | number | null;
          }>(
            `select e.id, e.principal_id, e.status, e.model, e.runtime_id, e.duration_ms,
                    e.input_tokens, e.output_tokens, e.created_at, e.finished_at,
                    (select (evt.data->>'cost_usd')::numeric from domain_events evt
                      where evt.goal_id = e.goal_id
                        and evt.aggregate_id = e.id
                        and evt.event_type = 'execution.completed'
                      order by evt.recorded_at desc
                      limit 1) as cost_usd
               from executions e
              where e.goal_id = $1
              order by e.created_at asc, e.id asc`,
            [goalId],
          );
          const versionRows = await tx.query<{
            id: string;
            created_by_principal_id: string;
            execution_id: string | null;
            status: string;
            created_at: Date | string;
          }>(
            `select av.id, av.created_by_principal_id, av.execution_id, av.status, av.created_at
               from artifact_versions av
               join artifacts a on a.id = av.artifact_id
              where a.goal_id = $1
              order by av.created_at asc, av.id asc`,
            [goalId],
          );
          const acceptanceRows = await tx.query<{
            reviewer_principal_id: string;
            decision: string;
            artifact_version_id: string;
            created_at: Date | string;
          }>(
            `select ad.reviewer_principal_id, ad.decision, ad.artifact_version_id, ad.created_at
               from acceptance_decisions ad
               join artifact_versions av on av.id = ad.artifact_version_id
               join artifacts a on a.id = av.artifact_id
              where a.goal_id = $1
              order by ad.created_at asc, ad.id asc`,
            [goalId],
          );
          const verificationRows = await tx.query<{
            created_by_principal_id: string;
            result: string;
          }>(
            `select vr.created_by_principal_id, vr.result
               from verification_runs vr
               join artifact_versions av on av.id = vr.artifact_version_id
               join artifacts a on a.id = av.artifact_id
              where a.goal_id = $1`,
            [goalId],
          );
          const documentRows = await tx.query<{ uploaded_by_principal_id: string }>(
            "select uploaded_by_principal_id from documents where goal_id = $1",
            [goalId],
          );
          const eventRows = await tx.query<{
            actor_principal_id: string | null;
            actor_type: string;
            event_type: string;
            occurred_at: Date | string;
          }>(
            `select actor_principal_id, actor_type, event_type, occurred_at
               from domain_events
              where goal_id = $1
              order by event_seq asc`,
            [goalId],
          );
          const evidenceRows = await tx.query<{ artifact_version_id: string }>(
            `select ev.artifact_version_id
               from evidence ev
               join artifact_versions av on av.id = ev.artifact_version_id
               join artifacts a on a.id = av.artifact_id
              where a.goal_id = $1`,
            [goalId],
          );

          const principalIds = new Set<string>();
          for (const row of mandateRows.rows) principalIds.add(row.subject_principal_id);
          for (const row of membershipRows.rows) principalIds.add(row.principal_id);
          for (const row of acceptanceRows.rows) principalIds.add(row.reviewer_principal_id);
          for (const row of verificationRows.rows) principalIds.add(row.created_by_principal_id);
          for (const row of documentRows.rows) principalIds.add(row.uploaded_by_principal_id);
          for (const row of eventRows.rows) {
            if (row.actor_principal_id !== null) principalIds.add(row.actor_principal_id);
          }
          type PrincipalMini = {
            id: string;
            display_name: string;
            principal_type: "human" | "agent" | "system";
          };
          const principalIdList = [...principalIds];
          const principalList: PrincipalMini[] =
            principalIdList.length === 0
              ? []
              : (
                  await tx.query<PrincipalMini>(
                    "select id, display_name, principal_type from principals where id = any($1::uuid[])",
                    [principalIdList],
                  )
                ).rows;

          return aggregatePerformance({
            goalId,
            generatedAt: new Date().toISOString(),
            backend: "supabase",
            simulated: false,
            sourceSpaces: spaces.rows,
            principals: principalList,
            memberships: membershipRows.rows,
            mandates: mandateRows.rows,
            executions: executionRows.rows.map((row) => ({
              id: row.id,
              principal_id: row.principal_id,
              status: row.status,
              model: row.model,
              runtime_id: row.runtime_id,
              duration_ms: row.duration_ms === null ? null : Number(row.duration_ms),
              input_tokens: row.input_tokens === null ? null : Number(row.input_tokens),
              output_tokens: row.output_tokens === null ? null : Number(row.output_tokens),
              cost_usd: row.cost_usd === null ? null : Number(row.cost_usd),
              created_at: iso(row.created_at),
              finished_at: row.finished_at === null ? null : iso(row.finished_at),
            })),
            versions: versionRows.rows.map((row) => ({
              id: row.id,
              created_by_principal_id: row.created_by_principal_id,
              execution_id: row.execution_id,
              status: row.status,
              created_at: iso(row.created_at),
            })),
            acceptances: acceptanceRows.rows.map((row) => ({
              reviewer_principal_id: row.reviewer_principal_id,
              decision: row.decision,
              artifact_version_id: row.artifact_version_id,
              created_at: iso(row.created_at),
            })),
            verificationRuns: verificationRows.rows,
            documents: documentRows.rows,
            events: eventRows.rows.map((row) => ({
              actor_principal_id: row.actor_principal_id,
              actor_type: row.actor_type,
              event_type: row.event_type,
              occurred_at: iso(row.occurred_at),
            })),
            evidence: evidenceRows.rows,
          });
        }),
      );
    },

    async getSpaceView(goalId: string): Promise<SpaceViewProjection | null> {
      return withDb("getSpaceView", (db) =>
        db.transaction(async (tx) => {
          const goalResult = await tx.query<GoalRow>(
            "select * from goal_spaces where id = $1",
            [goalId],
          );
          const goalRow = goalResult.rows[0];
          if (!goalRow) return null;
          const goal = mapGoal(goalRow);
          const spacesResult = await tx.query<SourceSpaceRow>(
            "select * from source_spaces where goal_id = $1 order by created_at asc, id asc",
            [goalId],
          );
          const requestsResult = await tx.query<CoordinationRequestRow>(
            "select * from coordination_requests where goal_id = $1 order by created_at asc, id asc",
            [goalId],
          );
          const tasksResult = await tx.query<TaskRow>(
            "select * from tasks where goal_id = $1 order by created_at asc, id asc",
            [goalId],
          );
          const dependenciesResult = await tx.query<DependencyRow>(
            "select * from dependencies where goal_id = $1 order by created_at asc, id asc",
            [goalId],
          );
          const cursorResult = await tx.query<{ max_seq: number | string | bigint | null }>(
            "select max(event_seq) as max_seq from domain_events where goal_id = $1",
            [goalId],
          );
          const maxSeq = cursorResult.rows[0]?.max_seq;

          // acknowledgement_latency: median seconds from request creation to first valid
          // acknowledgement (docs/product-definitions.md §6).
          const ackLatencyResult = await tx.query<{
            median_seconds: string | number | null;
            sample_size: number;
            freshness: Date | string | null;
          }>(
            `select percentile_cont(0.5) within group (order by extract(epoch from (acknowledged_at - created_at))) as median_seconds,
                    count(*)::int as sample_size,
                    max(acknowledged_at) as freshness
               from coordination_requests
              where goal_id = $1 and acknowledged_at is not null`,
            [goalId],
          );
          const ackLatency = ackLatencyResult.rows[0];
          const acknowledgementLatency: MetricView =
            ackLatency && ackLatency.sample_size > 0 && ackLatency.median_seconds !== null
              ? {
                  definition: NO_DATA_DEFINITIONS.acknowledgement_latency,
                  value_seconds: roundSeconds(ackLatency.median_seconds),
                  sample_size: ackLatency.sample_size,
                  denominator: ackLatency.sample_size,
                  freshness:
                    ackLatency.freshness === null || ackLatency.freshness === undefined
                      ? null
                      : iso(ackLatency.freshness),
                  state: "measured",
                }
              : noDataMetric(NO_DATA_DEFINITIONS.acknowledgement_latency);

          // blocked_duration: median seconds a task remains blocked by an unresolved
          // required dependency, measured from that task's newest pending required
          // dependency (a live gauge, so now() is the honest reference point).
          const blockedResult = await tx.query<{
            median_seconds: string | number | null;
            sample_size: number;
            freshness: Date | string | null;
          }>(
            `with pending as (
               select d.dependent_task_id, max(d.created_at) as since
                 from dependencies d
                 join tasks t on t.id = d.dependent_task_id
                where d.goal_id = $1
                  and d.dependency_kind = 'required'
                  and d.state = 'pending'
                  and t.status = 'blocked'
                group by d.dependent_task_id
             )
             select percentile_cont(0.5) within group (order by extract(epoch from (now() - since))) as median_seconds,
                    count(*)::int as sample_size,
                    max(since) as freshness
               from pending`,
            [goalId],
          );
          const blocked = blockedResult.rows[0];
          const blockedDuration: MetricView =
            blocked && blocked.sample_size > 0 && blocked.median_seconds !== null
              ? {
                  definition: NO_DATA_DEFINITIONS.blocked_duration,
                  value_seconds: roundSeconds(blocked.median_seconds),
                  sample_size: blocked.sample_size,
                  denominator: blocked.sample_size,
                  freshness:
                    blocked.freshness === null || blocked.freshness === undefined
                      ? null
                      : iso(blocked.freshness),
                  state: "measured",
                }
              : noDataMetric(NO_DATA_DEFINITIONS.blocked_duration);

          // evidence_completeness: required criteria with valid mapped evidence ÷ total
          // required criteria. Valid = criterion exists in the rubric AND a document_pages
          // row exists for the cited (document, page) AND the quote occurs verbatim on
          // that page — the same deterministic validators the verification run uses.
          const evidenceResult = await tx.query<{
            criterion_id: string;
            document_id: string | null;
            page_number: number | null;
            quote_text: string | null;
            created_at: Date | string;
          }>(
            `select e.criterion_id, e.document_id, e.page_number, e.quote_text, e.created_at
               from evidence e
               join artifact_versions av on av.id = e.artifact_version_id
               join artifacts a on a.id = av.artifact_id
              where a.goal_id = $1
              order by e.created_at asc, e.id asc`,
            [goalId],
          );
          const evidenceRows = evidenceResult.rows;
          let evidenceCompleteness = noDataMetric(NO_DATA_DEFINITIONS.evidence_completeness);
          if (evidenceRows.length > 0) {
            const rubric = goal.definition_of_done.map((criterion) => ({
              id: criterion.id,
              title: criterion.title,
              required: criterion.mandatory,
            }));
            const documentIds = [
              ...new Set(
                evidenceRows
                  .map((row) => row.document_id)
                  .filter((id): id is string => id !== null),
              ),
            ];
            const pageTexts = new Map<string, string>();
            if (documentIds.length > 0) {
              const pagesResult = await tx.query<{
                document_id: string;
                page_number: number;
                extracted_text: string;
              }>(
                "select document_id, page_number, extracted_text from document_pages where document_id = any($1)",
                [documentIds],
              );
              for (const page of pagesResult.rows) {
                pageTexts.set(`${page.document_id}:${page.page_number}`, page.extracted_text);
              }
            }
            const rubricIds = new Set(rubric.map((criterion) => criterion.id));
            const mapped = evidenceRows.map((row) => ({
              criterion_id: row.criterion_id,
              valid:
                rubricIds.has(row.criterion_id) &&
                row.document_id !== null &&
                row.page_number !== null &&
                typeof row.quote_text === "string" &&
                checkQuoteVerbatim({
                  quote_text: row.quote_text,
                  page_text: pageTexts.get(`${row.document_id}:${row.page_number}`) ?? "",
                }).passed,
            }));
            const completeness = computeEvidenceCompleteness({
              rubric,
              evidence: mapped,
              computed_at: new Date().toISOString(),
            });
            const requiredIds = new Set(
              rubric.filter((criterion) => criterion.required).map((criterion) => criterion.id),
            );
            const sampleSize = new Set(
              mapped
                .filter((item) => requiredIds.has(item.criterion_id))
                .map((item) => item.criterion_id),
            ).size;
            const freshest = evidenceRows.reduce<Date | string | null>(
              (newest, row) => (newest === null || row.created_at > newest ? row.created_at : newest),
              null,
            );
            evidenceCompleteness =
              completeness.denominator > 0
                ? {
                    definition: NO_DATA_DEFINITIONS.evidence_completeness,
                    // Ratio metric: the UI renders `${value_seconds}/${denominator}`.
                    value_seconds: completeness.numerator,
                    sample_size: sampleSize,
                    denominator: completeness.denominator,
                    freshness: freshest === null ? null : iso(freshest),
                    state: "measured",
                  }
                : noDataMetric(NO_DATA_DEFINITIONS.evidence_completeness);
          }

          // Agent activity: the visible Fireworks Nexus feed for this goal (most recent 20
          // executions) plus the public demo-run availability gate. Availability is only
          // computed in live mode; a mock-mode deployment shows the honest mock note.
          const executionSummaries = await selectExecutionSummaries(tx, goalId, 20);
          const totalCostUsd = round4(
            executionSummaries.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0),
          );
          // "auto" is the requested router alias, never a served model — exclude it so the
          // served_models list is the router story, not a restatement of requested_model.
          const servedModels = [
            ...new Set(
              executionSummaries
                .map((row) => row.model)
                .filter(
                  (model): model is string =>
                    typeof model === "string" && model !== "" && model !== "auto",
                ),
            ),
          ];
          let demoRunAvailable = false;
          let demoRunNote = DEMO_RUN_MOCK_NOTE;
          if (!getConfig().isMock) {
            const demoTaskResult = await tx.query<TaskRow>(
              `select * from tasks
                where goal_id = $1 and title = $2
                order by created_at desc, id desc
                limit 1`,
              [goalId, DEMO_RUN_TASK_TITLE],
            );
            const demoTaskRow = demoTaskResult.rows[0];
            if (!demoTaskRow) {
              demoRunNote = "The live demo task is not staged on this goal.";
            } else if (demoTaskRow.status !== "ready" && demoTaskRow.status !== "in_progress") {
              demoRunNote = "Demo task is not ready to run.";
            } else {
              const runningResult = await tx.query<{ count: number | string }>(
                `select count(*)::int as count
                   from executions
                  where task_id = $1 and status = 'running'`,
                [demoTaskRow.id],
              );
              if (Number(runningResult.rows[0]?.count ?? 0) > 0) {
                demoRunNote = "A demo run is already in progress.";
              } else {
                const usedResult = await tx.query<{ count: number | string }>(
                  `select count(*)::int as count
                     from executions e
                     join tasks t on t.id = e.task_id
                    where e.goal_id = $1
                      and t.title = $2
                      and e.created_at > now() - make_interval(hours => $3::int)`,
                  [goalId, DEMO_RUN_TASK_TITLE, DEMO_RUN_BUDGET_WINDOW_HOURS],
                );
                const used = Number(usedResult.rows[0]?.count ?? 0);
                const limit = readDemoRunDailyLimit();
                if (used >= limit) {
                  demoRunNote = `Daily demo budget reached (${used} of ${limit} in 24h).`;
                } else {
                  demoRunAvailable = true;
                  demoRunNote = "Runs a real Fireworks Nexus Auto call; budget-capped.";
                }
              }
            }
          }
          const agentActivity: SpaceViewAgentActivity = {
            executions: executionSummaries,
            total_cost_usd: totalCostUsd,
            served_models: servedModels,
            demo_run_available: demoRunAvailable,
            demo_run_note: demoRunNote,
          };

          return {
            goal_id: goalId,
            generated_at: new Date().toISOString(),
            backend: "supabase",
            simulated: false,
            note:
              "LIVE — projection computed from Postgres records (backend supabase, simulated: false): source spaces, coordination requests, tasks and dependencies, plus three metrics (acknowledgement latency, blocked duration, evidence completeness) measured from stored coordination, dependency and evidence rows, and agent_activity listing the most recent agent executions recorded for this goal. Every metric reports state=no_data rather than a fabricated value when no sample exists.",
            goal: {
              id: goal.id,
              title: goal.title,
              status: goal.status,
              criteria_revision: goal.criteria_revision,
            },
            topology: {
              source_spaces: spacesResult.rows.map(mapSourceSpace),
              tasks: tasksResult.rows.map((row) => ({
                id: row.id,
                source_space_id: row.source_space_id,
                title: row.title,
                description: row.description,
                status: row.status,
                priority: row.priority,
                mandate_id: row.mandate_id,
                created_at: iso(row.created_at),
                updated_at: iso(row.updated_at),
              })),
              dependencies: dependenciesResult.rows.map((row) => ({
                id: row.id,
                dependent_task_id: row.dependent_task_id,
                prerequisite_type: row.prerequisite_type,
                prerequisite_id: row.prerequisite_id,
                dependency_kind: row.dependency_kind,
                state: row.state,
                created_at: iso(row.created_at),
                resolved_at: row.resolved_at === null ? null : iso(row.resolved_at),
              })),
            },
            coordination: {
              requests: requestsResult.rows.map(mapCoordinationRequest),
            },
            metrics: {
              acknowledgement_latency: acknowledgementLatency,
              blocked_duration: blockedDuration,
              evidence_completeness: evidenceCompleteness,
            },
            event_cursor: maxSeq === null || maxSeq === undefined ? null : Number(maxSeq),
            agent_activity: agentActivity,
          };
        }),
      );
    },

    async listGoalExecutionSummaries(
      goalId: string,
      limit = 20,
    ): Promise<SpaceViewExecutionSummary[]> {
      const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 100) : 20;
      return withDb("listGoalExecutionSummaries", (db) =>
        db.transaction(async (tx) => {
          const goalResult = await tx.query<{ id: string }>(
            "select id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          return selectExecutionSummaries(tx, goalId, safeLimit);
        }),
      );
    },

    async getDemoRunTask(goalId: string): Promise<TaskRecord | null> {
      return withDb("getDemoRunTask", async (db) => {
        const result = await db.query<TaskRow>(
          `select * from tasks
            where goal_id = $1 and title = $2
            order by created_at desc, id desc
            limit 1`,
          [goalId, DEMO_RUN_TASK_TITLE],
        );
        const row = result.rows[0];
        return row ? mapTask(row) : null;
      });
    },

    async countRecentDemoRuns(goalId: string, hours: number): Promise<number> {
      const windowHours = Number.isFinite(hours) ? Math.max(1, Math.trunc(hours)) : 24;
      return withDb("countRecentDemoRuns", async (db) => {
        const result = await db.query<{ count: number | string }>(
          `select count(*)::int as count
             from executions e
             join tasks t on t.id = e.task_id
            where e.goal_id = $1
              and t.title = $2
              and e.created_at > now() - make_interval(hours => $3::int)`,
          [goalId, DEMO_RUN_TASK_TITLE, windowHours],
        );
        return Number(result.rows[0]?.count ?? 0);
      });
    },

    /**
     * Self-serve sign-up provisioning (POST /api/v1/auth/signup): one personal organization +
     * ACTIVE HUMAN principal per Supabase auth user. Deterministic slug derived from the auth
     * user id makes re-runs safe; an existing principal row is returned as-is (created: false).
     */
    async provisionAccount(
      input: AccountProvisionInput,
    ): Promise<AccountProvisionResult> {
      return withDb("provisionAccount", (db) =>
        db.transaction(async (tx) => {
          const existing = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from principals where auth_user_id = $1 limit 1",
            [input.auth_user_id],
          );
          if (existing.rows[0]) {
            return {
              principal_id: existing.rows[0].id,
              organization_id: existing.rows[0].organization_id,
              created: false,
            };
          }

          const organizationId = crypto.randomUUID();
          const principalId = crypto.randomUUID();
          // ^[a-z0-9][a-z0-9-]{1,62}$. Derived from the auth user id's RANDOM tail (v4 uuids
          // put their randomness there): the leading bytes can repeat across issuers, and a
          // shared prefix would collide on organizations_slug_unique (caught by the signup
          // contract tests). Uniqueness still ultimately rests on the unique auth_user_id.
          const slug = `ws-${input.auth_user_id.replace(/-/g, "").slice(-12)}`;
          const workspaceName = `${input.display_name.trim().slice(0, 152)}'s workspace`;

          await tx.query(
            "insert into organizations (id, name, slug) values ($1, $2, $3)",
            [organizationId, workspaceName, slug],
          );
          await tx.query(
            `insert into principals (
               id, organization_id, principal_type, display_name, auth_user_id, email, status
             ) values ($1, $2, 'human', $3, $4, $5, 'active')`,
            [
              principalId,
              organizationId,
              input.display_name.trim(),
              input.auth_user_id,
              input.email.trim().toLowerCase(),
            ],
          );
          return {
            principal_id: principalId,
            organization_id: organizationId,
            created: true,
          };
        }),
      );
    },

    // -----------------------------------------------------------------------
    // Account security: identity lookup, single-use tokens, recovery codes
    // -----------------------------------------------------------------------

    async findAccountByEmail(email: string): Promise<AccountIdentityRecord | null> {
      return withDb("findAccountByEmail", async (db) => {
        const result = await db.query<{
          id: string;
          organization_id: string;
          auth_user_id: string | null;
          email: string | null;
          display_name: string;
          email_verified_at: Date | string | null;
        }>(
          `select id, organization_id, auth_user_id, email, display_name, email_verified_at
             from principals
            where lower(email) = lower($1) and status = 'active' and principal_type = 'human'
            limit 1`,
          [email.trim()],
        );
        const row = result.rows[0];
        if (!row) return null;
        return {
          principal_id: row.id,
          organization_id: row.organization_id,
          auth_user_id: row.auth_user_id,
          email: row.email,
          display_name: row.display_name,
          email_verified_at:
            row.email_verified_at === null
              ? null
              : typeof row.email_verified_at === "string"
                ? row.email_verified_at
                : row.email_verified_at.toISOString(),
        };
      });
    },

    async getAccountIdentity(
      principalId: string,
      organizationId: string,
    ): Promise<AccountIdentityRecord | null> {
      return withDb("getAccountIdentity", async (db) => {
        const result = await db.query<{
          id: string;
          organization_id: string;
          auth_user_id: string | null;
          email: string | null;
          display_name: string;
          email_verified_at: Date | string | null;
        }>(
          `select id, organization_id, auth_user_id, email, display_name, email_verified_at
             from principals
            where id = $1 and organization_id = $2
            limit 1`,
          [principalId, organizationId],
        );
        const row = result.rows[0];
        if (!row) return null;
        return {
          principal_id: row.id,
          organization_id: row.organization_id,
          auth_user_id: row.auth_user_id,
          email: row.email,
          display_name: row.display_name,
          email_verified_at:
            row.email_verified_at === null
              ? null
              : typeof row.email_verified_at === "string"
                ? row.email_verified_at
                : row.email_verified_at.toISOString(),
        };
      });
    },

    async createAuthToken(input: AuthTokenCreateInput): Promise<void> {
      await withDb("createAuthToken", async (db) => {
        await db.query(
          `insert into auth_tokens (organization_id, principal_id, purpose, token_hash, expires_at)
           values ($1, $2, $3, $4, $5::timestamptz)`,
          [input.organization_id, input.principal_id, input.purpose, input.token_hash, input.expires_at],
        );
      });
    },

    async consumeAuthToken(
      purpose: AuthTokenPurpose,
      tokenHash: string,
    ): Promise<{ principal_id: string; organization_id: string } | null> {
      return withDb("consumeAuthToken", async (db) => {
        const result = await db.query<{ principal_id: string; organization_id: string }>(
          `update auth_tokens
              set consumed_at = now()
            where purpose = $1 and token_hash = $2
              and consumed_at is null and expires_at > now()
            returning principal_id, organization_id`,
          [purpose, tokenHash],
        );
        return result.rows[0] ?? null;
      });
    },

    async markEmailVerified(principalId: string, organizationId: string): Promise<boolean> {
      return withDb("markEmailVerified", async (db) => {
        const result = await db.query<{ id: string }>(
          `update principals
              set email_verified_at = now(), updated_at = now()
            where id = $1 and organization_id = $2 and email_verified_at is null
            returning id`,
          [principalId, organizationId],
        );
        return result.rows.length > 0;
      });
    },

    async countOwnedGoals(principalId: string, organizationId: string): Promise<number> {
      return withDb("countOwnedGoals", async (db) => {
        const result = await db.query<{ count: number | string }>(
          `select count(*)::int as count
             from goal_spaces
            where owner_principal_id = $1 and organization_id = $2`,
          [principalId, organizationId],
        );
        return Number(result.rows[0]?.count ?? 0);
      });
    },

    async replaceRecoveryCodes(
      principalId: string,
      organizationId: string,
      codeHashes: readonly string[],
    ): Promise<void> {
      await withDb("replaceRecoveryCodes", (db) =>
        db.transaction(async (tx) => {
          await tx.query("delete from recovery_codes where principal_id = $1", [principalId]);
          for (const hash of codeHashes) {
            await tx.query(
              `insert into recovery_codes (organization_id, principal_id, code_hash)
               values ($1, $2, $3)`,
              [organizationId, principalId, hash],
            );
          }
        }),
      );
    },

    async consumeRecoveryCode(
      email: string,
      codeHash: string,
    ): Promise<{ principal_id: string; organization_id: string } | null> {
      return withDb("consumeRecoveryCode", (db) =>
        db.transaction(async (tx) => {
          const principal = await tx.query<{ id: string; organization_id: string }>(
            `select id, organization_id from principals
              where lower(email) = lower($1) and status = 'active' and principal_type = 'human'
              limit 1`,
            [email.trim()],
          );
          const owner = principal.rows[0];
          if (!owner) return null;
          const consumed = await tx.query<{ principal_id: string; organization_id: string }>(
            `update recovery_codes
                set consumed_at = now()
              where principal_id = $1 and code_hash = $2 and consumed_at is null
              returning principal_id, organization_id`,
            [owner.id, codeHash],
          );
          return consumed.rows[0] ?? null;
        }),
      );
    },

    // -----------------------------------------------------------------------
    // Membership management (per-Space authorization surface)
    // -----------------------------------------------------------------------

    async grantMembership(
      goalId: string,
      input: MembershipGrantInput,
      ctx: CommandContext,
    ): Promise<CommandResult<MembershipRecord>> {
      return withDb("grantMembership", (db) =>
        db.transaction(async (tx) => {
          const operation = "member.grant";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goalId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<MembershipRecord>;

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(
            goalResult.rows[0].organization_id,
            ctx,
            "GOAL_NOT_FOUND",
            "Goal Space not found or not visible.",
            { goal_id: goalId },
          );

          const sourceSpaceId = input.source_space_id ?? null;
          if (sourceSpaceId !== null) {
            const spaceResult = await tx.query<{ id: string; goal_id: string }>(
              "select id, goal_id from source_spaces where id = $1",
              [sourceSpaceId],
            );
            const space = spaceResult.rows[0];
            if (!space) {
              throw new StoreError("SOURCE_SPACE_NOT_FOUND", "Source Space not found or not visible.", 404, {
                source_space_id: sourceSpaceId,
              });
            }
            if (space.goal_id !== goalId) {
              throw new StoreError(
                "SOURCE_SPACE_GOAL_MISMATCH",
                "source_space_id must reference a Source Space in the same Goal Space.",
                422,
                { source_space_id: sourceSpaceId, goal_id: goalId },
              );
            }
          }

          await assertScope(tx, ctx, "member.grant", goalId, sourceSpaceId);
          await assertCanGrantRole(tx, ctx, goalId, sourceSpaceId, input.role);

          const memberResult = await tx.query<{ id: string; display_name: string; email: string | null }>(
            `select id, display_name, email from principals
              where lower(email) = lower($1) and organization_id = $2
                and status = 'active' and principal_type = 'human'
              limit 1`,
            [input.email.trim(), ctx.organizationId],
          );
          const member = memberResult.rows[0];
          if (!member) {
            throw new StoreError(
              "PRINCIPAL_NOT_FOUND",
              "No active human member with that email in this organization.",
              404,
              { email: input.email.trim().toLowerCase() },
            );
          }

          const existing = await tx.query<{ id: string }>(
            `select id from memberships
              where goal_id = $1 and principal_id = $2 and status = 'active'
                and ${sourceSpaceId === null ? "source_space_id is null" : "source_space_id = $3"}
              limit 1`,
            sourceSpaceId === null ? [goalId, member.id] : [goalId, member.id, sourceSpaceId],
          );
          if (existing.rows[0]) {
            throw new StoreError(
              "MEMBERSHIP_ALREADY_EXISTS",
              "That member already holds this role at this scope.",
              409,
              { goal_id: goalId, source_space_id: sourceSpaceId },
            );
          }

          const inserted = await tx.query<{
            id: string;
            organization_id: string;
            goal_id: string;
            source_space_id: string | null;
            principal_id: string;
            role: MembershipRole;
            status: "active" | "revoked";
            granted_by_principal_id: string;
            created_at: Date | string;
            revoked_at: Date | string | null;
          }>(
            `insert into memberships (
               organization_id, goal_id, source_space_id, principal_id, role, status,
               granted_by_principal_id
             ) values ($1, $2, $3, $4, $5, 'active', $6)
             returning *`,
            [ctx.organizationId, goalId, sourceSpaceId, member.id, input.role, ctx.principalId],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("membership insert returned no row");
          const record = mapMembershipRow({
            ...row,
            email: member.email,
            display_name: member.display_name,
          });
          const event = await insertEvent(tx, {
            organizationId: ctx.organizationId,
            goalId,
            sourceSpaceId,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "membership.granted",
            aggregateType: "membership",
            aggregateId: record.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              membership_id: record.id,
              principal_id: record.principal_id,
              role: record.role,
              goal_id: goalId,
              source_space_id: sourceSpaceId,
              simulated: false,
            },
          });
          const result: CommandResult<MembershipRecord> = { data: record, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async revokeMembership(
      membershipId: string,
      ctx: CommandContext,
    ): Promise<CommandResult<MembershipRecord>> {
      return withDb("revokeMembership", (db) =>
        db.transaction(async (tx) => {
          const operation = "member.revoke";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { membershipId }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<MembershipRecord>;

          const currentResult = await tx.query<{
            id: string;
            organization_id: string;
            goal_id: string;
            source_space_id: string | null;
            principal_id: string;
            role: MembershipRole;
            status: "active" | "revoked";
            granted_by_principal_id: string;
            created_at: Date | string;
            revoked_at: Date | string | null;
            display_name: string;
            email: string | null;
          }>(
            `select m.*, p.display_name, p.email
               from memberships m
               join principals p on p.id = m.principal_id
              where m.id = $1
              for update of m`,
            [membershipId],
          );
          const current = currentResult.rows[0];
          if (!current) {
            throw new StoreError("MEMBERSHIP_NOT_FOUND", "Membership not found or not visible.", 404, {
              membership_id: membershipId,
            });
          }
          assertTenant(current.organization_id, ctx, "MEMBERSHIP_NOT_FOUND", "Membership not found or not visible.", {
            membership_id: membershipId,
          });
          await assertScope(tx, ctx, "member.revoke", current.goal_id, current.source_space_id);
          await assertCanGrantRole(tx, ctx, current.goal_id, current.source_space_id, current.role);
          if (current.status === "revoked") {
            throw new StoreError(
              "MEMBERSHIP_ALREADY_REVOKED",
              "That membership is already revoked.",
              409,
              { membership_id: membershipId },
            );
          }
          // Never revoke the last active goal-wide owner of a goal.
          if (current.role === "owner" && current.source_space_id === null) {
            const owners = await tx.query<{ count: number }>(
              `select count(*)::int as count from memberships
                where goal_id = $1 and role = 'owner' and source_space_id is null and status = 'active'`,
              [current.goal_id],
            );
            if (Number(owners.rows[0]?.count ?? 0) <= 1) {
              throw new StoreError(
                "FORBIDDEN",
                "The last goal-wide owner cannot be removed.",
                409,
                { reason: "last_owner", membership_id: membershipId },
              );
            }
          }
          const updated = await tx.query<{
            id: string;
            organization_id: string;
            goal_id: string;
            source_space_id: string | null;
            principal_id: string;
            role: MembershipRole;
            status: "active" | "revoked";
            granted_by_principal_id: string;
            created_at: Date | string;
            revoked_at: Date | string | null;
          }>(
            `update memberships set status = 'revoked', revoked_at = now()
              where id = $1 and status = 'active'
              returning *`,
            [membershipId],
          );
          const row = updated.rows[0];
          if (!row) throw new Error("membership revoke returned no row");
          const record = mapMembershipRow({
            ...row,
            email: current.email,
            display_name: current.display_name,
          });
          const event = await insertEvent(tx, {
            organizationId: ctx.organizationId,
            goalId: record.goal_id,
            sourceSpaceId: record.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "membership.revoked",
            aggregateType: "membership",
            aggregateId: record.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              membership_id: record.id,
              principal_id: record.principal_id,
              role: record.role,
              goal_id: record.goal_id,
              source_space_id: record.source_space_id,
              simulated: false,
            },
          });
          const result: CommandResult<MembershipRecord> = { data: record, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async listMemberships(goalId: string, organizationId?: string): Promise<MembershipRecord[]> {
      return withDb("listMemberships", async (db) => {
        const goalResult =
          organizationId === undefined
            ? await db.query<{ id: string }>("select id from goal_spaces where id = $1", [goalId])
            : await db.query<{ id: string }>(
                "select id from goal_spaces where id = $1 and organization_id = $2",
                [goalId, organizationId],
              );
        if (!goalResult.rows[0]) {
          throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
            goal_id: goalId,
          });
        }
        const result = await db.query<{
          id: string;
          organization_id: string;
          goal_id: string;
          source_space_id: string | null;
          principal_id: string;
          role: MembershipRole;
          status: "active" | "revoked";
          granted_by_principal_id: string;
          created_at: Date | string;
          revoked_at: Date | string | null;
          display_name: string;
          email: string | null;
        }>(
          `select m.*, p.display_name, p.email
             from memberships m
             join principals p on p.id = m.principal_id
            where m.goal_id = $1
            order by m.created_at asc, m.id asc`,
          [goalId],
        );
        return result.rows.map(mapMembershipRow);
      });
    },

    async createDocument(
      goalId: string,
      input: DocumentCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<DocumentRecord>> {
      return withDb("createDocument", (db) =>
        db.transaction(async (tx) => {
          const operation = "document.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { goalId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<DocumentRecord>;

          const goalResult = await tx.query<{ id: string; organization_id: string }>(
            "select id, organization_id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          assertTenant(goalResult.rows[0].organization_id, ctx, "GOAL_NOT_FOUND", "Goal Space not found or not visible.", { goal_id: goalId });
          await assertScope(tx, ctx, "document.create", goalId, input.source_space_id ?? null);
          const sourceSpaceId = input.source_space_id ?? null;
          if (sourceSpaceId !== null) {
            const spaceResult = await tx.query<{ id: string; goal_id: string }>(
              "select id, goal_id from source_spaces where id = $1",
              [sourceSpaceId],
            );
            const space = spaceResult.rows[0];
            if (!space) {
              throw new StoreError(
                "SOURCE_SPACE_NOT_FOUND",
                "Source Space not found or not visible.",
                404,
                { source_space_id: sourceSpaceId },
              );
            }
            if (space.goal_id !== goalId) {
              throw new StoreError(
                "SOURCE_SPACE_GOAL_MISMATCH",
                "source_space_id must reference a Source Space in the same Goal Space.",
                422,
                { source_space_id: sourceSpaceId, goal_id: goalId },
              );
            }
          }

          // Idempotent per goal + content sha256: the same bytes in the same goal resolve to
          // the existing document row and its original document.uploaded event.
          const existingResult = await tx.query<DocumentRow>(
            `select d.*,
                    (select count(*)::int from document_pages p where p.document_id = d.id) as page_count
               from documents d
              where d.goal_id = $1 and d.content_sha256 = $2
              order by d.created_at asc, d.id asc
              limit 1`,
            [goalId, input.content_sha256],
          );
          let existing = existingResult.rows[0];

          let row: DocumentRow | undefined;
          if (!existing) {
            const inserted = await tx.query<DocumentRow>(
              `insert into documents (
                 organization_id, goal_id, source_space_id, original_filename, content_type,
                 byte_size, storage_key, content_sha256, document_date, extraction_status,
                 extraction_error, uploaded_by_principal_id
               ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', null, $10)
               on conflict (storage_key) do nothing
               returning *`,
              [
                ctx.organizationId,
                goalId,
                sourceSpaceId,
                input.original_filename,
                input.content_type,
                input.byte_size,
                input.storage_key,
                input.content_sha256,
                input.document_date ?? null,
                ctx.principalId,
              ],
            );
            row = inserted.rows[0];
            if (!row) {
              // Race on storage_key: read the winner.
              const winner = await tx.query<DocumentRow>(
                `select d.*,
                        (select count(*)::int from document_pages p where p.document_id = d.id) as page_count
                   from documents d
                  where d.storage_key = $1`,
                [input.storage_key],
              );
              existing = winner.rows[0];
            }
          }

          if (existing) {
            const existingDoc = mapDocument(existing);
            let event = await selectUploadEventForDocument(tx, existingDoc.id);
            if (!event) {
              event = await insertSystemEvent(tx, {
                organizationId: existingDoc.organization_id,
                goalId: existingDoc.goal_id,
                eventType: "document.uploaded",
                aggregateType: "document",
                aggregateId: existingDoc.id,
                data: {
                  goal_id: existingDoc.goal_id,
                  document_id: existingDoc.id,
                  original_filename: existingDoc.original_filename,
                  content_sha256: existingDoc.content_sha256,
                  byte_size: existingDoc.byte_size,
                  extraction_status: existingDoc.extraction_status,
                  deduplicated: true,
                },
              });
            }
            const result: CommandResult<DocumentRecord> = { data: existingDoc, event };
            await completeIdempotent(tx, idem.id, 201, result);
            return result;
          }

          if (!row) throw new Error("documents insert returned no row");
          const document = mapDocument(row);
          const event = await insertEvent(tx, {
            organizationId: ctx.organizationId,
            goalId,
            sourceSpaceId: document.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "document.uploaded",
            aggregateType: "document",
            aggregateId: document.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              goal_id: goalId,
              document_id: document.id,
              original_filename: document.original_filename,
              content_sha256: document.content_sha256,
              byte_size: document.byte_size,
              extraction_status: document.extraction_status,
              source_space_id: document.source_space_id,
              simulated: false,
            },
          });
          const result: CommandResult<DocumentRecord> = { data: document, event };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async getDocument(documentId: string, organizationId?: string): Promise<DocumentRecord | null> {
      return withDb("getDocument", (db) => selectDocumentById(db, documentId, organizationId));
    },

    async listDocuments(goalId: string, organizationId?: string): Promise<DocumentRecord[]> {
      return withDb("listDocuments", (db) =>
        db.transaction(async (tx) => {
          const goalResult =
            organizationId === undefined
              ? await tx.query<{ id: string }>("select id from goal_spaces where id = $1", [goalId])
              : await tx.query<{ id: string }>(
                  "select id from goal_spaces where id = $1 and organization_id = $2",
                  [goalId, organizationId],
                );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
          const result = await tx.query<DocumentRow>(
            `select d.*,
                    (select count(*)::int from document_pages p where p.document_id = d.id) as page_count
               from documents d
              where d.goal_id = $1
              order by d.created_at desc, d.id asc`,
            [goalId],
          );
          return result.rows.map(mapDocument);
        }),
      );
    },

    async getDocumentPages(documentId: string): Promise<DocumentPageRecord[]> {
      return withDb("getDocumentPages", async (db) => {
        const result = await db.query<DocumentPageRow>(
          `select * from document_pages
            where document_id = $1
            order by page_number asc`,
          [documentId],
        );
        return result.rows.map(mapDocumentPage);
      });
    },

    async updateDocumentExtraction(
      documentId: string,
      update: DocumentExtractionUpdate,
    ): Promise<DocumentRecord | null> {
      return withDb("updateDocumentExtraction", (db) =>
        db.transaction(async (tx) => {
          const currentResult = await tx.query<DocumentRow>(
            "select * from documents where id = $1 for update",
            [documentId],
          );
          const current = currentResult.rows[0];
          if (!current) return null;
          const oldStatus = current.extraction_status as DocumentExtractionStatus;
          const oldError = current.extraction_error;

          if (update.status === "processing") {
            await tx.query(
              `update documents
                  set extraction_status = 'processing', extraction_error = null
                where id = $1`,
              [documentId],
            );
            return selectDocumentById(tx, documentId);
          }

          if (update.status === "completed") {
            if (!Array.isArray(update.pages) || update.pages.length === 0) {
              throw new StoreError(
                "VALIDATION_FAILED",
                "Completed extraction requires at least one page row.",
                422,
                { document_id: documentId },
              );
            }
            const seen = new Set<number>();
            for (const page of update.pages) {
              if (
                !Number.isInteger(page.page_number) ||
                page.page_number < 1 ||
                seen.has(page.page_number)
              ) {
                throw new StoreError(
                  "VALIDATION_FAILED",
                  "Page numbers must be unique positive integers (one-based).",
                  422,
                  { document_id: documentId, page_number: page.page_number },
                );
              }
              seen.add(page.page_number);
              await tx.query(
                `insert into document_pages (document_id, page_number, extracted_text, text_sha256)
                 values ($1, $2, $3, $4)
                 on conflict (document_id, page_number)
                 do update set extracted_text = excluded.extracted_text,
                               text_sha256 = excluded.text_sha256`,
                [
                  documentId,
                  page.page_number,
                  page.extracted_text,
                  createHash("sha256").update(page.extracted_text, "utf8").digest("hex"),
                ],
              );
            }
            await tx.query(
              `update documents
                  set extraction_status = 'completed', extraction_error = null
                where id = $1`,
              [documentId],
            );
            if (oldStatus !== "completed") {
              await insertSystemEvent(tx, {
                organizationId: current.organization_id,
                goalId: current.goal_id,
                eventType: "document.extraction_completed",
                aggregateType: "document",
                aggregateId: documentId,
                data: {
                  document_id: documentId,
                  goal_id: current.goal_id,
                  extraction_status: "completed",
                  page_count: update.pages.length,
                },
              });
            }
            return selectDocumentById(tx, documentId);
          }

          const errorText =
            typeof update.error === "string" && update.error.trim() !== ""
              ? update.error.trim().slice(0, 500)
              : "Document extraction failed without a detailed error.";
          await tx.query(
            `update documents
                set extraction_status = $2, extraction_error = $3
              where id = $1`,
            [documentId, update.status, errorText],
          );
          if (oldStatus !== update.status || oldError !== errorText) {
            await insertSystemEvent(tx, {
              organizationId: current.organization_id,
              goalId: current.goal_id,
              eventType: "document.extraction_failed",
              aggregateType: "document",
              aggregateId: documentId,
              data: {
                document_id: documentId,
                goal_id: current.goal_id,
                extraction_status: update.status,
                error: errorText,
              },
            });
          }
          return selectDocumentById(tx, documentId);
        }),
      );
    },

    async submitArtifactVersion(
      versionId: string,
      ctx: CommandContext,
    ): Promise<CommandResult<ArtifactVersionRecord>> {
      return withDb("submitArtifactVersion", (db) =>
        db.transaction(async (tx) => {
          const operation = "artifact.submit";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { versionId }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CommandResult<ArtifactVersionRecord>;

          const currentResult = await tx.query<ArtifactVersionRow>(
            "select * from artifact_versions where id = $1",
            [versionId],
          );
          const current = currentResult.rows[0];
          if (!current) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_FOUND",
              "Artifact version not found or not visible.",
              404,
              { artifact_version_id: versionId },
            );
          }
          const ownerResult = await tx.query<{
            organization_id: string;
            goal_id: string;
            source_space_id: string | null;
          }>(
            "select organization_id, goal_id, source_space_id from artifacts where id = $1",
            [current.artifact_id],
          );
          const owner = ownerResult.rows[0];
          if (!owner) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_FOUND",
              "Artifact version not found or not visible.",
              404,
              { artifact_version_id: versionId },
            );
          }
          assertTenant(owner.organization_id, ctx, "ARTIFACT_VERSION_NOT_FOUND", "Artifact version not found or not visible.", { artifact_version_id: versionId });
          await assertScope(tx, ctx, "artifact.submit", owner.goal_id, owner.source_space_id);
          if (current.status !== "draft") {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_SUBMITTABLE",
              `Only a draft version can be submitted (current: ${current.status}).`,
              409,
              { artifact_version_id: versionId, current_status: current.status },
            );
          }

          // Status-only transition: protect_submitted_artifact_version allows the status
          // column (and submitted_at) to change, never the content fields.
          const updatedResult = await tx.query<ArtifactVersionRow>(
            `update artifact_versions
                set status = 'submitted', submitted_at = now()
              where id = $1 and status = 'draft'
              returning *`,
            [versionId],
          );
          const updated = updatedResult.rows[0];
          if (!updated) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_SUBMITTABLE",
              "Only a draft version can be submitted.",
              409,
              { artifact_version_id: versionId },
            );
          }
          const version = mapArtifactVersion(updated);
          const artifactResult = await tx.query<ArtifactRow>(
            "select * from artifacts where id = $1",
            [version.artifact_id],
          );
          const artifact = artifactResult.rows[0];
          if (!artifact) throw new Error("artifact row missing for artifact version");
          const event = await insertEvent(tx, {
            organizationId: artifact.organization_id,
            goalId: artifact.goal_id,
            sourceSpaceId: artifact.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "artifact_version.submitted",
            aggregateType: "artifact_version",
            aggregateId: version.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              version_id: version.id,
              artifact_id: version.artifact_id,
              version_number: version.version_number,
              status: version.status,
              submitted_at: version.submitted_at,
              simulated: false,
            },
          });
          const result: CommandResult<ArtifactVersionRecord> = { data: version, event };
          await completeIdempotent(tx, idem.id, 200, result);
          return result;
        }),
      );
    },

    async getTask(
      goalId: string,
      sourceSpaceId: string,
      taskId: string,
    ): Promise<TaskRecord | null> {
      return withDb("getTask", async (db) => {
        const result = await db.query<TaskRow>(
          "select * from tasks where id = $1 and goal_id = $2 and source_space_id = $3",
          [taskId, goalId, sourceSpaceId],
        );
        const row = result.rows[0];
        return row ? mapTask(row) : null;
      });
    },

    async getMandate(mandateId: string): Promise<MandateRecord | null> {
      return withDb("getMandate", async (db) => {
        const result = await db.query<MandateRow>("select * from mandates where id = $1", [
          mandateId,
        ]);
        const row = result.rows[0];
        return row ? mapMandate(row) : null;
      });
    },

    async createExecution(
      input: CreateExecutionInput,
      ctx: CommandContext,
    ): Promise<ExecutionCommandResult<ExecutionRecord>> {
      return withDb("createExecution", (db) =>
        db.transaction(async (tx) => {
          const operation = "execution.create";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, input),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            // DB-level replay (same key seen before, e.g. on a fresh serverless instance):
            // flag it so the orchestrator skips the provider call instead of re-billing it.
            return {
              ...(idem.response as ExecutionCommandResult<ExecutionRecord>),
              replayed: true,
            };
          }

          // Execution requires the task and its mandate to live in the same Source Space
          // (executions_task_space_fk / executions_mandate_space_fk back this in SQL).
          // FOR UPDATE serializes concurrent createExecution calls on the same task: the
          // demo-run invariants below are checked after the lock is held, so a burst of
          // parallel POSTs cannot all pass a stale count.
          const taskResult = await tx.query<TaskRow>(
            "select * from tasks where id = $1 for update",
            [input.task_id],
          );
          const task = taskResult.rows[0];
          if (!task) {
            throw new StoreError("TASK_NOT_FOUND", "Task not found or not visible.", 404, {
              task_id: input.task_id,
            });
          }
          assertTenant(task.organization_id, ctx, "TASK_NOT_FOUND", "Task not found or not visible.", { task_id: input.task_id });
          await assertScope(tx, ctx, "task.execute", task.goal_id, task.source_space_id);
          const mandateResult = await tx.query<MandateRow>(
            "select * from mandates where id = $1",
            [input.mandate_id],
          );
          const mandate = mandateResult.rows[0];
          if (!mandate) {
            throw new StoreError("MANDATE_NOT_FOUND", "Mandate not found or not visible.", 404, {
              mandate_id: input.mandate_id,
            });
          }
          assertTenant(mandate.organization_id, ctx, "MANDATE_NOT_FOUND", "Mandate not found or not visible.", { mandate_id: input.mandate_id });
          if (mandate.source_space_id !== task.source_space_id) {
            throw new StoreError(
              "MANDATE_SCOPE_DENIED",
              "The mandate is not scoped to this Source Space.",
              422,
              { mandate_id: mandate.id, task_id: task.id, source_space_id: task.source_space_id },
            );
          }

          // Public demo-run invariants, enforced under the task row lock taken above:
          // the handler preconditions are a fast-fail, but only this check is race-safe.
          // A concurrent burst now serializes here; the second request sees the first's
          // running row (or spent budget) and gets the honest 409/429.
          if (input.demo_run_budget) {
            const { limit, window_hours } = input.demo_run_budget;
            const windowHours = Number.isFinite(window_hours)
              ? Math.max(1, Math.trunc(window_hours))
              : 24;
            const running = await tx.query<{ id: string }>(
              "select id from executions where task_id = $1 and status = 'running' limit 1",
              [task.id],
            );
            if (running.rows.length > 0) {
              throw new StoreError(
                "DEMO_RUN_ALREADY_RUNNING",
                "A demo run is already in progress.",
                409,
                { task_id: task.id },
              );
            }
            const usedResult = await tx.query<{ count: number | string }>(
              `select count(*)::int as count
                 from executions e
                 join tasks t on t.id = e.task_id
                where e.goal_id = $1
                  and t.title = $2
                  and e.created_at > now() - make_interval(hours => $3::int)`,
              [task.goal_id, DEMO_RUN_TASK_TITLE, windowHours],
            );
            const used = Number(usedResult.rows[0]?.count ?? 0);
            if (used >= limit) {
              throw new StoreError(
                "DEMO_RUN_BUDGET_EXCEEDED",
                "Daily demo budget reached; try again later.",
                429,
                { limit, used, window_hours: windowHours },
              );
            }
          }

          const inserted = await tx.query<ExecutionRow>(
            `insert into executions (
               organization_id, goal_id, source_space_id, task_id, principal_id, mandate_id,
               provider, model, runtime_id, status, trace_id, started_at
             ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'running', $10, now())
             returning *`,
            [
              task.organization_id,
              task.goal_id,
              task.source_space_id,
              task.id,
              input.agent_principal_id,
              mandate.id,
              input.provider,
              input.model,
              input.runtime_id ?? "fireworks-nexus",
              ctx.traceId,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("executions insert returned no row");
          const execution = mapExecution(row, null, input.execution_mode);
          const events: DomainEventRecord[] = [
            await insertEvent(tx, {
              organizationId: execution.organization_id,
              goalId: execution.goal_id,
              sourceSpaceId: execution.source_space_id,
              actorPrincipalId: ctx.principalId,
              actorType: "human",
              eventType: "execution.created",
              aggregateType: "execution",
              aggregateId: execution.id,
              traceId: ctx.traceId,
              idempotencyKey: ctx.idempotencyKey,
              data: {
                execution_id: execution.id,
                task_id: execution.task_id,
                mandate_id: execution.mandate_id,
                agent_principal_id: execution.principal_id,
                runtime_id: execution.runtime_id,
                provider: execution.provider,
                model: execution.model,
                execution_mode: execution.execution_mode,
                status: execution.status,
                simulated: false,
              },
            }),
            await insertEvent(tx, {
              organizationId: execution.organization_id,
              goalId: execution.goal_id,
              sourceSpaceId: execution.source_space_id,
              actorPrincipalId: ctx.principalId,
              actorType: "human",
              eventType: "execution.started",
              aggregateType: "execution",
              aggregateId: execution.id,
              traceId: ctx.traceId,
              idempotencyKey: ctx.idempotencyKey,
              data: {
                execution_id: execution.id,
                started_at: execution.started_at,
                status: execution.status,
                simulated: false,
              },
            }),
          ];
          const result: ExecutionCommandResult<ExecutionRecord> = { data: execution, events };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async completeExecutionWithDraftVersion(
      executionId: string,
      input: ExecutionCompletionInput,
      ctx: CommandContext,
    ): Promise<
      ExecutionCommandResult<{
        execution: ExecutionRecord;
        artifact_version: ArtifactVersionRecord;
        evidence: EvidenceRecord[];
      }>
    > {
      type CompletionResult = ExecutionCommandResult<{
        execution: ExecutionRecord;
        artifact_version: ArtifactVersionRecord;
        evidence: EvidenceRecord[];
      }>;
      return withDb("completeExecutionWithDraftVersion", (db) =>
        db.transaction(async (tx) => {
          const operation = "execution.complete";
          // Idempotency identity = (execution, key). The completion payload is PROVIDER
          // output (served model, usage, duration, content), not caller input: hashing it
          // would turn a same-key retry after a process restart into a false
          // IDEMPOTENCY_KEY_REUSED conflict. Reusing this key for a DIFFERENT execution is
          // still rejected by execution.create's strict request hash.
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { executionId }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as CompletionResult;

          const executionResult = await tx.query<ExecutionRow>(
            "select * from executions where id = $1 for update",
            [executionId],
          );
          const executionRow = executionResult.rows[0];
          if (!executionRow) {
            throw new StoreError("EXECUTION_NOT_FOUND", "Execution not found or not visible.", 404, {
              execution_id: executionId,
            });
          }
          assertTenant(executionRow.organization_id, ctx, "EXECUTION_NOT_FOUND", "Execution not found or not visible.", { execution_id: executionId });
          await assertScope(tx, ctx, "task.execute", executionRow.goal_id, executionRow.source_space_id);
          if (executionRow.status !== "running") {
            throw new StoreError(
              "EXECUTION_STATE_INVALID",
              `Execution status is "${executionRow.status}"; only a running execution can be completed.`,
              409,
              { execution_id: executionId, status: executionRow.status },
            );
          }

          const events: DomainEventRecord[] = [];

          // Reuse the task's artifact of the same type; append the next version number
          // (unique (artifact_id, version_number), migration 001). `for update` serializes
          // concurrent completions so the numbering cannot race.
          const existingArtifactResult = await tx.query<ArtifactRow>(
            `select * from artifacts
              where task_id = $1 and artifact_type = $2
              order by created_at asc, id asc
              limit 1
              for update`,
            [executionRow.task_id, input.artifact.artifact_type],
          );
          let artifactRow = existingArtifactResult.rows[0];
          if (!artifactRow) {
            const insertedArtifact = await tx.query<ArtifactRow>(
              `insert into artifacts (
                 organization_id, goal_id, source_space_id, task_id, name, artifact_type,
                 current_version_number, created_by_principal_id
               ) values ($1, $2, $3, $4, $5, $6, 0, $7)
               returning *`,
              [
                executionRow.organization_id,
                executionRow.goal_id,
                executionRow.source_space_id,
                executionRow.task_id,
                input.artifact.name,
                input.artifact.artifact_type,
                ctx.principalId,
              ],
            );
            artifactRow = insertedArtifact.rows[0];
            if (!artifactRow) throw new Error("artifacts insert returned no row");
            events.push(
              await insertEvent(tx, {
                organizationId: artifactRow.organization_id,
                goalId: artifactRow.goal_id,
                sourceSpaceId: artifactRow.source_space_id,
                actorPrincipalId: ctx.principalId,
                actorType: "human",
                eventType: "artifact.created",
                aggregateType: "artifact",
                aggregateId: artifactRow.id,
                traceId: ctx.traceId,
                idempotencyKey: ctx.idempotencyKey,
                data: {
                  artifact_id: artifactRow.id,
                  task_id: artifactRow.task_id,
                  name: artifactRow.name,
                  artifact_type: artifactRow.artifact_type,
                  simulated: false,
                },
              }),
            );
          }

          const versionNumber = artifactRow.current_version_number + 1;

          // The draft content is stored through the same labelled storage seam the
          // document pipeline uses; the JSON provenance block inside it (provider usage,
          // served model, cost_usd) is therefore persisted verbatim — migration 001 has
          // no executions cost column by design (docs/implementation/17 §4).
          const storage = resolveDocumentStorage();
          if (!storage) {
            throw new StoreError(
              "BACKEND_NOT_CONFIGURED",
              "Artifact version content storage is not configured. Set the Supabase storage env vars or SPACECOORD_DOCUMENT_DIR, matching the document pipeline requirements.",
              503,
              { backend: "none" },
            );
          }
          const objectPath = `goals/${executionRow.goal_id}/artifacts/${artifactRow.id}/v${versionNumber}.json`;
          const storageKey =
            storage.backend === "supabase"
              ? `supabase:${getConfig().supabaseStorageBucket ?? "documents"}/${objectPath}`
              : storage.backend === "local_disk"
                ? `local-disk:${objectPath}`
                : `mock-memory:${objectPath}`;
          const contentBytes = new TextEncoder().encode(JSON.stringify(input.artifact.content));
          try {
            await storage.put(storageKey, contentBytes, input.artifact.content_type);
          } catch {
            throw new StoreError(
              "BACKEND_UNAVAILABLE",
              "Persisting the draft artifact version content failed.",
              503,
              { backend: storage.backend },
            );
          }

          const insertedVersion = await tx.query<ArtifactVersionRow>(
            `insert into artifact_versions (
               artifact_id, version_number, content_type, storage_key, content_sha256,
               created_by_principal_id, execution_id, status, source_refs
             ) values ($1, $2, $3, $4, $5, $6, $7, 'draft', $8::jsonb)
             returning *`,
            [
              artifactRow.id,
              versionNumber,
              input.artifact.content_type,
              storageKey,
              input.artifact.content_sha256,
              ctx.principalId,
              executionId,
              JSON.stringify(input.artifact.source_refs ?? []),
            ],
          );
          const versionRow = insertedVersion.rows[0];
          if (!versionRow) throw new Error("artifact_versions insert returned no row");
          const version = mapArtifactVersion(versionRow);
          await tx.query(
            `update artifacts
                set current_version_number = $2, updated_at = now()
              where id = $1`,
            [artifactRow.id, versionNumber],
          );
          events.push(
            await insertEvent(tx, {
              organizationId: artifactRow.organization_id,
              goalId: artifactRow.goal_id,
              sourceSpaceId: artifactRow.source_space_id,
              actorPrincipalId: ctx.principalId,
              actorType: "human",
              eventType: "artifact_version.created",
              aggregateType: "artifact_version",
              aggregateId: version.id,
              traceId: ctx.traceId,
              idempotencyKey: ctx.idempotencyKey,
              data: {
                artifact_version_id: version.id,
                artifact_id: artifactRow.id,
                version_number: version.version_number,
                status: version.status,
                execution_id: executionId,
                content_sha256: version.content_sha256,
                source_ref_count: version.source_refs.length,
                simulated: false,
              },
            }),
          );

          // Candidate evidence rows are stored UNVALIDATED — migration 002 deliberately
          // allows out-of-range pages so the verification run records them as FAILING
          // (e.g. PAGE_OUT_OF_RANGE) instead of the write being lost (doc 17 §9).
          const evidence: EvidenceRecord[] = [];
          const evidenceIds: string[] = [];
          for (const row of input.evidence) {
            const insertedEvidence = await tx.query<EvidenceRow>(
              `insert into evidence (
                 artifact_version_id, criterion_id, evidence_type, document_id, page_number,
                 quote_text, locator, created_by_principal_id
               ) values ($1, $2, $3, $4, $5, $6, $7, $8)
               returning *`,
              [
                version.id,
                row.criterion_id,
                row.evidence_type,
                row.document_id,
                row.page_number,
                row.quote_text,
                row.locator ?? null,
                ctx.principalId,
              ],
            );
            const evidenceRow = insertedEvidence.rows[0];
            if (!evidenceRow) throw new Error("evidence insert returned no row");
            evidence.push(mapEvidence(evidenceRow));
            evidenceIds.push(evidenceRow.id);
          }
          events.push(
            await insertEvent(tx, {
              organizationId: artifactRow.organization_id,
              goalId: artifactRow.goal_id,
              sourceSpaceId: artifactRow.source_space_id,
              actorPrincipalId: ctx.principalId,
              actorType: "human",
              eventType: "evidence.recorded",
              aggregateType: "artifact_version",
              aggregateId: version.id,
              traceId: ctx.traceId,
              idempotencyKey: ctx.idempotencyKey,
              data: {
                artifact_version_id: version.id,
                evidence_ids: evidenceIds,
                evidence_count: evidence.length,
                evidence_status: "unvalidated",
                simulated: false,
              },
            }),
          );

          const completedResult = await tx.query<ExecutionRow>(
            `update executions
                set status = 'completed', model = coalesce($2, model),
                    provider_request_id = $3, input_tokens = $4, output_tokens = $5,
                    duration_ms = $6, error_code = null, error_message_safe = null,
                    finished_at = now()
              where id = $1
              returning *`,
            [
              executionId,
              input.served_model ?? null,
              input.provider_request_id,
              input.input_tokens,
              input.output_tokens,
              input.duration_ms,
            ],
          );
          const completedRow = completedResult.rows[0];
          if (!completedRow) throw new Error("executions update returned no row");
          const execution = mapExecution(completedRow, input.cost_usd);
          events.push(
            await insertEvent(tx, {
              organizationId: execution.organization_id,
              goalId: execution.goal_id,
              sourceSpaceId: execution.source_space_id,
              actorPrincipalId: ctx.principalId,
              actorType: "human",
              eventType: "execution.completed",
              aggregateType: "execution",
              aggregateId: execution.id,
              traceId: ctx.traceId,
              idempotencyKey: ctx.idempotencyKey,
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
                simulated: false,
              },
            }),
          );

          const result: CompletionResult = {
            data: { execution, artifact_version: version, evidence },
            events,
          };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async failExecution(
      executionId: string,
      input: ExecutionFailureInput,
      ctx: CommandContext,
    ): Promise<ExecutionCommandResult<ExecutionRecord>> {
      return withDb("failExecution", (db) =>
        db.transaction(async (tx) => {
          const operation = "execution.fail";
          // Same-key retry of a FAILED execution replays the recorded failure; identity is
          // (execution, error class). The message/duration are provider/runtime output and
          // must not break the replay promise.
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { executionId, error_code: input.error_code }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as ExecutionCommandResult<ExecutionRecord>;
          }

          const currentResult = await tx.query<ExecutionRow>(
            "select * from executions where id = $1 for update",
            [executionId],
          );
          const current = currentResult.rows[0];
          if (!current) {
            throw new StoreError("EXECUTION_NOT_FOUND", "Execution not found or not visible.", 404, {
              execution_id: executionId,
            });
          }
          assertTenant(current.organization_id, ctx, "EXECUTION_NOT_FOUND", "Execution not found or not visible.", { execution_id: executionId });
          await assertScope(tx, ctx, "task.execute", current.goal_id, current.source_space_id);
          if (current.status !== "running") {
            throw new StoreError(
              "EXECUTION_STATE_INVALID",
              `Execution status is "${current.status}"; only a running execution can fail.`,
              409,
              { execution_id: executionId, status: current.status },
            );
          }
          const updatedResult = await tx.query<ExecutionRow>(
            `update executions
                set status = 'failed', error_code = $2, error_message_safe = $3,
                    duration_ms = $4, finished_at = now()
              where id = $1 and status = 'running'
              returning *`,
            [executionId, input.error_code, input.error_message_safe, input.duration_ms],
          );
          const row = updatedResult.rows[0];
          if (!row) throw new Error("executions update returned no row");
          const execution = mapExecution(row, null);
          const event = await insertEvent(tx, {
            organizationId: execution.organization_id,
            goalId: execution.goal_id,
            sourceSpaceId: execution.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "execution.failed",
            aggregateType: "execution",
            aggregateId: execution.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              execution_id: execution.id,
              error_code: execution.error_code,
              error_message_safe: execution.error_message_safe,
              duration_ms: execution.duration_ms,
              status: execution.status,
              simulated: false,
            },
          });
          const result: ExecutionCommandResult<ExecutionRecord> = {
            data: execution,
            events: [event],
          };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async getArtifactVersionContext(versionId: string): Promise<ArtifactVersionContext | null> {
      return withDb("getArtifactVersionContext", (db) =>
        db.transaction(async (tx) => {
          const versionResult = await tx.query<ArtifactVersionRow>(
            "select * from artifact_versions where id = $1",
            [versionId],
          );
          const versionRow = versionResult.rows[0];
          if (!versionRow) return null;
          const artifactResult = await tx.query<ArtifactRow>(
            "select * from artifacts where id = $1",
            [versionRow.artifact_id],
          );
          const artifactRow = artifactResult.rows[0];
          if (!artifactRow) return null;
          const goalResult = await tx.query<GoalRow>(
            "select * from goal_spaces where id = $1",
            [artifactRow.goal_id],
          );
          const goalRow = goalResult.rows[0];
          if (!goalRow) return null;
          const evidenceResult = await tx.query<EvidenceRow>(
            `select * from evidence
              where artifact_version_id = $1
              order by created_at asc, id asc`,
            [versionId],
          );
          const documentsResult = await tx.query<DocumentRow>(
            `select d.*,
                    (select count(*)::int from document_pages p where p.document_id = d.id) as page_count
               from documents d
              where d.goal_id = $1
              order by d.created_at desc, d.id asc`,
            [artifactRow.goal_id],
          );
          return {
            version: mapArtifactVersion(versionRow),
            artifact: mapArtifact(artifactRow),
            goal: mapGoal(goalRow),
            evidence: evidenceResult.rows.map(mapEvidence),
            goal_documents: documentsResult.rows.map(mapDocument),
          };
        }),
      );
    },

    async recordAdvisoryAssessment(
      artifactVersionId: string,
      input: AdvisoryAssessmentInput,
      ctx: CommandContext,
    ): Promise<CommandResult<AdvisoryAssessmentRecord>> {
      return withDb("recordAdvisoryAssessment", (db) =>
        db.transaction(async (tx) => {
          const operation = "support_assessment.record";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { artifactVersionId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as CommandResult<AdvisoryAssessmentRecord>;
          }

          const ownerResult = await tx.query<{
            organization_id: string;
            goal_id: string;
            source_space_id: string | null;
          }>(
            `select a.organization_id, a.goal_id, a.source_space_id
               from artifact_versions av
               join artifacts a on a.id = av.artifact_id
              where av.id = $1`,
            [artifactVersionId],
          );
          const owner = ownerResult.rows[0];
          if (!owner) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_FOUND",
              "Artifact version not found or not visible.",
              404,
              { artifact_version_id: artifactVersionId },
            );
          }
          assertTenant(
            owner.organization_id,
            ctx,
            "ARTIFACT_VERSION_NOT_FOUND",
            "Artifact version not found or not visible.",
            { artifact_version_id: artifactVersionId },
          );
          // Same capability as verification: an advisory assessment is a review-side read of the
          // evidence, not an acceptance decision.
          await assertScope(tx, ctx, "verification.run", owner.goal_id, owner.source_space_id);

          const inserted = await tx.query<AdvisoryAssessmentRow>(
            `insert into advisory_assessments (
               organization_id, artifact_version_id, runtime_id, model, summary, findings,
               created_by_principal_id
             ) values ($1, $2, $3, $4, $5, $6::jsonb, $7)
             returning *`,
            [
              owner.organization_id,
              artifactVersionId,
              input.runtime_id,
              input.model,
              input.summary,
              JSON.stringify(input.findings),
              ctx.principalId,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("advisory_assessments insert returned no row");
          const assessment = mapAdvisoryAssessment(row);
          const event = await insertEvent(tx, {
            organizationId: owner.organization_id,
            goalId: owner.goal_id,
            sourceSpaceId: owner.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "support_assessment.recorded",
            aggregateType: "advisory_assessment",
            aggregateId: assessment.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              advisory_assessment_id: assessment.id,
              artifact_version_id: assessment.artifact_version_id,
              runtime_id: assessment.runtime_id,
              model: assessment.model,
              summary: assessment.summary,
              findings_count: assessment.findings.length,
              advisory: true,
              simulated: false,
            },
          });
          const result: CommandResult<AdvisoryAssessmentRecord> = {
            data: assessment,
            event,
          };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async listAdvisoryAssessments(
      artifactVersionId: string,
    ): Promise<AdvisoryAssessmentRecord[] | null> {
      return withDb("listAdvisoryAssessments", (db) =>
        db.transaction(async (tx) => {
          const exists = await tx.query<{ id: string }>(
            "select id from artifact_versions where id = $1",
            [artifactVersionId],
          );
          if (!exists.rows[0]) return null;
          const rows = await tx.query<AdvisoryAssessmentRow>(
            `select * from advisory_assessments
              where artifact_version_id = $1
              order by created_at desc, id desc`,
            [artifactVersionId],
          );
          return rows.rows.map(mapAdvisoryAssessment);
        }),
      );
    },

    async recordVerificationRun(
      artifactVersionId: string,
      input: VerificationRunInput,
      ctx: CommandContext,
    ): Promise<ExecutionCommandResult<VerificationRunRecord>> {
      return withDb("recordVerificationRun", (db) =>
        db.transaction(async (tx) => {
          const operation = "verification.run";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { artifactVersionId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") {
            return idem.response as ExecutionCommandResult<VerificationRunRecord>;
          }

          const versionResult = await tx.query<ArtifactVersionRow>(
            "select * from artifact_versions where id = $1",
            [artifactVersionId],
          );
          const versionRow = versionResult.rows[0];
          if (!versionRow) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_FOUND",
              "Artifact version not found or not visible.",
              404,
              { artifact_version_id: artifactVersionId },
            );
          }
          const ownerResult = await tx.query<{
            organization_id: string;
            goal_id: string;
            source_space_id: string | null;
          }>(
            "select organization_id, goal_id, source_space_id from artifacts where id = $1",
            [versionRow.artifact_id],
          );
          const owner = ownerResult.rows[0];
          if (!owner) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_FOUND",
              "Artifact version not found or not visible.",
              404,
              { artifact_version_id: artifactVersionId },
            );
          }
          assertTenant(owner.organization_id, ctx, "ARTIFACT_VERSION_NOT_FOUND", "Artifact version not found or not visible.", { artifact_version_id: artifactVersionId });
          await assertScope(tx, ctx, "verification.run", owner.goal_id, owner.source_space_id);
          if (Date.parse(input.completed_at) < Date.parse(input.started_at)) {
            throw new StoreError(
              "VALIDATION_FAILED",
              "verification_runs requires completed_at >= started_at (migration 001).",
              422,
              { started_at: input.started_at, completed_at: input.completed_at },
            );
          }
          const inserted = await tx.query<VerificationRunRow>(
            `insert into verification_runs (
               artifact_version_id, check_set_id, check_set_revision, result, findings,
               started_at, completed_at, created_by_principal_id
             ) values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
             returning *`,
            [
              artifactVersionId,
              input.check_set_id,
              input.check_set_revision,
              input.result,
              JSON.stringify(Array.isArray(input.findings) ? input.findings : []),
              input.started_at,
              input.completed_at,
              ctx.principalId,
            ],
          );
          const row = inserted.rows[0];
          if (!row) throw new Error("verification_runs insert returned no row");
          const run = mapVerificationRun(row);
          const artifactResult = await tx.query<ArtifactRow>(
            "select * from artifacts where id = $1",
            [versionRow.artifact_id],
          );
          const artifactRow = artifactResult.rows[0];
          if (!artifactRow) throw new Error("artifact row missing for artifact version");
          const event = await insertEvent(tx, {
            organizationId: artifactRow.organization_id,
            goalId: artifactRow.goal_id,
            sourceSpaceId: artifactRow.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "verification_run.recorded",
            aggregateType: "verification_run",
            aggregateId: run.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              verification_run_id: run.id,
              artifact_version_id: run.artifact_version_id,
              check_set_id: run.check_set_id,
              check_set_revision: run.check_set_revision,
              result: run.result,
              findings_count: run.findings.length,
              simulated: false,
            },
          });
          const result: ExecutionCommandResult<VerificationRunRecord> = {
            data: run,
            events: [event],
          };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },

    async recordAcceptance(
      artifactVersionId: string,
      input: AcceptanceDecisionInput,
      ctx: CommandContext,
    ): Promise<
      ExecutionCommandResult<{
        acceptance: AcceptanceDecisionRecord;
        artifact_version: ArtifactVersionRecord;
      }>
    > {
      type AcceptanceResult = ExecutionCommandResult<{
        acceptance: AcceptanceDecisionRecord;
        artifact_version: ArtifactVersionRecord;
      }>;
      return withDb("recordAcceptance", (db) =>
        db.transaction(async (tx) => {
          const operation = "acceptance.decide";
          const idem = await beginIdempotent(tx, {
            principalId: ctx.principalId,
            operation,
            key: ctx.idempotencyKey,
            requestHash: hashOperationInput(operation, { artifactVersionId, input }),
          });
          if (idem.kind === "conflict") throw idempotencyConflict(operation);
          if (idem.kind === "replay") return idem.response as AcceptanceResult;

          const versionResult = await tx.query<ArtifactVersionRow>(
            "select * from artifact_versions where id = $1",
            [artifactVersionId],
          );
          const versionRow = versionResult.rows[0];
          if (!versionRow) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_FOUND",
              "Artifact version not found or not visible.",
              404,
              { artifact_version_id: artifactVersionId },
            );
          }
          const ownerResult = await tx.query<{
            organization_id: string;
            goal_id: string;
            source_space_id: string | null;
          }>(
            "select organization_id, goal_id, source_space_id from artifacts where id = $1",
            [versionRow.artifact_id],
          );
          const owner = ownerResult.rows[0];
          if (!owner) {
            throw new StoreError(
              "ARTIFACT_VERSION_NOT_FOUND",
              "Artifact version not found or not visible.",
              404,
              { artifact_version_id: artifactVersionId },
            );
          }
          assertTenant(owner.organization_id, ctx, "ARTIFACT_VERSION_NOT_FOUND", "Artifact version not found or not visible.", { artifact_version_id: artifactVersionId });
          await assertScope(tx, ctx, "acceptance.decide", owner.goal_id, owner.source_space_id);
          // Mirror of acceptance_decision_guard (migration 001): version state, run
          // ownership, reviewer type. The route enforces these first; this store check is
          // the second line, the trigger the third.
          if (versionRow.status !== "submitted" && versionRow.status !== "under_review") {
            throw new StoreError(
              "ARTIFACT_VERSION_STATE_INVALID",
              `Acceptance requires a submitted or under_review artifact version (current: ${versionRow.status}).`,
              409,
              { artifact_version_id: versionRow.id, current_status: versionRow.status },
            );
          }
          if (input.verification_run_id !== undefined) {
            const runResult = await tx.query<VerificationRunRow>(
              "select * from verification_runs where id = $1",
              [input.verification_run_id],
            );
            const run = runResult.rows[0];
            if (!run || run.artifact_version_id !== versionRow.id) {
              throw new StoreError(
                "ACCEPTANCE_VERIFICATION_MISMATCH",
                "Referenced verification run does not exist or belongs to a different artifact version.",
                422,
                {
                  verification_run_id: input.verification_run_id,
                  artifact_version_id: versionRow.id,
                },
              );
            }
          }
          const reviewerResult = await tx.query<{ principal_type: string }>(
            "select principal_type from principals where id = $1",
            [ctx.principalId],
          );
          const reviewer = reviewerResult.rows[0];
          if (!reviewer || reviewer.principal_type === "agent") {
            throw new StoreError(
              "ACCEPTANCE_REVIEWER_NOT_HUMAN",
              "Acceptance must be recorded by a human or system policy principal, not an agent.",
              403,
              { reviewer_principal_id: ctx.principalId },
            );
          }
          const artifactResult = await tx.query<ArtifactRow>(
            "select * from artifacts where id = $1",
            [versionRow.artifact_id],
          );
          const artifactRow = artifactResult.rows[0];
          if (!artifactRow) throw new Error("artifact row missing for artifact version");
          const goalResult = await tx.query<{ criteria_revision: string }>(
            "select criteria_revision from goal_spaces where id = $1",
            [artifactRow.goal_id],
          );
          const goalRow = goalResult.rows[0];
          if (!goalRow) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: artifactRow.goal_id,
            });
          }

          const inserted = await tx.query<AcceptanceDecisionRow>(
            `insert into acceptance_decisions (
               artifact_version_id, decision, reviewer_principal_id, criteria_revision,
               reason, verification_run_id
             ) values ($1, $2, $3, $4, $5, $6)
             returning *`,
            [
              versionRow.id,
              input.decision,
              ctx.principalId,
              goalRow.criteria_revision,
              input.reason,
              input.verification_run_id ?? null,
            ],
          );
          const decisionRow = inserted.rows[0];
          if (!decisionRow) throw new Error("acceptance_decisions insert returned no row");
          const acceptance = mapAcceptanceDecision(decisionRow);

          // The decision advances the version status; only the status column changes,
          // which protect_submitted_artifact_version allows.
          const resultingStatus =
            input.decision === "accepted"
              ? "accepted"
              : input.decision === "rejected"
                ? "rejected"
                : "revision_requested";
          const updatedVersionResult = await tx.query<ArtifactVersionRow>(
            `update artifact_versions
                set status = $2
              where id = $1
              returning *`,
            [versionRow.id, resultingStatus],
          );
          const updatedVersionRow = updatedVersionResult.rows[0];
          if (!updatedVersionRow) throw new Error("artifact_versions update returned no row");
          const version = mapArtifactVersion(updatedVersionRow);

          const event = await insertEvent(tx, {
            organizationId: artifactRow.organization_id,
            goalId: artifactRow.goal_id,
            sourceSpaceId: artifactRow.source_space_id,
            actorPrincipalId: ctx.principalId,
            actorType: "human",
            eventType: "acceptance.decision.recorded",
            aggregateType: "acceptance_decision",
            aggregateId: acceptance.id,
            traceId: ctx.traceId,
            idempotencyKey: ctx.idempotencyKey,
            data: {
              acceptance_decision_id: acceptance.id,
              artifact_version_id: version.id,
              decision: acceptance.decision,
              reviewer_principal_id: acceptance.reviewer_principal_id,
              criteria_revision: acceptance.criteria_revision,
              verification_run_id: acceptance.verification_run_id,
              resulting_version_status: version.status,
              simulated: false,
            },
          });
          const result: AcceptanceResult = {
            data: { acceptance, artifact_version: version },
            events: [event],
          };
          await completeIdempotent(tx, idem.id, 201, result);
          return result;
        }),
      );
    },
  };
}

/** Postgres-backed store reading DATABASE_URL from the environment on each call. */
function getEnvDbClient(): DbClient {
  const { client, configured } = getPgDbClientFromEnv();
  if (!configured || !client) {
    throw new StoreError(
      "BACKEND_NOT_CONFIGURED",
      "Live mode is enabled but DATABASE_URL is not configured. Set DATABASE_URL, or run in MOCK MODE without live env vars.",
      503,
      {},
    );
  }
  return client;
}

/** Default exported live store: fails closed with 503 when DATABASE_URL is missing/unreachable. */
export const liveStore: SpaceCoordStore = buildLiveStore(getEnvDbClient);

/** Factory for tests and dependency injection (e.g. a PGlite-backed DbClient). */
export function createLiveStore(db: DbClient): SpaceCoordStore {
  return buildLiveStore(() => db);
}
