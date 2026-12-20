/**
 * POST /api/v1/goals/{goalId}/demo-run — the PUBLIC, budget-capped demo action.
 *
 * DISCLOSURE (the same facts are surfaced to the UI through
 * SpaceViewProjection.agent_activity.demo_run_note):
 *   - PUBLIC WRITE: this is the ONE deliberate public command on SpaceCoord — there is no
 *     session or capability check, by design, so a stranger can trigger a real agent run
 *     from the Space View. Every other mutating route still requires an authenticated
 *     principal with the right capability.
 *   - IT COSTS MONEY: each click issues one real Fireworks Nexus Auto call (requested model
 *     "auto"; the router picks the serving model per call), costing roughly $0.004 at the
 *     provider's reported usage.cost. The exact figure is whatever the provider reported and
 *     is stored on the execution; nothing here estimates or invents a cost.
 *   - IT IS BUDGET-CAPPED: SPACECOORD_DEMO_RUN_DAILY_LIMIT executions per goal per 24 hours
 *     (positive integer, default 20, minimum 1). Over budget answers 429
 *     DEMO_RUN_BUDGET_EXCEEDED. A single in-flight run also blocks a second (409
 *     DEMO_RUN_ALREADY_RUNNING).
 *   - IT IS ATTRIBUTED: the command runs as the seeded demo owner
 *     (DEMO_OWNER_PRINCIPAL_ID in DEMO_ORGANIZATION_ID), so the audit trail names a real
 *     principal and the goal's mandate/scope checks still apply.
 *   - NEVER AUTO-ACCEPTED: the command executes the agent, stores the DRAFT artifact
 *     version, submits that version and records a deterministic verification run. It never
 *     records an acceptance decision — acceptance stays a separate, human-owned decision on
 *     a submitted version (POST /api/v1/artifact-versions/{versionId}/acceptance).
 *   - IDEMPOTENT PER CLICK KEY: the same Idempotency-Key replays the stored response
 *     instead of issuing a second Fireworks call — and it does so BEFORE the preconditions,
 *     so a retry of a completed click replays the original 201 even when the budget is now
 *     spent or another execution is running.
 *
 * Status semantics mirror lib/api/execution-handlers.ts:
 *   400 malformed request / missing or invalid Idempotency-Key / invalid path param
 *   404 GOAL_NOT_FOUND / DEMO_RUN_TASK_NOT_FOUND
 *   409 DEMO_RUN_TASK_NOT_READY / DEMO_RUN_ALREADY_RUNNING / IDEMPOTENCY_KEY_REUSED
 *   422 VALIDATION_FAILED (body must be {} or empty; unknown fields rejected)
 *   429 DEMO_RUN_BUDGET_EXCEEDED
 *   501 MOCK_UNSUPPORTED (mock mode has no Fireworks) / BACKEND_NOT_CONFIGURED
 *   502 EXECUTION_FAILED (the Fireworks call or output validation failed; the failed
 *       execution row is persisted with its stable error class, and the recorded event
 *       summaries are returned in error.details.events)
 *
 * Every error body is exactly { error: { code, message, details? }, request_id } — the same
 * envelope as every other /api/v1 route (lib/validation/schemas.ts errorResponseSchema).
 */

import { z as zod } from "zod";
import { DEMO_ORGANIZATION_ID, DEMO_OWNER_PRINCIPAL_ID } from "../auth";
import { getConfig } from "../config";
import { runDeterministicVerification, runDueDiligenceExecution, VERIFICATION_NOTE } from "../execution/orchestrator";
import { resolveDocumentStorage } from "../storage";
import { createFireworksClientFromEnv, type FireworksClient } from "../fireworks/client";
import { getStore } from "../store";
import {
  asExecutionStore,
  StoreError,
  type CommandContext,
  type DomainEventRecord,
  type SpaceCoordStore,
} from "../store/types";
import {
  DEMO_RUN_BUDGET_WINDOW_HOURS,
  readDemoRunDailyLimit,
} from "../store/live-store";
import {
  ERROR_CODES,
  errorResponse,
  formatZodIssues,
  getRequestId,
  hashRequest,
  isUuid,
  jsonResponse,
  readIdempotencyKey,
} from "./http";
import { runIdempotent, peekIdempotent, type CommandHttpResult } from "./idempotency";

// ---------------------------------------------------------------------------
// Constants, schema, deps
// ---------------------------------------------------------------------------

export const DEMO_RUN_OPERATION = "demo.run";
export const DEMO_RUN_TASK_NOT_FOUND = "DEMO_RUN_TASK_NOT_FOUND";
export const DEMO_RUN_TASK_NOT_READY = "DEMO_RUN_TASK_NOT_READY";
export const DEMO_RUN_ALREADY_RUNNING = "DEMO_RUN_ALREADY_RUNNING";
export const DEMO_RUN_BUDGET_EXCEEDED = "DEMO_RUN_BUDGET_EXCEEDED";
export const DEMO_RUN_EXECUTION_FAILED = "EXECUTION_FAILED";
export const DEMO_RUN_MOCK_UNSUPPORTED = "MOCK_UNSUPPORTED";

