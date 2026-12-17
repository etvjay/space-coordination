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

import type {
  CommandContext,
  CommandResult,
  CoordinationRequestRecord,
  CoordinationRequestState,
  Criterion,
  DocumentCreateInput,
  DocumentExtractionStatus,
  DocumentExtractionUpdate,
  DocumentPageRecord,
  DocumentRecord,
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
import type { DbClient, DbExecutor } from "../db/client";
import { getPgDbClientFromEnv } from "../db/client";
import { beginIdempotent, completeIdempotent } from "../db/idempotency";
import { hashOperationInput } from "../db/request-hash";
import { storageBackendFromKey } from "../storage/keys";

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
    created_at: iso(row.created_at),
    simulated: false,
  };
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

function mapDbError(operation: string, error: unknown): StoreError {
  if (error instanceof StoreError) return error;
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
): Promise<DocumentRecord | null> {
  const result = await executor.query<DocumentRow>(
    `select d.*,
            (select count(*)::int from document_pages p where p.document_id = d.id) as page_count
       from documents d
      where d.id = $1`,
    [documentId],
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

function buildLiveStore(resolveDb: () => DbClient): SpaceCoordStore {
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

    async getGoal(goalId: string): Promise<GoalRecord | null> {
      return withDb("getGoal", async (db) => {
        const result = await db.query<GoalRow>("select * from goal_spaces where id = $1", [
          goalId,
        ]);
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

          const goalResult = await tx.query<{ id: string }>(
            "select id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }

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

          const goalResult = await tx.query<{ id: string }>(
            "select id from goal_spaces where id = $1",
            [input.goal_id],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: input.goal_id,
            });
          }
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
          const cursorResult = await tx.query<{ max_seq: number | string | bigint | null }>(
            "select max(event_seq) as max_seq from domain_events where goal_id = $1",
            [goalId],
          );
          const maxSeq = cursorResult.rows[0]?.max_seq;
          return {
            goal_id: goalId,
            generated_at: new Date().toISOString(),
            backend: "supabase",
            simulated: false,
            note:
              "LIVE — projection computed from Postgres records. Tasks, dependencies, executions and evidence are not exposed in this projection yet; every metric reports state=no_data rather than a fabricated value.",
            goal: {
              id: goal.id,
              title: goal.title,
              status: goal.status,
              criteria_revision: goal.criteria_revision,
            },
            topology: {
              source_spaces: spacesResult.rows.map(mapSourceSpace),
              tasks: [],
              dependencies: [],
            },
            coordination: {
              requests: requestsResult.rows.map(mapCoordinationRequest),
            },
            metrics: {
              acknowledgement_latency: noDataMetric(NO_DATA_DEFINITIONS.acknowledgement_latency),
              blocked_duration: noDataMetric(NO_DATA_DEFINITIONS.blocked_duration),
              evidence_completeness: noDataMetric(NO_DATA_DEFINITIONS.evidence_completeness),
            },
            event_cursor: maxSeq === null || maxSeq === undefined ? null : Number(maxSeq),
          };
        }),
      );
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

          const goalResult = await tx.query<{ id: string }>(
            "select id from goal_spaces where id = $1",
            [goalId],
          );
          if (!goalResult.rows[0]) {
            throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
              goal_id: goalId,
            });
          }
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
                 byte_size, storage_key, content_sha256, extraction_status, extraction_error,
                 uploaded_by_principal_id
               ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', null, $9)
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

    async getDocument(documentId: string): Promise<DocumentRecord | null> {
      return withDb("getDocument", (db) => selectDocumentById(db, documentId));
    },

    async listDocuments(goalId: string): Promise<DocumentRecord[]> {
      return withDb("listDocuments", (db) =>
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
                `insert into document_pages (document_id, page_number, extracted_text)
                 values ($1, $2, $3)
                 on conflict (document_id, page_number)
                 do update set extracted_text = excluded.extracted_text`,
                [documentId, page.page_number, page.extracted_text],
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
