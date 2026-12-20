/**
 * In-memory mock store. Used ONLY when required live env vars are absent
 * (see lib/config.ts). Every record carries `simulated: true` so a mock response can never be
 * mistaken for live data, and no metric value is invented: metrics report `state: "no_data"`
 * until real records exist.
 *
 * State lives on globalThis so the App Router route handlers and server components in the same
 * process see one store (dev HMR would otherwise reset module state).
 */

import type {
  AgentPrincipalRecord,
  ArtifactVersionRecord,
  CommandContext,
  CommandResult,
  CoordinationRequestRecord,
  CoordinationResponseRecord,
  DecisionDossierRecord,
  DependencyRecord,
  DocumentCreateInput,
  DocumentExtractionStatus,
  DocumentExtractionUpdate,
  DocumentPageRecord,
  DocumentRecord,
  DomainEventRecord,
  EventPage,
  GoalPerformance,
  GoalRecord,
  AdvisoryAssessmentInput,
  AdvisoryAssessmentRecord,
  MandateRecord,
  MetricView,
  SourceSpaceRecord,
  SpaceCoordStore,
  SpaceViewExecutionSummary,
  SpaceViewProjection,
  TaskRecord,
} from "./types";
import { StoreError } from "./types";
import type {
  AgentCreateInput,
  CoordinationDeclineInput,
  CoordinationRequestCreateInput,
  CoordinationRespondInput,
  DependencyCreateInput,
  DossierAssembleInput,
  GoalCreateInput,
  MandateCreateInput,
  SourceSpaceCreateInput,
  TaskCreateInput,
  TaskTransitionInput,
} from "../validation/schemas";
import { MOCK_OWNER_PRINCIPAL_ID } from "../auth";
import { hashOperationInput } from "../db/request-hash";
import { aggregatePerformance } from "../performance/aggregate";
import { storageBackendFromKey } from "../storage/keys";
import { createHash } from "node:crypto";

/**
 * Fictional demo agent principal for mock mode (all demo data is labelled and simulated).
 * There is no live counterpart constant yet: the live demo seed (scripts/) owns its own ids.
 */
const MOCK_AGENT_PRINCIPAL_ID = "00000000-0000-4000-8000-000000000003";

/**
 * Labelled simulated agent activity for the public Space View feed. Mock mode never calls
 * Fireworks: every row carries simulated: true and the fixed ids/timestamps below, so the
 * UI can show the shape of the feed without ever implying a real execution happened.
 * Ordered most recent first (same ordering rule as the live store).
 */
const MOCK_EXECUTION_SUMMARIES: readonly SpaceViewExecutionSummary[] = [
  {
    id: "sim-exec-2",
    task_id: "sim-task-1",
    task_title: "Simulated due diligence (mock)",
    provider: "fireworks",
    runtime_id: "fireworks-nexus",
    requested_model: "auto",
    model: "deepseek-v4p1-flash-1214-ultrafast",
    status: "completed",
    execution_mode: "inline",
    cost_usd: 0.0039,
    duration_ms: 2200,
    artifact_version_id: null,
    evidence_count: 3,
    verification_result: "passed",
    simulated: true,
    created_at: "2026-12-18T00:56:00.000Z",
  },
  {
    id: "sim-exec-1",
    task_id: "sim-task-1",
    task_title: "Simulated due diligence (mock)",
    provider: "fireworks",
    runtime_id: "fireworks-nexus",
    requested_model: "auto",
    model: "glm-5p3",
    status: "completed",
    execution_mode: "inline",
    cost_usd: 0.0065,
    duration_ms: 6369,
    artifact_version_id: null,
    evidence_count: 4,
    verification_result: "failed",
    simulated: true,
    created_at: "2026-12-18T00:54:00.000Z",
  },
];

/** Mock-mode reason shown by the UI: the public demo action needs live Fireworks. */
const MOCK_DEMO_RUN_NOTE =
  "Mock mode: no live Fireworks calls; run the live deployment for the real thing.";

interface MockPrincipal {
  id: string;
  principal_type: "human" | "agent" | "system";
  display_name: string;
}

interface MockIdempotencyEntry {
  operation: string;
  requestHash: string;
  response: unknown;
}

/**
 * Task lifecycle timestamps (started_at / completed_at). The mock TaskRecord shape has no
 * such fields, so the mock keeps them beside the task row to mirror the live `tasks` columns
 * (started_at on first in_progress, completed_at on completed).
 */
interface MockTaskLifecycle {
  started_at: string | null;
  completed_at: string | null;
}

interface MockState {
  goals: Map<string, GoalRecord>;
  sourceSpaces: Map<string, SourceSpaceRecord>;
  coordinationRequests: Map<string, CoordinationRequestRecord>;
  coordinationResponses: Map<string, CoordinationResponseRecord>;
  tasks: Map<string, TaskRecord>;
  taskLifecycle: Map<string, MockTaskLifecycle>;
  dependencies: Map<string, DependencyRecord>;
  mandates: Map<string, MandateRecord>;
  /** Minimal fictional demo registry: enough for mandate subject checks, never memberships. */
  principals: Map<string, MockPrincipal>;
  idempotency: Map<string, MockIdempotencyEntry>;
  documents: Map<string, DocumentRecord>;
  documentPages: Map<string, DocumentPageRecord[]>;
  advisoryAssessments: Map<string, AdvisoryAssessmentRecord>;
  events: DomainEventRecord[];
  eventSeq: number;
}

const STATE_KEY = Symbol.for("spacecoord.mockStore.v1");

function getState(): MockState {
  const holder = globalThis as unknown as Record<symbol, MockState | undefined>;
  let state = holder[STATE_KEY];
  if (!state) {
    state = {
      goals: new Map(),
      sourceSpaces: new Map(),
      coordinationRequests: new Map(),
      coordinationResponses: new Map(),
      tasks: new Map(),
      taskLifecycle: new Map(),
      dependencies: new Map(),
      mandates: new Map(),
      principals: new Map(),
      idempotency: new Map(),
      documents: new Map(),
      documentPages: new Map(),
      advisoryAssessments: new Map(),
      events: [],
      eventSeq: 0,
    };
    seedDemoPrincipals(state);
    holder[STATE_KEY] = state;
  }
  return state;
}

function seedDemoPrincipals(state: MockState): void {
  // Two fictional, clearly-labelled demo principals: the mock-mode owner (lib/auth.ts)
  // and one demo agent, so mandate subject existence/type checks behave like the live
  // store. Memberships are deliberately NOT modelled — assignee membership
  // (ASSIGNEE_NOT_MEMBER) cannot be simulated honestly in mock mode.
  state.principals.set(MOCK_OWNER_PRINCIPAL_ID, {
    id: MOCK_OWNER_PRINCIPAL_ID,
    principal_type: "human",
    display_name: "Simulated demo owner (mock mode)",
  });
  state.principals.set(MOCK_AGENT_PRINCIPAL_ID, {
    id: MOCK_AGENT_PRINCIPAL_ID,
    principal_type: "agent",
    display_name: "Due Diligence Agent (fictional demo agent, mock mode)",
  });
}

