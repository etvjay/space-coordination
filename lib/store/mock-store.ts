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
  CommandContext,
  CommandResult,
  CoordinationRequestRecord,
  DomainEventRecord,
  EventPage,
  GoalRecord,
  MetricView,
  SourceSpaceRecord,
  SpaceCoordStore,
  SpaceViewProjection,
} from "./types";
import { StoreError } from "./types";
import type {
  CoordinationRequestCreateInput,
  GoalCreateInput,
  SourceSpaceCreateInput,
} from "../validation/schemas";

interface MockState {
  goals: Map<string, GoalRecord>;
  sourceSpaces: Map<string, SourceSpaceRecord>;
  coordinationRequests: Map<string, CoordinationRequestRecord>;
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
      events: [],
      eventSeq: 0,
    };
    holder[STATE_KEY] = state;
  }
  return state;
}

/** Clears the mock store. Exported for tests and for a local `Reset demo` in mock mode only. */
export function resetMockStore(): void {
  const state = getState();
  state.goals.clear();
  state.sourceSpaces.clear();
  state.coordinationRequests.clear();
  state.events.length = 0;
  state.eventSeq = 0;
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

    async getGoal(goalId: string): Promise<GoalRecord | null> {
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

    async getSpaceView(goalId: string): Promise<SpaceViewProjection | null> {
      const state = getState();
      const goal = state.goals.get(goalId);
      if (!goal) return null;
      const spaces = [...state.sourceSpaces.values()].filter((s) => s.goal_id === goalId);
      const requests = [...state.coordinationRequests.values()].filter(
        (r) => r.goal_id === goalId,
      );
      const goalEvents = state.events.filter((event) => event.goal_id === goalId);
      const lastEvent = goalEvents[goalEvents.length - 1];
      return {
        goal_id: goalId,
        generated_at: nowIso(),
        backend: "mock",
        simulated: true,
        note:
          "MOCK MODE — no live backend configured. Projection computed from in-memory mock records. Tasks, dependencies, executions and evidence are not modelled yet; every metric reports state=no_data rather than a fabricated value.",
        goal: {
          id: goal.id,
          title: goal.title,
          status: goal.status,
          criteria_revision: goal.criteria_revision,
        },
        topology: {
          source_spaces: spaces.map((space) => clone(space)),
          tasks: [],
          dependencies: [],
        },
        coordination: {
          requests: requests.map((request) => clone(request)),
        },
        metrics: {
          acknowledgement_latency: noDataMetric(NO_DATA_DEFINITIONS.acknowledgement_latency),
          blocked_duration: noDataMetric(NO_DATA_DEFINITIONS.blocked_duration),
          evidence_completeness: noDataMetric(NO_DATA_DEFINITIONS.evidence_completeness),
        },
        event_cursor: lastEvent ? lastEvent.event_seq : null,
      };
    },
  };
}

export const mockStore: SpaceCoordStore = createMockStore();