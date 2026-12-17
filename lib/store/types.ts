/**
 * Storage seam for SpaceCoord.
 *
 * The route handlers in app/api/v1/** only talk to this interface. Two implementations exist:
 *   - lib/store/mock-store.ts: in-memory, clearly labelled (`simulated: true`), used whenever
 *     required live env vars are absent.
 *   - lib/store/live-store.ts: placeholder that answers 503 BACKEND_NOT_CONFIGURED until the
 *     Supabase-backed store is implemented by the vertical-slice work.
 *
 * Field names follow docs/implementation/02-domain-model-and-database.md and
 * supabase/migrations/001_initial_schema.sql so the live implementation is a drop-in.
 */

import type {
  CoordinationRequestCreateInput,
  CoordinationRequestType,
  GoalCreateInput,
  GoalStatus,
  SourceSpaceCreateInput,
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
}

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

export type StoreErrorCode =
  | "GOAL_NOT_FOUND"
  | "SOURCE_SPACE_NOT_FOUND"
  | "SOURCE_SPACE_GOAL_MISMATCH"
  | "PARENT_SPACE_INVALID"
  | "PARENT_SPACE_DEPTH_EXCEEDED"
  | "SPACE_NOT_IN_GOAL"
  | "BACKEND_NOT_CONFIGURED";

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

export interface SpaceCoordStore {
  readonly kind: "mock" | "live";
  createGoal(input: GoalCreateInput, ctx: CommandContext): Promise<CommandResult<GoalRecord>>;
  getGoal(goalId: string): Promise<GoalRecord | null>;
  createSourceSpace(
    goalId: string,
    input: SourceSpaceCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<SourceSpaceRecord>>;
  createCoordinationRequest(
    input: CoordinationRequestCreateInput,
    ctx: CommandContext,
  ): Promise<CommandResult<CoordinationRequestRecord>>;
  listEvents(goalId: string, after: number, limit: number): Promise<EventPage>;
  getSpaceView(goalId: string): Promise<SpaceViewProjection | null>;
}