/** Clears the mock store. Exported for tests and for a local `Reset demo` in mock mode only. */
export function resetMockStore(): void {
  const state = getState();
  state.goals.clear();
  state.sourceSpaces.clear();
  state.coordinationRequests.clear();
  state.coordinationResponses.clear();
  state.tasks.clear();
  state.taskLifecycle.clear();
  state.dependencies.clear();
  state.mandates.clear();
  state.principals.clear();
  state.idempotency.clear();
  state.documents.clear();
  state.documentPages.clear();
  state.events.length = 0;
  state.eventSeq = 0;
  seedDemoPrincipals(state);
}

function nowIso(): string {
  return new Date().toISOString();
}

interface NewEvent {
  ctx: CommandContext;
  goalId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  sourceSpaceId?: string | null;
  targetSpaceId?: string | null;
  data: Record<string, unknown>;
  actorType?: "human" | "agent" | "system";
  actorPrincipalId?: string | null;
  idempotencyKey?: string | null;
  traceId?: string;
}

function appendEvent(state: MockState, input: NewEvent): DomainEventRecord {
  const timestamp = nowIso();
  state.eventSeq += 1;
  const event: DomainEventRecord = {
    event_id: crypto.randomUUID(),
    event_seq: state.eventSeq,
    schema_version: "1.0",
    organization_id: input.ctx.organizationId,
    goal_id: input.goalId,
    source_space_id: input.sourceSpaceId ?? null,
    target_space_id: input.targetSpaceId ?? null,
    actor_principal_id:
      input.actorPrincipalId === undefined ? input.ctx.principalId : input.actorPrincipalId,
    actor_type: input.actorType ?? "human",
    event_type: input.eventType,
    aggregate_type: input.aggregateType,
    aggregate_id: input.aggregateId,
    trace_id: input.traceId ?? input.ctx.traceId,
    correlation_id: null,
    causation_id: null,
    idempotency_key:
      input.idempotencyKey === undefined ? input.ctx.idempotencyKey : input.idempotencyKey,
    visibility: "goal_participants",
    data: input.data,
    occurred_at: timestamp,
    recorded_at: timestamp,
    simulated: true,
  };
  state.events.push(event);
  return event;
}

function appendSystemEvent(
  state: MockState,
  input: {
    organizationId: string;
    goalId: string;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    data: Record<string, unknown>;
  },
): DomainEventRecord {
  const timestamp = nowIso();
  state.eventSeq += 1;
  const event: DomainEventRecord = {
    event_id: crypto.randomUUID(),
    event_seq: state.eventSeq,
    schema_version: "1.0",
    organization_id: input.organizationId,
    goal_id: input.goalId,
    source_space_id: null,
    target_space_id: null,
    actor_principal_id: null,
    actor_type: "system",
    event_type: input.eventType,
    aggregate_type: input.aggregateType,
    aggregate_id: input.aggregateId,
    trace_id: crypto.randomUUID(),
    correlation_id: null,
    causation_id: null,
    idempotency_key: null,
    visibility: "goal_participants",
    data: input.data,
    occurred_at: timestamp,
    recorded_at: timestamp,
    simulated: true,
  };
  state.events.push(event);
  return event;
}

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

function clone<T>(value: T): T {
  return structuredClone(value);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  const lower = sorted[middle - 1];
  if (sorted.length % 2 === 1) return upper ?? null;
  if (upper === undefined || lower === undefined) return null;
  return (lower + upper) / 2;
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function idempotencyKeyFor(ctx: CommandContext, operation: string): string | null {
  if (!ctx.idempotencyKey) return null;
  return `${ctx.principalId}|${operation}|${ctx.idempotencyKey}`;
}

function beginMockIdempotent(
  state: MockState,
  key: string | null,
  operation: string,
  requestHash: string,
): { kind: "proceed" } | { kind: "replay"; response: unknown } {
  if (!key) return { kind: "proceed" };
  const existing = state.idempotency.get(key);
  if (!existing) return { kind: "proceed" };
  if (existing.operation !== operation || existing.requestHash !== requestHash) {
    throw new StoreError(
      "IDEMPOTENCY_KEY_REUSED",
      "Idempotency-Key was already used with a different request body for this operation.",
      409,
      { operation },
    );
  }
  return { kind: "replay", response: existing.response };
}

function completeMockIdempotent(
  state: MockState,
  key: string | null,
  operation: string,
  requestHash: string,
  response: unknown,
): void {
  if (!key) return;
  state.idempotency.set(key, { operation, requestHash, response: structuredClone(response) });
}

/**
 * Task state machine (docs/implementation/02-domain-model-and-database.md §6), mirrored from
 * the live store: these and only these edges are allowed. Same-state transitions and every
 * other pair are rejected with TASK_TRANSITION_INVALID.
 */
const MOCK_TASK_TRANSITION_EDGES: ReadonlySet<string> = new Set([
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
  return MOCK_TASK_TRANSITION_EDGES.has(`${fromStatus}->${toStatus}`);
}

/**
 * In-memory mirror of the dependency_integrity_guard cycle check (migration 001):
 * a new required-task edge dependent→prerequisite closes a cycle when the prerequisite
 * (transitively) already waits on the dependent.
 */
function wouldCreateTaskCycle(
  state: MockState,
  dependentTaskId: string,
  prerequisiteTaskId: string,
): boolean {
  if (dependentTaskId === prerequisiteTaskId) return true;
  const edges = new Map<string, string[]>();
  for (const dependency of state.dependencies.values()) {
    if (dependency.prerequisite_type !== "task") continue;
    const list = edges.get(dependency.dependent_task_id) ?? [];
    list.push(dependency.prerequisite_id);
    edges.set(dependency.dependent_task_id, list);
  }
  const existing = edges.get(dependentTaskId) ?? [];
  edges.set(dependentTaskId, [...existing, prerequisiteTaskId]);
  const seen = new Set<string>();
  const stack = [prerequisiteTaskId];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) return false;
    if (current === dependentTaskId) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of edges.get(current) ?? []) stack.push(next);
  }
  return false;
}