export const DEMO_RUN_MOCK_MESSAGE =
  "The public demo run needs live mode (Fireworks Nexus Auto); this deployment runs in mock mode.";

/** The demo command carries no client-supplied domain fields: {} or an empty body only. */
const emptyCommandBodySchema = zod.object({}).strict();

/** Injectable dependencies so integration tests use a pglite store + mock Fireworks transport. */
export interface DemoRunRouteDeps {
  store?: SpaceCoordStore;
  client?: FireworksClient;
}

type JsonBodyRead =
  | { ok: true; value: unknown }
  | { ok: false; code: "INVALID_JSON"; message: string };

async function readOptionalJsonBody(request: Request): Promise<JsonBodyRead> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Request body could not be read." };
  }
  if (text.trim() === "") {
    return { ok: true, value: {} };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Request body is not valid JSON." };
  }
}

function eventSummaries(events: DomainEventRecord[]): Array<{
  event_id: string;
  event_seq: number;
  event_type: string;
}> {
  return events.map((event) => ({
    event_id: event.event_id,
    event_seq: event.event_seq,
    event_type: event.event_type,
  }));
}

function toErrorHttpResult(error: unknown, requestId: string): CommandHttpResult {
  if (error instanceof StoreError) {
    return {
      status: error.httpStatus,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        request_id: requestId,
      },
    };
  }
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[api] unexpected error request_id=${requestId}: ${message}`);
  return {
    status: 500,
    body: {
      error: { code: ERROR_CODES.INTERNAL_ERROR, message: "Unexpected server error." },
      request_id: requestId,
    },
  };
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/demo-run
// ---------------------------------------------------------------------------

export async function demoRunHandler(
  request: Request,
  goalId: string,
  deps: DemoRunRouteDeps = {},
): Promise<Response> {
  const requestId = getRequestId(request);

  if (!isUuid(goalId)) {
    return errorResponse(
      400,
      ERROR_CODES.INVALID_PATH_PARAM,
      "goalId must be a UUID.",
      requestId,
    );
  }

  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey.ok) {
    return errorResponse(400, idempotencyKey.code, idempotencyKey.message, requestId);
  }

  // 1. Body: {} or empty only (strict; unknown fields → 422).
  const body = await readOptionalJsonBody(request);
  if (!body.ok) {
    return errorResponse(400, body.code, body.message, requestId);
  }
  const parsed = emptyCommandBodySchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      "Request body failed schema validation.",
      requestId,
      { issues: formatZodIssues(parsed.error) },
    );
  }

  // 2. Mock mode: there is no Fireworks client and no live store — say so plainly.
  if (getConfig().isMock) {
    return errorResponse(501, DEMO_RUN_MOCK_UNSUPPORTED, DEMO_RUN_MOCK_MESSAGE, requestId);
  }

  const requestHash = hashRequest(DEMO_RUN_OPERATION, {
    path: { goalId },
    body: parsed.data,
  });

  // 2b. Idempotency first: a retry of a key that already completed must replay the recorded
  // response. The preconditions below are state-dependent — the first call spends budget and
  // creates a completed execution — so checking them before the idempotency record would
  // turn a legitimate retry into a fresh 429/409 instead of the original 201.
  const recorded = peekIdempotent({
    principalId: DEMO_OWNER_PRINCIPAL_ID,
    operation: DEMO_RUN_OPERATION,
    key: idempotencyKey.key,
    requestHash,
  });
  if (recorded.kind === "conflict") {
    return errorResponse(
      409,
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      recorded.message,
      requestId,
    );
  }
  if (recorded.kind === "replay") {
    return jsonResponse(recorded.body, recorded.status, requestId, {
      "idempotent-replayed": "true",
    });
  }

  // 3-7. Preconditions. Any StoreError escaping these reads maps to its own HTTP status.
  const store = deps.store ?? getStore();
  const demoRunLimit = readDemoRunDailyLimit();
  let demoTaskId: string;
  let demoTaskSourceSpaceId: string;
  try {
    const goal = await store.getGoal(goalId);
    if (!goal) {
      return errorResponse(
        404,
        "GOAL_NOT_FOUND",
        "Goal Space not found or not visible.",
        requestId,
        { goal_id: goalId },
      );
    }

    const demoTask = await store.getDemoRunTask(goalId);
    if (!demoTask) {
      return errorResponse(
        404,
        DEMO_RUN_TASK_NOT_FOUND,
        "No live demo task is staged on this goal.",
        requestId,
        { goal_id: goalId },
      );
    }
    if (demoTask.status !== "ready" && demoTask.status !== "in_progress") {
      return errorResponse(
        409,
        DEMO_RUN_TASK_NOT_READY,
        `Demo task status "${demoTask.status}" cannot be executed; only ready or in_progress tasks can run.`,
        requestId,
        { task_id: demoTask.id, status: demoTask.status },
      );
    }

    // A running execution on the demo task blocks a second click (the inline call holds the
    // request open, so this is a real double-submit guard, not just a UI hint).
    const recent = await store.listGoalExecutionSummaries(goalId, 50);
    const running = recent.find(
      (row) => row.task_id === demoTask.id && row.status === "running",
    );
    if (running) {
      return errorResponse(
        409,
        DEMO_RUN_ALREADY_RUNNING,
        "A demo run is already in progress.",
        requestId,
        { task_id: demoTask.id },
      );
    }

    const used = await store.countRecentDemoRuns(goalId, DEMO_RUN_BUDGET_WINDOW_HOURS);
    const limit = demoRunLimit;
    if (used >= limit) {
      return errorResponse(
        429,
        DEMO_RUN_BUDGET_EXCEEDED,
        "Daily demo budget reached; try again later.",
        requestId,
        { limit, used, window_hours: DEMO_RUN_BUDGET_WINDOW_HOURS },
      );
    }

    demoTaskId = demoTask.id;
    demoTaskSourceSpaceId = demoTask.source_space_id;
  } catch (error) {
    const mapped = toErrorHttpResult(error, requestId);
    return jsonResponse(mapped.body, mapped.status, requestId);
  }

  // 8. Command context: attributed to the seeded demo owner, never simulated.
  const ctx: CommandContext = {
    principalId: DEMO_OWNER_PRINCIPAL_ID,
    organizationId: DEMO_ORGANIZATION_ID,
    simulated: false,
    idempotencyKey: idempotencyKey.key,
    traceId: crypto.randomUUID(),
  };

  // 9-10. Idempotent command: execute → draft version → submit → deterministic verification.
  const outcome = await runIdempotent(
    {
      principalId: DEMO_OWNER_PRINCIPAL_ID,
      operation: DEMO_RUN_OPERATION,
      key: idempotencyKey.key,
      requestHash,
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const executionStore = asExecutionStore(store);
        if (!executionStore) {
          return {
            status: 501,
            body: {
              error: {
                code: "BACKEND_NOT_CONFIGURED",
                message:
                  "The configured store backend does not implement the execution surface (ExecutionStore); the public demo run needs the Postgres live store.",
                details: { store_kind: store.kind },
              },
              request_id: requestId,
            },
          };
        }

        const client = deps.client ?? createFireworksClientFromEnv();

        const result = await runDueDiligenceExecution({
          store: executionStore,
          client,
          goalId,
          sourceSpaceId: demoTaskSourceSpaceId,
          taskId: demoTaskId,
          ctx,
          // Race-safe enforcement inside createExecution's transaction (the handler checks
          // above are only a fast-fail; a concurrent burst serializes on the task row lock).
          demoRunBudget: { limit: demoRunLimit, window_hours: DEMO_RUN_BUDGET_WINDOW_HOURS },
        });

        if (result.kind === "failed") {
          // The failed execution row is persisted with its stable error class; nothing is
          // submitted and no acceptance is recorded. The event summaries ride inside
          // error.details so every error body is exactly { error: {code,message,details?},
          // request_id } (lib/validation/schemas.ts errorResponseSchema, strict).
          return {
            status: 502,
            body: {
              error: {
                code: DEMO_RUN_EXECUTION_FAILED,
                message: "The demo run did not complete; the Fireworks call or output validation failed.",
                details: {
                  code: result.error.code,
                  message: result.error.message,
                  execution_id: result.execution.id,
                  status: result.execution.status,
                  events: eventSummaries(result.events),
                },
              },
              request_id: requestId,
            },
          };
        }

        // Submit the draft version, then run the deterministic checks. Verification records
        // outcomes only — acceptance remains a separate human decision (never here).
        const submitted = await store.submitArtifactVersion(result.artifact_version.id, ctx);
        const verification = await runDeterministicVerification({
          store: executionStore,
          artifactVersionId: result.artifact_version.id,
          ctx,
          storage: (() => {
            try {
              return resolveDocumentStorage();
            } catch {
              return null;
            }
          })(),
        });

        const events: DomainEventRecord[] = [
          ...result.events,
          submitted.event,
          ...verification.events,
        ];

        return {
          status: 201,
          body: {
            data: {
              execution: result.execution,
              artifact_version: submitted.data,
              verification_run: verification.verification_run,
              verification_result: verification.result,
              sets_acceptance: false,
              note: VERIFICATION_NOTE,
              simulated: result.execution.simulated,
            },
            events: eventSummaries(events),
            request_id: requestId,
          },
        };
      } catch (error) {
        return toErrorHttpResult(error, requestId);
      }
    },
  );

  if (outcome.kind === "conflict") {
    return errorResponse(
      409,
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      outcome.message,
      requestId,
    );
  }
  return jsonResponse(
    outcome.body,
    outcome.status,
    requestId,
    outcome.kind === "replay" ? { "idempotent-replayed": "true" } : undefined,
  );
}