function createMockStore(): SpaceCoordStore {
  return {
    kind: "mock",

    async createGoal(
      input: GoalCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<GoalRecord>> {
      const state = getState();
      const timestamp = nowIso();
      const goal: GoalRecord = {
        id: crypto.randomUUID(),
        organization_id: ctx.organizationId,
        owner_principal_id: ctx.principalId,
        title: input.title,
        objective: input.objective,
        constraints: input.constraints ?? [],
        definition_of_done: input.definition_of_done.map((criterion) => ({
          id: criterion.id,
          title: criterion.title,
          mandatory: criterion.mandatory,
        })),
        criteria_revision: "v1",
        status: "draft",
        created_at: timestamp,
        updated_at: timestamp,
        simulated: true,
      };
      state.goals.set(goal.id, goal);
      const event = appendEvent(state, {
        ctx,
        goalId: goal.id,
        eventType: "goal.created",
        aggregateType: "goal_space",
        aggregateId: goal.id,
        data: {
          goal_id: goal.id,
          title: goal.title,
          status: goal.status,
          criteria_revision: goal.criteria_revision,
          definition_of_done_count: goal.definition_of_done.length,
          mandatory_criteria_count: goal.definition_of_done.filter((c) => c.mandatory).length,
          simulated: true,
        },
      });
      return { data: clone(goal), event: clone(event) };
    },

    async getGoal(goalId: string, _organizationId?: string): Promise<GoalRecord | null> {
      const goal = getState().goals.get(goalId);
      return goal ? clone(goal) : null;
    },

    async createSourceSpace(
      goalId: string,
      input: SourceSpaceCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<SourceSpaceRecord>> {
      const state = getState();
      const goal = state.goals.get(goalId);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const parentSpaceId = input.parent_space_id ?? null;
      if (parentSpaceId !== null) {
        const parent = state.sourceSpaces.get(parentSpaceId);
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
      const timestamp = nowIso();
      const space: SourceSpaceRecord = {
        id: crypto.randomUUID(),
        organization_id: ctx.organizationId,
        goal_id: goalId,
        parent_space_id: parentSpaceId,
        name: input.name,
        purpose: input.purpose,
        responsibility_statement: input.responsibility_statement,
        context_policy: input.context_policy ?? {
          read_goal_context: true,
          read_other_drafts: false,
        },
        lifecycle_status: "draft",
        created_by_principal_id: ctx.principalId,
        created_at: timestamp,
        updated_at: timestamp,
        simulated: true,
      };
      state.sourceSpaces.set(space.id, space);
      const event = appendEvent(state, {
        ctx,
        goalId,
        eventType: "source_space.created",
        aggregateType: "source_space",
        aggregateId: space.id,
        sourceSpaceId: space.id,
        data: {
          goal_id: goalId,
          source_space_id: space.id,
          name: space.name,
          lifecycle_status: space.lifecycle_status,
          parent_space_id: space.parent_space_id,
          simulated: true,
        },
      });
      return { data: clone(space), event: clone(event) };
    },

    async createAgentPrincipal(
      goalId: string,
      input: AgentCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<AgentPrincipalRecord>> {
      const state = getState();
      const goal = state.goals.get(goalId);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const agent: AgentPrincipalRecord = {
        id: crypto.randomUUID(),
        organization_id: ctx.organizationId,
        principal_type: "agent",
        display_name: input.display_name,
        status: "active",
        created_at: nowIso(),
        simulated: true,
      };
      const event = appendEvent(state, {
        ctx,
        goalId,
        eventType: "agent_principal.created",
        aggregateType: "principal",
        aggregateId: agent.id,
        data: {
          goal_id: goalId,
          agent_principal_id: agent.id,
          display_name: agent.display_name,
          simulated: true,
        },
      });
      return { data: clone(agent), event: clone(event) };
    },

    async createCoordinationRequest(
      input: CoordinationRequestCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationRequestRecord>> {
      const state = getState();
      const goal = state.goals.get(input.goal_id);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: input.goal_id,
        });
      }
      const requester = state.sourceSpaces.get(input.requester_space_id);
      if (!requester) {
        throw new StoreError(
          "SOURCE_SPACE_NOT_FOUND",
          "Requester Source Space not found or not visible.",
          404,
          { requester_space_id: input.requester_space_id },
        );
      }
      const target = state.sourceSpaces.get(input.target_space_id);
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
      const timestamp = nowIso();
      const request: CoordinationRequestRecord = {
        id: crypto.randomUUID(),
        organization_id: ctx.organizationId,
        goal_id: input.goal_id,
        requester_space_id: input.requester_space_id,
        target_space_id: input.target_space_id,
        requester_principal_id: ctx.principalId,
        recipient_principal_id: null,
        request_type: input.type,
        title: input.title,
        description: input.description,
        required_output: input.required_output,
        linked_objects: input.linked_objects ?? {},
        state: "open",
        trace_id: ctx.traceId,
        created_at: timestamp,
        updated_at: timestamp,
        acknowledged_at: null,
        resolved_at: null,
        simulated: true,
      };
      state.coordinationRequests.set(request.id, request);
      const event = appendEvent(state, {
        ctx,
        goalId: request.goal_id,
        eventType: "coordination_request.created",
        aggregateType: "coordination_request",
        aggregateId: request.id,
        sourceSpaceId: request.requester_space_id,
        targetSpaceId: request.target_space_id,
        data: {
          goal_id: request.goal_id,
          coordination_request_id: request.id,
          requester_space_id: request.requester_space_id,
          target_space_id: request.target_space_id,
          request_type: request.request_type,
          state: request.state,
          simulated: true,
        },
      });
      return { data: clone(request), event: clone(event) };
    },

    async createTask(
      goalId: string,
      sourceSpaceId: string,
      input: TaskCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<TaskRecord>> {
      const state = getState();
      const operation = "task.create";
      const idemKey = idempotencyKeyFor(ctx, operation);
      const requestHash = hashOperationInput(operation, { goalId, sourceSpaceId, input });
      const idem = beginMockIdempotent(state, idemKey, operation, requestHash);
      if (idem.kind === "replay") {
        return structuredClone(idem.response) as CommandResult<TaskRecord>;
      }

      const goal = state.goals.get(goalId);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const space = state.sourceSpaces.get(sourceSpaceId);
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
        const mandate = state.mandates.get(input.mandate_id);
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

      const timestamp = nowIso();
      const task: TaskRecord = {
        id: crypto.randomUUID(),
        organization_id: goal.organization_id,
        goal_id: goalId,
        source_space_id: sourceSpaceId,
        title: input.title,
        description: input.description ?? "",
        assignee_principal_id: input.assignee_principal_id ?? null,
        mandate_id: input.mandate_id ?? null,
        acceptance_criteria: (input.acceptance_criteria ?? []).map((criterion) => ({
          id: criterion.id,
          title: criterion.title,
          ...(criterion.description === undefined ? {} : { description: criterion.description }),
          mandatory: criterion.mandatory,
        })),
        priority: input.priority ?? "normal",
        status: "draft",
        due_at: input.due_at ?? null,
        created_by_principal_id: ctx.principalId,
        created_at: timestamp,
        updated_at: timestamp,
        simulated: true,
      };
      state.tasks.set(task.id, task);
      const event = appendEvent(state, {
        ctx,
        goalId,
        eventType: "task.created",
        aggregateType: "task",
        aggregateId: task.id,
        sourceSpaceId,
        data: {
          goal_id: goalId,
          source_space_id: sourceSpaceId,
          task_id: task.id,
          title: task.title,
          status: task.status,
          simulated: true,
        },
      });
      const result: CommandResult<TaskRecord> = { data: clone(task), event: clone(event) };
      completeMockIdempotent(state, idemKey, operation, requestHash, result);
      return result;
    },

    async transitionTask(
      taskId: string,
      input: TaskTransitionInput,
      ctx: CommandContext,
    ): Promise<CommandResult<TaskRecord>> {
      const state = getState();
      const operation = "task.transition";
      const idemKey = idempotencyKeyFor(ctx, operation);
      const requestHash = hashOperationInput(operation, { task_id: taskId, ...input });
      const idem = beginMockIdempotent(state, idemKey, operation, requestHash);
      if (idem.kind === "replay") {
        return structuredClone(idem.response) as CommandResult<TaskRecord>;
      }

      const current = state.tasks.get(taskId);
      if (!current) {
        throw new StoreError("TASK_NOT_FOUND", "Task not found or not visible.", 404, {
          task_id: taskId,
        });
      }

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

      if (fromStatus === "blocked" && toStatus === "ready") {
        const pendingRequired = [...state.dependencies.values()].filter(
          (dependency) =>
            dependency.dependent_task_id === taskId &&
            dependency.dependency_kind === "required" &&
            dependency.state === "pending",
        ).length;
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

      if (fromStatus === "submitted" && toStatus === "completed") {
        // The mock models no artifact versions at all, so no task can ever hold an accepted
        // version here: submitted → completed always fails with TASK_NOT_COMPLETABLE.
        throw new StoreError(
          "TASK_NOT_COMPLETABLE",
          "A task can only be completed when it has at least one accepted artifact version (mock mode has no artifact versions).",
          409,
          { task_id: taskId },
        );
      }

      const timestamp = nowIso();
      const lifecycle = state.taskLifecycle.get(taskId) ?? {
        started_at: null,
        completed_at: null,
      };
      if (toStatus === "in_progress" && lifecycle.started_at === null) {
        lifecycle.started_at = timestamp;
      }
      // completed_at stays null: the only edge to completed (submitted → completed) is
      // always rejected in mock mode, mirroring the missing artifact versions.
      state.taskLifecycle.set(taskId, lifecycle);

      const updated: TaskRecord = {
        ...current,
        status: toStatus,
        updated_at: timestamp,
        simulated: true,
      };
      state.tasks.set(taskId, updated);

      const event = appendEvent(state, {
        ctx,
        goalId: updated.goal_id,
        eventType: "task.transitioned",
        aggregateType: "task",
        aggregateId: updated.id,
        sourceSpaceId: updated.source_space_id,
        data: {
          task_id: updated.id,
          goal_id: updated.goal_id,
          source_space_id: updated.source_space_id,
          from_status: fromStatus,
          to_status: toStatus,
          ...(input.note === undefined ? {} : { note: input.note }),
          simulated: true,
        },
      });

      const result: CommandResult<TaskRecord> = { data: clone(updated), event: clone(event) };
      completeMockIdempotent(state, idemKey, operation, requestHash, result);
      return result;
    },

    async createDependency(
      goalId: string,
      input: DependencyCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<DependencyRecord>> {
      const state = getState();
      const operation = "dependency.create";
      const idemKey = idempotencyKeyFor(ctx, operation);
      const requestHash = hashOperationInput(operation, { goalId, input });
      const idem = beginMockIdempotent(state, idemKey, operation, requestHash);
      if (idem.kind === "replay") {
        return structuredClone(idem.response) as CommandResult<DependencyRecord>;
      }

      const goal = state.goals.get(goalId);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const dependent = [...state.tasks.values()].find(
        (task) => task.id === input.dependent_task_id && task.goal_id === goalId,
      );
      if (!dependent) {
        throw new StoreError("TASK_NOT_FOUND", "Dependent task not found in this Goal Space.", 404, {
          dependent_task_id: input.dependent_task_id,
          goal_id: goalId,
        });
      }

      if (input.prerequisite_type === "task") {
        const prereq = state.tasks.get(input.prerequisite_id);
        if (!prereq) {
          throw new StoreError("PREREQUISITE_NOT_FOUND", "Prerequisite task not found.", 404, {
            prerequisite_id: input.prerequisite_id,
          });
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
        const prereq = state.coordinationRequests.get(input.prerequisite_id);
        if (!prereq || prereq.goal_id !== goalId) {
          throw new StoreError(
            "PREREQUISITE_NOT_FOUND",
            "Prerequisite coordination request not found in this Goal Space.",
            404,
            { prerequisite_id: input.prerequisite_id },
          );
        }
      } else if (input.prerequisite_type === "artifact_version") {
        // The mock models no artifact versions, so this prerequisite can never exist here.
        throw new StoreError("PREREQUISITE_NOT_FOUND", "Prerequisite artifact version not found.", 404, {
          prerequisite_id: input.prerequisite_id,
        });
      } else {
        // Ditto acceptance decisions.
        throw new StoreError(
          "PREREQUISITE_NOT_FOUND",
          "Prerequisite acceptance decision not found.",
          404,
          { prerequisite_id: input.prerequisite_id },
        );
      }

      if (
        input.prerequisite_type === "task" &&
        wouldCreateTaskCycle(state, input.dependent_task_id, input.prerequisite_id)
      ) {
        throw new StoreError(
          "DEPENDENCY_CYCLE",
          "The dependency would create a cycle in the required-dependency graph.",
          422,
          { dependent_task_id: input.dependent_task_id, prerequisite_id: input.prerequisite_id },
        );
      }

      const timestamp = nowIso();
      const dependency: DependencyRecord = {
        id: crypto.randomUUID(),
        organization_id: goal.organization_id,
        goal_id: goalId,
        dependent_task_id: input.dependent_task_id,
        prerequisite_type: input.prerequisite_type,
        prerequisite_id: input.prerequisite_id,
        dependency_kind: input.dependency_kind ?? "required",
        state: "pending",
        created_by_principal_id: ctx.principalId,
        resolution_reason: null,
        resolved_by_principal_id: null,
        created_at: timestamp,
        resolved_at: null,
        simulated: true,
      };
      state.dependencies.set(dependency.id, dependency);
      const event = appendEvent(state, {
        ctx,
        goalId,
        eventType: "dependency.created",
        aggregateType: "dependency",
        aggregateId: dependency.id,
        sourceSpaceId: dependent.source_space_id,
        data: {
          goal_id: goalId,
          dependency_id: dependency.id,
          dependent_task_id: dependency.dependent_task_id,
          prerequisite_type: dependency.prerequisite_type,
          prerequisite_id: dependency.prerequisite_id,
          dependency_kind: dependency.dependency_kind,
          state: dependency.state,
          simulated: true,
        },
      });

      // A required pending dependency blocks the dependent task (doc 05 §8).
      const blockableStatuses = ["draft", "ready", "in_progress"];
      if (dependency.dependency_kind === "required" && blockableStatuses.includes(dependent.status)) {
        const fromStatus = dependent.status;
        dependent.status = "blocked";
        dependent.updated_at = timestamp;
        appendEvent(state, {
          ctx,
          goalId,
          eventType: "task.blocked",
          aggregateType: "task",
          aggregateId: dependent.id,
          sourceSpaceId: dependent.source_space_id,
          data: {
            goal_id: goalId,
            source_space_id: dependent.source_space_id,
            task_id: dependent.id,
            dependency_id: dependency.id,
            from_status: fromStatus,
            to_status: "blocked",
            simulated: true,
          },
        });
      }

      const result: CommandResult<DependencyRecord> = { data: clone(dependency), event: clone(event) };
      completeMockIdempotent(state, idemKey, operation, requestHash, result);
      return result;
    },

    async createMandate(
      goalId: string,
      sourceSpaceId: string,
      input: MandateCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<MandateRecord>> {
      const state = getState();
      const operation = "mandate.issue";
      const idemKey = idempotencyKeyFor(ctx, operation);
      const requestHash = hashOperationInput(operation, { goalId, sourceSpaceId, input });
      const idem = beginMockIdempotent(state, idemKey, operation, requestHash);
      if (idem.kind === "replay") {
        return structuredClone(idem.response) as CommandResult<MandateRecord>;
      }

      const goal = state.goals.get(goalId);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const space = state.sourceSpaces.get(sourceSpaceId);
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

      // The buildathon demo issues agent mandates only (doc 03 §2); the mock checks the
      // seeded fictional registry exactly like the live store checks `principals`.
      const subject = state.principals.get(input.subject_principal_id);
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

      const timestamp = nowIso();
      const mandate: MandateRecord = {
        id: crypto.randomUUID(),
        organization_id: goal.organization_id,
        goal_id: goalId,
        source_space_id: sourceSpaceId,
        subject_principal_id: input.subject_principal_id,
        issued_by_principal_id: ctx.principalId,
        scope_json: input.scope_json ?? {},
        allowed_operations: input.allowed_operations ?? [],
        denied_operations: input.denied_operations ?? [],
        allowed_models: input.allowed_models ?? [],
        allowed_tools: [],
        resource_limits: {},
        approval_gates: [],
        status: "active",
        issued_at: timestamp,
        expires_at: input.expires_at ?? null,
        simulated: true,
      };
      state.mandates.set(mandate.id, mandate);
      const event = appendEvent(state, {
        ctx,
        goalId,
        eventType: "mandate.issued",
        aggregateType: "mandate",
        aggregateId: mandate.id,
        sourceSpaceId,
        data: {
          goal_id: goalId,
          source_space_id: sourceSpaceId,
          mandate_id: mandate.id,
          subject_principal_id: mandate.subject_principal_id,
          status: mandate.status,
          simulated: true,
        },
      });
      const result: CommandResult<MandateRecord> = { data: clone(mandate), event: clone(event) };
      completeMockIdempotent(state, idemKey, operation, requestHash, result);
      return result;
    },

    async acknowledgeCoordinationRequest(
      requestId: string,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationRequestRecord>> {
      const state = getState();
      const operation = "coordination.acknowledge";
      const idemKey = idempotencyKeyFor(ctx, operation);
      const requestHash = hashOperationInput(operation, { requestId });
      const idem = beginMockIdempotent(state, idemKey, operation, requestHash);
      if (idem.kind === "replay") {
        return structuredClone(idem.response) as CommandResult<CoordinationRequestRecord>;
      }

      const current = state.coordinationRequests.get(requestId);
      if (!current) {
        throw new StoreError(
          "COORDINATION_REQUEST_NOT_FOUND",
          "Coordination request not found or not visible.",
          404,
          { request_id: requestId },
        );
      }
      if (current.state !== "open") {
        throw new StoreError(
          "COORDINATION_REQUEST_NOT_ACKNOWLEDGEABLE",
          `Only an open request can be acknowledged (current: ${current.state}).`,
          409,
          { request_id: requestId, state: current.state },
        );
      }

      const timestamp = nowIso();
      const response: CoordinationResponseRecord = {
        id: crypto.randomUUID(),
        request_id: requestId,
        responder_principal_id: ctx.principalId,
        response_kind: "acknowledgement",
        response_text: "Acknowledged.",
        artifact_version_id: null,
        created_at: timestamp,
        simulated: true,
      };
      state.coordinationResponses.set(response.id, response);
      const fromState = current.state;
      current.state = "acknowledged";
      current.acknowledged_at = timestamp;
      current.updated_at = timestamp;
      const event = appendEvent(state, {
        ctx,
        goalId: current.goal_id,
        eventType: "coordination_request.acknowledged",
        aggregateType: "coordination_request",
        aggregateId: requestId,
        sourceSpaceId: current.requester_space_id,
        targetSpaceId: current.target_space_id,
        data: {
          request_id: requestId,
          from_state: fromState,
          to_state: current.state,
          response_id: response.id,
          simulated: true,
        },
      });
      const result: CommandResult<CoordinationRequestRecord> = {
        data: clone(current),
        event: clone(event),
      };
      completeMockIdempotent(state, idemKey, operation, requestHash, result);
      return result;
    },

    async respondToCoordinationRequest(
      requestId: string,
      input: CoordinationRespondInput,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationResponseRecord>> {
      const state = getState();
      const operation = "coordination.respond";
      const idemKey = idempotencyKeyFor(ctx, operation);
      const requestHash = hashOperationInput(operation, { requestId, input });
      const idem = beginMockIdempotent(state, idemKey, operation, requestHash);
      if (idem.kind === "replay") {
        return structuredClone(idem.response) as CommandResult<CoordinationResponseRecord>;
      }

      const current = state.coordinationRequests.get(requestId);
      if (!current) {
        throw new StoreError(
          "COORDINATION_REQUEST_NOT_FOUND",
          "Coordination request not found or not visible.",
          404,
          { request_id: requestId },
        );
      }
      const respondableStates = ["open", "acknowledged", "in_progress"];
      if (!respondableStates.includes(current.state)) {
        throw new StoreError(
          "COORDINATION_REQUEST_NOT_RESPONDABLE",
          `Only an open, acknowledged or in_progress request can be answered (current: ${current.state}).`,
          409,
          { request_id: requestId, state: current.state },
        );
      }

      const timestamp = nowIso();
      const response: CoordinationResponseRecord = {
        id: crypto.randomUUID(),
        request_id: requestId,
        responder_principal_id: ctx.principalId,
        response_kind: "response",
        response_text: input.response_text ?? "",
        artifact_version_id: input.artifact_version_id ?? null,
        created_at: timestamp,
        simulated: true,
      };
      state.coordinationResponses.set(response.id, response);

      const fromState = current.state;
      const resolve = input.resolve === true;
      current.state = resolve ? "resolved" : "in_progress";
      current.acknowledged_at = current.acknowledged_at ?? timestamp;
      current.resolved_at = resolve ? timestamp : current.resolved_at;
      current.updated_at = timestamp;

      const events: DomainEventRecord[] = [
        appendEvent(state, {
          ctx,
          goalId: current.goal_id,
          eventType: "coordination_request.responded",
          aggregateType: "coordination_request",
          aggregateId: requestId,
          sourceSpaceId: current.requester_space_id,
          targetSpaceId: current.target_space_id,
          data: {
            request_id: requestId,
            from_state: fromState,
            to_state: current.state,
            response_id: response.id,
            responder_principal_id: ctx.principalId,
            resolved: resolve,
            simulated: true,
          },
        }),
      ];

      // Resolving satisfies pending coordination_request dependencies and unblocks
      // dependent tasks with no remaining pending required dependency (doc 05 §8).
      if (resolve) {
        const satisfied = [...state.dependencies.values()].filter(
          (dep) =>
            dep.goal_id === current.goal_id &&
            dep.prerequisite_type === "coordination_request" &&
            dep.prerequisite_id === requestId &&
            dep.state === "pending",
        );
        for (const dep of satisfied) {
          dep.state = "satisfied";
          dep.resolved_at = timestamp;
          dep.resolution_reason = "coordination request resolved";
          dep.resolved_by_principal_id = ctx.principalId;
        }
        const dependentTaskIds = [...new Set(satisfied.map((dep) => dep.dependent_task_id))];
        const unblockedTasks: Array<{ task: TaskRecord; dependencyIds: string[] }> = [];
        for (const dependentTaskId of dependentTaskIds) {
          const hasPendingRequired = [...state.dependencies.values()].some(
            (dep) =>
              dep.dependent_task_id === dependentTaskId &&
              dep.dependency_kind === "required" &&
              dep.state === "pending",
          );
          if (hasPendingRequired) continue;
          const task = state.tasks.get(dependentTaskId);
          if (!task || task.status !== "blocked") continue;
          task.status = "ready";
          task.updated_at = timestamp;
          unblockedTasks.push({
            task,
            dependencyIds: satisfied
              .filter((dep) => dep.dependent_task_id === dependentTaskId)
              .map((dep) => dep.id),
          });
        }
        // Causal ledger order: the request resolves first, then its effects on tasks.
        events.push(
          appendEvent(state, {
            ctx,
            goalId: current.goal_id,
            eventType: "coordination_request.resolved",
            aggregateType: "coordination_request",
            aggregateId: requestId,
            sourceSpaceId: current.requester_space_id,
            targetSpaceId: current.target_space_id,
            data: {
              request_id: requestId,
              from_state: fromState,
              to_state: current.state,
              resolved_at: current.resolved_at,
              satisfied_dependency_count: satisfied.length,
              unblocked_task_ids: unblockedTasks.map((entry) => entry.task.id),
              simulated: true,
            },
          }),
        );
        for (const { task, dependencyIds } of unblockedTasks) {
          events.push(
            appendEvent(state, {
              ctx,
              goalId: task.goal_id,
              eventType: "task.unblocked",
              aggregateType: "task",
              aggregateId: task.id,
              sourceSpaceId: task.source_space_id,
              data: {
                goal_id: task.goal_id,
                source_space_id: task.source_space_id,
                task_id: task.id,
                from_status: "blocked",
                to_status: "ready",
                satisfied_dependency_ids: dependencyIds,
                simulated: true,
              },
            }),
          );
        }
      }

      const primary = events[0];
      if (!primary) throw new Error("respondToCoordinationRequest recorded no events");
      const result: CommandResult<CoordinationResponseRecord> = {
        data: clone(response),
        event: clone(primary),
      };
      completeMockIdempotent(state, idemKey, operation, requestHash, result);
      return result;
    },

    async declineCoordinationRequest(
      requestId: string,
      input: CoordinationDeclineInput,
      ctx: CommandContext,
    ): Promise<CommandResult<CoordinationRequestRecord>> {
      const state = getState();
      const operation = "coordination.decline";
      const idemKey = idempotencyKeyFor(ctx, operation);
      const requestHash = hashOperationInput(operation, { requestId, input });
      const idem = beginMockIdempotent(state, idemKey, operation, requestHash);
      if (idem.kind === "replay") {
        return structuredClone(idem.response) as CommandResult<CoordinationRequestRecord>;
      }

      const current = state.coordinationRequests.get(requestId);
      if (!current) {
        throw new StoreError(
          "COORDINATION_REQUEST_NOT_FOUND",
          "Coordination request not found or not visible.",
          404,
          { request_id: requestId },
        );
      }
      const declinableStates = ["open", "acknowledged", "in_progress"];
      if (!declinableStates.includes(current.state)) {
        throw new StoreError(
          "COORDINATION_REQUEST_NOT_DECLINABLE",
          `Only an open, acknowledged or in_progress request can be declined (current: ${current.state}).`,
          409,
          { request_id: requestId, state: current.state },
        );
      }

      const timestamp = nowIso();
      const response: CoordinationResponseRecord = {
        id: crypto.randomUUID(),
        request_id: requestId,
        responder_principal_id: ctx.principalId,
        response_kind: "decline",
        response_text: input.reason,
        artifact_version_id: null,
        created_at: timestamp,
        simulated: true,
      };
      state.coordinationResponses.set(response.id, response);
      const fromState = current.state;
      current.state = "declined";
      current.updated_at = timestamp;
      const event = appendEvent(state, {
        ctx,
        goalId: current.goal_id,
        eventType: "coordination_request.declined",
        aggregateType: "coordination_request",
        aggregateId: requestId,
        sourceSpaceId: current.requester_space_id,
        targetSpaceId: current.target_space_id,
        data: {
          request_id: requestId,
          from_state: fromState,
          to_state: current.state,
          response_id: response.id,
          reason: input.reason,
          simulated: true,
        },
      });
      const result: CommandResult<CoordinationRequestRecord> = {
        data: clone(current),
        event: clone(event),
      };
      completeMockIdempotent(state, idemKey, operation, requestHash, result);
      return result;
    },

    async assembleDecisionDossier(
      goalId: string,
      _input: DossierAssembleInput,
      _ctx: CommandContext,
    ): Promise<CommandResult<DecisionDossierRecord>> {
      // The mock models no artifact versions (no executions, no artifacts), so it can never
      // hold an accepted version to compose from: answer 409, never a fabricated dossier.
      throw new StoreError(
        "DOSSIER_NOT_COMPOSABLE",
        "Mock mode has no accepted artifact versions; the decision dossier composes only from accepted versions.",
        409,
        { goal_id: goalId, mode: "mock" },
      );
    },

    async getDecisionDossier(goalId: string): Promise<DecisionDossierRecord | null> {
      // Nothing can be assembled in mock mode, so the honest answer is "no dossier yet".
      void goalId;
      return null;
    },

    async submitArtifactVersion(
      versionId: string,
      ctx: CommandContext,
    ): Promise<CommandResult<ArtifactVersionRecord>> {
      // The mock store never creates artifact versions (no executions, no artifacts), so
      // there is no version this command could act on: answer 404 exactly like the live
      // store does for an unknown version, never a fabricated success.
      throw new StoreError(
        "ARTIFACT_VERSION_NOT_FOUND",
        "Artifact version not found or not visible.",
        404,
        { artifact_version_id: versionId, mode: "mock" },
      );
    },

    async listEvents(goalId: string, after: number, limit: number): Promise<EventPage> {
      const state = getState();
      if (!state.goals.has(goalId)) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const ordered = state.events
        .filter((event) => event.goal_id === goalId && event.event_seq > after)
        .sort((a, b) => a.event_seq - b.event_seq);
      const page = ordered.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor = ordered.length > limit && last ? last.event_seq : null;
      return { events: page.map((event) => clone(event)), next_cursor: nextCursor };
    },

    async recordAdvisoryAssessment(
      artifactVersionId: string,
      input: AdvisoryAssessmentInput,
      ctx: CommandContext,
    ): Promise<CommandResult<AdvisoryAssessmentRecord>> {
      const state = getState();
      // Mock mode holds no artifact versions (execution + review rows are live-store only), so
      // an assessment has nothing to attach to and is refused rather than invented.
      throw new StoreError(
        "ARTIFACT_VERSION_NOT_FOUND",
        "Artifact version not found or not visible.",
        404,
        { artifact_version_id: artifactVersionId, mode: "mock" },
      );
      void input;
      void ctx;
      void state;
    },

    async listAdvisoryAssessments(
      artifactVersionId: string,
    ): Promise<AdvisoryAssessmentRecord[] | null> {
      void artifactVersionId;
      return null;
    },

    async getGoalPerformance(goalId: string): Promise<GoalPerformance | null> {
      const state = getState();
      const goal = state.goals.get(goalId);
      if (!goal) return null;
      const spaces = [...state.sourceSpaces.values()].filter((s) => s.goal_id === goalId);
      const mandates = [...state.mandates.values()].filter((m) => m.goal_id === goalId);
      const events = state.events.filter((e) => e.goal_id === goalId);
      const principals = [...state.principals.values()].map((p) => ({
        id: p.id,
        display_name: p.display_name,
        principal_type: p.principal_type as "human" | "agent" | "system",
      }));
      // Mock mode holds no executions, artifact versions, acceptance decisions or verification
      // runs (those are live-store rows; the simulated activity in the Space View is labelled
      // and never enters this projection). Agents and humans are reported with zero activity
      // rather than with invented numbers.
      return aggregatePerformance({
        goalId,
        generatedAt: new Date().toISOString(),
        backend: "mock",
        simulated: true,
        sourceSpaces: spaces.map((s) => ({ id: s.id, name: s.name })),
        principals,
        memberships: [],
        mandates: mandates.map((m) => ({
          id: m.id,
          subject_principal_id: m.subject_principal_id,
          source_space_id: m.source_space_id,
          status: m.status,
        })),
        executions: [],
        versions: [],
        acceptances: [],
        verificationRuns: [],
        documents: [],
        events: events.map((e) => ({
          actor_principal_id: e.actor_principal_id,
          actor_type: e.actor_type,
          event_type: e.event_type,
          occurred_at: e.occurred_at,
        })),
        evidence: [],
      });
    },

    async getSpaceView(goalId: string): Promise<SpaceViewProjection | null> {
      const state = getState();
      const goal = state.goals.get(goalId);
      if (!goal) return null;
      const spaces = [...state.sourceSpaces.values()].filter((s) => s.goal_id === goalId);
      const requests = [...state.coordinationRequests.values()].filter(
        (r) => r.goal_id === goalId,
      );
      const tasks = [...state.tasks.values()]
        .filter((t) => t.goal_id === goalId)
        .sort((a, b) =>
          a.created_at === b.created_at ? a.id.localeCompare(b.id) : a.created_at.localeCompare(b.created_at),
        );
      const dependencies = [...state.dependencies.values()]
        .filter((d) => d.goal_id === goalId)
        .sort((a, b) =>
          a.created_at === b.created_at ? a.id.localeCompare(b.id) : a.created_at.localeCompare(b.created_at),
        );
      const goalEvents = state.events.filter((event) => event.goal_id === goalId);
      const lastEvent = goalEvents[goalEvents.length - 1];

      // acknowledgement_latency: median seconds from request creation to first
      // acknowledgement, measured from the in-memory request records.
      const acknowledged = requests.filter((r) => r.acknowledged_at !== null);
      const ackLatencies = acknowledged.map((r) =>
        (Date.parse(r.acknowledged_at as string) - Date.parse(r.created_at)) / 1000,
      );
      const ackMedian = median(ackLatencies);
      const acknowledgementLatency: MetricView =
        ackMedian !== null && acknowledged.length > 0
          ? {
              definition: NO_DATA_DEFINITIONS.acknowledgement_latency,
              value_seconds: roundSeconds(ackMedian),
              sample_size: acknowledged.length,
              denominator: acknowledged.length,
              freshness: acknowledged.reduce<string | null>(
                (newest, r) => (newest === null || (r.acknowledged_at as string) > newest ? r.acknowledged_at : newest),
                null,
              ),
              state: "measured",
            }
          : noDataMetric(NO_DATA_DEFINITIONS.acknowledgement_latency);

      // blocked_duration: median seconds a blocked task has waited on its newest pending
      // required dependency — the same definition the live store computes in SQL.
      const pendingByTask = new Map<string, string[]>();
      for (const dep of dependencies) {
        if (dep.dependency_kind !== "required" || dep.state !== "pending") continue;
        const task = state.tasks.get(dep.dependent_task_id);
        if (!task || task.status !== "blocked") continue;
        const since = pendingByTask.get(dep.dependent_task_id) ?? [];
        since.push(dep.created_at);
        pendingByTask.set(dep.dependent_task_id, since);
      }
      const blockedSince = [...pendingByTask.values()].map((timestamps) =>
        timestamps.reduce((newest, t) => (t > newest ? t : newest)),
      );
      const blockedElapsed = blockedSince.map((since) => (Date.now() - Date.parse(since)) / 1000);
      const blockedMedian = median(blockedElapsed);
      const blockedDuration: MetricView =
        blockedMedian !== null && blockedSince.length > 0
          ? {
              definition: NO_DATA_DEFINITIONS.blocked_duration,
              value_seconds: roundSeconds(blockedMedian),
              sample_size: blockedSince.length,
              denominator: blockedSince.length,
              freshness: blockedSince.reduce<string | null>(
                (newest, since) => (newest === null || since > newest ? since : newest),
                null,
              ),
              state: "measured",
            }
          : noDataMetric(NO_DATA_DEFINITIONS.blocked_duration);

      return {
        goal_id: goalId,
        generated_at: nowIso(),
        backend: "mock",
        simulated: true,
        note:
          "MOCK MODE — no live backend configured. Projection computed from in-memory mock records: source spaces, coordination requests (with acknowledgements), tasks and dependencies, plus acknowledgement-latency and blocked-duration metrics measured from those records. Executions, artifact versions and evidence are not modelled in mock mode, so evidence completeness reports state=no_data rather than a fabricated value.",
        goal: {
          id: goal.id,
          title: goal.title,
          status: goal.status,
          criteria_revision: goal.criteria_revision,
        },
        topology: {
          source_spaces: spaces.map((space) => clone(space)),
          tasks: tasks.map((task) => ({
            id: task.id,
            source_space_id: task.source_space_id,
            title: task.title,
            description: task.description,
            status: task.status,
            priority: task.priority,
            mandate_id: task.mandate_id,
            created_at: task.created_at,
            updated_at: task.updated_at,
          })),
          dependencies: dependencies.map((dep) => ({
            id: dep.id,
            dependent_task_id: dep.dependent_task_id,
            prerequisite_type: dep.prerequisite_type,
            prerequisite_id: dep.prerequisite_id,
            dependency_kind: dep.dependency_kind,
            state: dep.state,
            created_at: dep.created_at,
            resolved_at: dep.resolved_at,
          })),
        },
        coordination: {
          requests: requests.map((request) => clone(request)),
        },
        metrics: {
          acknowledgement_latency: acknowledgementLatency,
          blocked_duration: blockedDuration,
          evidence_completeness: noDataMetric(NO_DATA_DEFINITIONS.evidence_completeness),
        },
        event_cursor: lastEvent ? lastEvent.event_seq : null,
        agent_activity: {
          executions: MOCK_EXECUTION_SUMMARIES.map((row) => ({ ...row })),
          total_cost_usd: 0.0104,
          served_models: ["glm-5p3", "deepseek-v4p1-flash-1214-ultrafast"],
          demo_run_available: false,
          demo_run_note: MOCK_DEMO_RUN_NOTE,
        },
      };
    },

    async listGoalExecutionSummaries(
      goalId: string,
      limit = 20,
    ): Promise<SpaceViewExecutionSummary[]> {
      const state = getState();
      if (!state.goals.has(goalId)) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 100) : 20;
      return MOCK_EXECUTION_SUMMARIES.slice(0, safeLimit).map((row) => ({ ...row }));
    },

    async getDemoRunTask(goalId: string): Promise<TaskRecord | null> {
      // The public demo action never runs in mock mode (the handler answers 501
      // MOCK_UNSUPPORTED), so no demo task is ever staged in the mock store.
      void goalId;
      return null;
    },

    async countRecentDemoRuns(goalId: string, hours: number): Promise<number> {
      void goalId;
      void hours;
      return 0;
    },

    async createDocument(
      goalId: string,
      input: DocumentCreateInput,
      ctx: CommandContext,
    ): Promise<CommandResult<DocumentRecord>> {
      const state = getState();
      const goal = state.goals.get(goalId);
      if (!goal) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      const sourceSpaceId = input.source_space_id ?? null;
      if (sourceSpaceId !== null) {
        const space = state.sourceSpaces.get(sourceSpaceId);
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

      const existing = [...state.documents.values()].find(
        (doc) => doc.goal_id === goalId && doc.content_sha256 === input.content_sha256,
      );
      if (existing) {
        const uploadEvent = state.events.find(
          (event) =>
            event.aggregate_type === "document" &&
            event.aggregate_id === existing.id &&
            event.event_type === "document.uploaded",
        );
        const event =
          uploadEvent ??
          appendSystemEvent(state, {
            organizationId: existing.organization_id,
            goalId: existing.goal_id,
            eventType: "document.uploaded",
            aggregateType: "document",
            aggregateId: existing.id,
            data: {
              goal_id: existing.goal_id,
              document_id: existing.id,
              original_filename: existing.original_filename,
              content_sha256: existing.content_sha256,
              byte_size: existing.byte_size,
              extraction_status: existing.extraction_status,
              deduplicated: true,
              simulated: true,
            },
          });
        const existingWithCount = {
          ...existing,
          page_count: state.documentPages.get(existing.id)?.length ?? 0,
        };
        return { data: clone(existingWithCount), event: clone(event) };
      }

      const timestamp = nowIso();
      const document: DocumentRecord = {
        id: crypto.randomUUID(),
        organization_id: ctx.organizationId,
        goal_id: goalId,
        source_space_id: sourceSpaceId,
        original_filename: input.original_filename,
        content_type: input.content_type,
        byte_size: input.byte_size,
        storage_key: input.storage_key,
        storage_backend: storageBackendFromKey(input.storage_key),
        content_sha256: input.content_sha256,
        document_date: input.document_date ?? null,
        extraction_status: "pending",
        extraction_error: null,
        uploaded_by_principal_id: ctx.principalId,
        page_count: 0,
        created_at: timestamp,
        simulated: true,
      };
      state.documents.set(document.id, document);
      state.documentPages.set(document.id, []);
      const event = appendEvent(state, {
        ctx,
        goalId,
        eventType: "document.uploaded",
        aggregateType: "document",
        aggregateId: document.id,
        sourceSpaceId: document.source_space_id,
        data: {
          goal_id: goalId,
          document_id: document.id,
          original_filename: document.original_filename,
          content_sha256: document.content_sha256,
          byte_size: document.byte_size,
          extraction_status: document.extraction_status,
          source_space_id: document.source_space_id,
          simulated: true,
        },
      });
      return { data: clone(document), event: clone(event) };
    },

    async getDocument(documentId: string, _organizationId?: string): Promise<DocumentRecord | null> {
      const state = getState();
      const document = state.documents.get(documentId);
      if (!document) return null;
      return clone({
        ...document,
        page_count: state.documentPages.get(documentId)?.length ?? 0,
      });
    },

    async listDocuments(goalId: string, _organizationId?: string): Promise<DocumentRecord[]> {
      const state = getState();
      if (!state.goals.has(goalId)) {
        throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
          goal_id: goalId,
        });
      }
      return [...state.documents.values()]
        .filter((document) => document.goal_id === goalId)
        .sort((a, b) =>
          a.created_at === b.created_at
            ? a.id.localeCompare(b.id)
            : b.created_at.localeCompare(a.created_at),
        )
        .map((document) =>
          clone({
            ...document,
            page_count: state.documentPages.get(document.id)?.length ?? 0,
          }),
        );
    },

    async getDocumentPages(documentId: string): Promise<DocumentPageRecord[]> {
      const pages = getState().documentPages.get(documentId) ?? [];
      return pages
        .slice()
        .sort((a, b) => a.page_number - b.page_number)
        .map((page) => clone(page));
    },

    async updateDocumentExtraction(
      documentId: string,
      update: DocumentExtractionUpdate,
    ): Promise<DocumentRecord | null> {
      const state = getState();
      const document = state.documents.get(documentId);
      if (!document) return null;
      const oldStatus = document.extraction_status;
      const oldError = document.extraction_error;

      if (update.status === "processing") {
        document.extraction_status = "processing";
        document.extraction_error = null;
        return clone({
          ...document,
          page_count: state.documentPages.get(documentId)?.length ?? 0,
        });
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
        const existingPages = state.documentPages.get(documentId) ?? [];
        const byNumber = new Map(existingPages.map((page) => [page.page_number, page]));
        const timestamp = nowIso();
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
          const existing = byNumber.get(page.page_number);
          if (existing) {
            existing.extracted_text = page.extracted_text;
            existing.text_sha256 = createHash("sha256").update(page.extracted_text, "utf8").digest("hex");
          } else {
            byNumber.set(page.page_number, {
              id: crypto.randomUUID(),
              document_id: documentId,
              page_number: page.page_number,
              extracted_text: page.extracted_text,
              text_sha256: createHash("sha256").update(page.extracted_text, "utf8").digest("hex"),
              created_at: timestamp,
              simulated: true,
            });
          }
        }
        const pages = [...byNumber.values()].sort((a, b) => a.page_number - b.page_number);
        state.documentPages.set(documentId, pages);
        document.extraction_status = "completed";
        document.extraction_error = null;
        document.page_count = pages.length;
        if (oldStatus !== "completed") {
          appendSystemEvent(state, {
            organizationId: document.organization_id,
            goalId: document.goal_id,
            eventType: "document.extraction_completed",
            aggregateType: "document",
            aggregateId: documentId,
            data: {
              document_id: documentId,
              goal_id: document.goal_id,
              extraction_status: "completed",
              page_count: pages.length,
              simulated: true,
            },
          });
        }
        return clone({ ...document, page_count: pages.length });
      }

      const errorText =
        typeof update.error === "string" && update.error.trim() !== ""
          ? update.error.trim().slice(0, 500)
          : "Document extraction failed without a detailed error.";
      document.extraction_status = update.status as DocumentExtractionStatus;
      document.extraction_error = errorText;
      if (oldStatus !== update.status || oldError !== errorText) {
        appendSystemEvent(state, {
          organizationId: document.organization_id,
          goalId: document.goal_id,
          eventType: "document.extraction_failed",
          aggregateType: "document",
          aggregateId: documentId,
          data: {
            document_id: documentId,
            goal_id: document.goal_id,
            extraction_status: update.status,
            error: errorText,
            simulated: true,
          },
        });
      }
      return clone({
        ...document,
        page_count: state.documentPages.get(documentId)?.length ?? 0,
      });
    },
  };
}

export const mockStore: SpaceCoordStore = createMockStore();