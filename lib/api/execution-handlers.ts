/**
 * HTTP handlers for the Phase-2 execution, verification and acceptance routes
 * (docs/implementation/03 §3, docs/implementation/17 §5–§7).
 *
 * The files under app/api/v1/** are thin wrappers that bind Next.js route params to these
 * functions, exactly like lib/api/handlers.ts does for the scaffold routes. This module owns
 * no store implementation: it narrows the configured store to the ExecutionStore interface
 * (lib/store/types.ts) and answers 501 EXECUTION_STORE_NOT_IMPLEMENTED when the backend does
 * not implement that surface yet.
 *
 * Status semantics follow docs/implementation/03 §5:
 *   400 malformed request / missing or invalid Idempotency-Key / invalid path param
 *   401 no valid session
 *   403 authenticated but unauthorized (including agent principals on acceptance — enforced
 *       here BEFORE the database trigger would reject the insert)
 *   404 object does not exist or is not visible
 *   409 state conflict / idempotency-key reuse
 *   422 valid JSON but schema or domain validation failed
 *   501 the configured store does not implement the execution surface
 *   500 unexpected error, no internal detail leaked
 *
 * Execution failure semantics (inline demo path): when Fireworks or the output validator
 * fails, the command STILL SUCCEEDED at recording an execution — the response is 200 with
 * data.execution.status="failed" and data.error.code set to the stable error class. This is
 * deliberate: the idempotency key is consumed, so a retry with the same key replays the failed
 * execution instead of issuing a second Fireworks call (doc 03 §7: one execution row per
 * idempotent command). A retry with a NEW key starts a new execution.
 */

import type { z } from "zod";
import { z as zod } from "zod";
import { getSessionPrincipal, principalHasCapability, type SessionPrincipal } from "../auth";
import { createFireworksClientFromEnv, type FireworksClient } from "../fireworks/client";
import { resolveExecutionRuntime, RuntimeConfigError, type ExecutionRuntime } from "../runtime";
import { getStore } from "../store";
import {
  asExecutionStore,
  StoreError,
  type CommandContext,
  type DomainEventRecord,
  type ExecutionStore,
} from "../store/types";
import { acceptanceDecisionSchema, uuidSchema } from "../validation/schemas";
import {
  recordAcceptanceDecision,
  runDeterministicVerification,
  runDueDiligenceExecution,
  VERIFICATION_NOTE,
} from "../execution/orchestrator";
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
import type { CommandHttpResult } from "./idempotency";
import { runIdempotent } from "./idempotency";
import { resolveDocumentStorage, type DocumentStorage } from "../storage";
import {
  runSupportAssessment,
  SupportAssessmentOutputError,
  SUPPORT_ASSESSMENT_NOTE,
} from "../execution/support-assessment";

/** Storage for verification-time re-hashing; null when storage is not configured (check reports it). */
function verificationStorage(): DocumentStorage | null {
  try {
    return resolveDocumentStorage();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Route-specific constants and request schemas
// ---------------------------------------------------------------------------

export const EXECUTION_STORE_NOT_IMPLEMENTED = "EXECUTION_STORE_NOT_IMPLEMENTED";
export const VERIFICATION_RUN_CAPABILITY = "verification.run";
export const ACCEPTANCE_DECIDE_CAPABILITY = "acceptance.decide";

/** POST bodies for these commands carry no client-supplied domain fields (doc 03 §4). */
const emptyCommandBodySchema = zod.object({}).strict();
/** POST .../executions accepts an optional runtime_id (default: SPACECOORD_RUNTIME, else fireworks-nexus). */
const executionStartBodySchema = zod
  .object({ runtime_id: zod.string().trim().min(1).max(64).optional() })
  .strict();

const acceptanceRequestBodySchema = zod
  .object({
    decision: acceptanceDecisionSchema,
    reason: zod.string().trim().min(1).max(4000),
    verification_run_id: uuidSchema.optional(),
  })
  .strict();

/** Injectable dependencies so integration tests use a mock transport + test store. */
export interface ExecutionRouteDeps {
  store?: ExecutionStore;
  client?: FireworksClient;
  /** Runtime adapter used for this request (tests inject one; production resolves from env). */
  runtime?: ExecutionRuntime;
  principal?: SessionPrincipal;
}

function toExecutionErrorHttpResult(
  error: unknown,
  requestId: string,
): CommandHttpResult {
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
  if (error instanceof SupportAssessmentOutputError) {
    return {
      status: 502,
      body: {
        error: { code: error.code, message: error.message },
        request_id: requestId,
      },
    };
  }
  // Log the message only (never the request body, headers or credentials).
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

async function readOptionalJsonBody(
  request: Request,
): Promise<
  { ok: true; value: unknown } | { ok: false; code: "INVALID_JSON"; message: string }
> {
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

/** The primary event of a multi-event command envelope: the last one recorded. */
function primaryEvent(events: DomainEventRecord[]):
  | { event_id: string; event_seq: number; event_type: string }
  | undefined {
  const last = events[events.length - 1];
  return last === undefined ? undefined : eventSummaries([last])[0];
}

interface CommandStart<TParsed> {
  requestId: string;
  idempotencyKey: string;
  principal: SessionPrincipal;
  parsed: TParsed;
  ctx: CommandContext;
}

/**
 * Shared command preamble: request id, path params, idempotency key, session, capability and
 * strict body validation. Returns an error Response on the first failure.
 */
async function startCommand(
  request: Request,
  input: {
    operation: string;
    capability: string;
    pathParams: Record<string, string>;
    schema: z.ZodType<unknown, z.ZodTypeDef, unknown>;
    principalOverride?: SessionPrincipal;
  },
): Promise<{ ok: true; value: CommandStart<unknown> } | { ok: false; response: Response }> {
  const requestId = getRequestId(request);

  for (const [name, value] of Object.entries(input.pathParams)) {
    if (!isUuid(value)) {
      return {
        ok: false,
        response: errorResponse(
          400,
          ERROR_CODES.INVALID_PATH_PARAM,
          `${name} must be a UUID.`,
          requestId,
        ),
      };
    }
  }

  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey.ok) {
    return {
      ok: false,
      response: errorResponse(400, idempotencyKey.code, idempotencyKey.message, requestId),
    };
  }

  const principal = input.principalOverride ?? (await getSessionPrincipal(request));
  if (!principal) {
    return {
      ok: false,
      response: errorResponse(
        401,
        ERROR_CODES.UNAUTHENTICATED,
        "A valid session is required.",
        requestId,
      ),
    };
  }
  if (!principalHasCapability(principal, input.capability)) {
    return {
      ok: false,
      response: errorResponse(
        403,
        ERROR_CODES.FORBIDDEN,
        "The caller is not authorized to perform this operation.",
        requestId,
        { operation: input.capability },
      ),
    };
  }

  const body = await readOptionalJsonBody(request);
  if (!body.ok) {
    return {
      ok: false,
      response: errorResponse(400, body.code, body.message, requestId),
    };
  }
  const parsed = input.schema.safeParse(body.value);
  if (!parsed.success) {
    return {
      ok: false,
      response: errorResponse(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "Request body failed schema validation.",
        requestId,
        { issues: formatZodIssues(parsed.error) },
      ),
    };
  }

  // The request hash covers the PATH as well as the body: two executions of different tasks
  // are different commands even though their bodies are both empty.
  const requestHash = hashRequest(input.operation, {
    path: input.pathParams,
    body: parsed.data,
  });

  return {
    ok: true,
    value: {
      requestId,
      idempotencyKey: idempotencyKey.key,
      principal,
      parsed: parsed.data,
      ctx: {
        principalId: principal.principalId,
        organizationId: principal.organizationId,
        simulated: principal.simulated,
        idempotencyKey: idempotencyKey.key,
        traceId: crypto.randomUUID(),
      },
    },
  };
}

function resolveStore(
  deps: ExecutionRouteDeps,
  requestId: string,
): { ok: true; store: ExecutionStore } | { ok: false; response: Response } {
  const store = deps.store ?? asExecutionStore(getStore());
  if (!store) {
    return {
      ok: false,
      response: errorResponse(
        501,
        EXECUTION_STORE_NOT_IMPLEMENTED,
        "The configured store backend does not implement the execution surface (ExecutionStore) yet. The mock store models goals, spaces and documents only; the Postgres live store implements executions.",
        requestId,
        { store_kind: getStore().kind },
      ),
    };
  }
  return { ok: true, store };
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks/{taskId}/executions
// ---------------------------------------------------------------------------

export async function startExecutionHandler(
  request: Request,
  goalId: string,
  sourceSpaceId: string,
  taskId: string,
  deps: ExecutionRouteDeps = {},
): Promise<Response> {
  const started = await startCommand(request, {
    operation: "task.execute",
    capability: "task.execute",
    pathParams: { goalId, sourceSpaceId, taskId },
    schema: executionStartBodySchema,
    principalOverride: deps.principal,
  });
  if (!started.ok) return started.response;
  const { requestId, idempotencyKey, principal, ctx } = started.value;

  const storeResult = resolveStore(deps, requestId);
  if (!storeResult.ok) return storeResult.response;

  // Runtime adapter: the request may name one (runtime_id), else SPACECOORD_RUNTIME, else
  // fireworks-nexus. The adapter carries the OpenAI-compatible client (60 s total budget,
  // 45 s per request, ≤3 attempts by default) plus the runtime identity recorded on the row.
  let runtime: ExecutionRuntime;
  try {
    runtime =
      deps.runtime ??
      resolveExecutionRuntime(process.env, (started.value.parsed as { runtime_id?: string }).runtime_id);
  } catch (error) {
    if (error instanceof RuntimeConfigError) {
      return errorResponse(error.httpStatus, error.code, error.message, requestId, error.details);
    }
    throw error;
  }
  const client: FireworksClient = deps.client ?? runtime;

  const outcome = await runIdempotent(
    {
      principalId: principal.principalId,
      operation: "task.execute",
      key: idempotencyKey,
      requestHash: hashRequest("task.execute", {
        path: { goalId, sourceSpaceId, taskId },
        body: started.value.parsed,
      }),
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const result = await runDueDiligenceExecution({
          store: storeResult.store,
          client,
          runtime,
          goalId,
          sourceSpaceId,
          taskId,
          ctx,
        });
        if (result.kind === "completed") {
          return {
            status: 201,
            body: {
              data: {
                execution: result.execution,
                artifact_version: result.artifact_version,
                evidence_ids: result.evidence.map((row) => row.id),
                execution_mode: result.execution.execution_mode,
                provider: result.execution.provider,
                simulated: result.execution.simulated,
              },
              events: eventSummaries(result.events),
              event: primaryEvent(result.events),
              request_id: requestId,
            },
          };
        }
        // Provider/output failure: the execution record persists status=failed with the error
        // class. 200 (not 5xx) so the idempotent command is consumable and replay-safe.
        return {
          status: 200,
          body: {
            data: {
              execution: result.execution,
              artifact_version: null,
              evidence_ids: [],
              execution_mode: result.execution.execution_mode,
              provider: result.execution.provider,
              error: result.error,
              simulated: result.execution.simulated,
            },
            events: eventSummaries(result.events),
            event: primaryEvent(result.events),
            request_id: requestId,
          },
        };
      } catch (error) {
        return toExecutionErrorHttpResult(error, requestId);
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

// ---------------------------------------------------------------------------
// POST /api/v1/artifact-versions/{versionId}/verification-runs
// ---------------------------------------------------------------------------

export async function runVerificationHandler(
  request: Request,
  versionId: string,
  deps: ExecutionRouteDeps = {},
): Promise<Response> {
  const started = await startCommand(request, {
    operation: "verification.run",
    capability: VERIFICATION_RUN_CAPABILITY,
    pathParams: { versionId },
    schema: emptyCommandBodySchema,
    principalOverride: deps.principal,
  });
  if (!started.ok) return started.response;
  const { requestId, idempotencyKey, principal, ctx } = started.value;

  const storeResult = resolveStore(deps, requestId);
  if (!storeResult.ok) return storeResult.response;

  const outcome = await runIdempotent(
    {
      principalId: principal.principalId,
      operation: "verification.run",
      key: idempotencyKey,
      requestHash: hashRequest("verification.run", {
        path: { versionId },
        body: started.value.parsed,
      }),
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const result = await runDeterministicVerification({
          store: storeResult.store,
          artifactVersionId: versionId,
          ctx,
          storage: verificationStorage(),
        });
        return {
          status: 201,
          body: {
            data: {
              verification_run: result.verification_run,
              result: result.result,
              findings: result.verification_run.findings,
              completeness: result.evaluation.completeness,
              // Coverage vs validation vs acceptance are distinct levels
              // (docs/product-definitions.md §6): this route records the first two only.
              sets_acceptance: false,
              note: VERIFICATION_NOTE,
              simulated: result.verification_run.simulated,
            },
            events: eventSummaries(result.events),
            event: eventSummaries(result.events)[0],
            request_id: requestId,
          },
        };
      } catch (error) {
        return toExecutionErrorHttpResult(error, requestId);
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

// ---------------------------------------------------------------------------
// POST /api/v1/artifact-versions/{versionId}/support-assessments
// Advisory, model-assisted: does each quoted passage support its criterion? Recorded in
// advisory_assessments, never in verification_runs; never changes verification; never accepts.
// ---------------------------------------------------------------------------

export async function runSupportAssessmentHandler(
  request: Request,
  versionId: string,
  deps: ExecutionRouteDeps = {},
): Promise<Response> {
  const started = await startCommand(request, {
    operation: "support_assessment.run",
    capability: VERIFICATION_RUN_CAPABILITY,
    pathParams: { versionId },
    schema: emptyCommandBodySchema,
    principalOverride: deps.principal,
  });
  if (!started.ok) return started.response;
  const { requestId, idempotencyKey, principal, ctx } = started.value;

  const storeResult = resolveStore(deps, requestId);
  if (!storeResult.ok) return storeResult.response;

  let runtime: ExecutionRuntime;
  try {
    runtime = deps.runtime ?? resolveExecutionRuntime(process.env);
  } catch (error) {
    if (error instanceof RuntimeConfigError) {
      return errorResponse(error.httpStatus, error.code, error.message, requestId, error.details);
    }
    throw error;
  }
  const client: FireworksClient = deps.client ?? runtime;

  const outcome = await runIdempotent(
    {
      principalId: principal.principalId,
      operation: "support_assessment.run",
      key: idempotencyKey,
      requestHash: hashRequest("support_assessment.run", {
        path: { versionId },
        body: started.value.parsed,
      }),
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const result = await runSupportAssessment({
          store: storeResult.store,
          client,
          runtime,
          artifactVersionId: versionId,
          ctx,
        });
        return {
          status: 201,
          body: {
            data: {
              assessment: result.assessment,
              advisory: true,
              sets_acceptance: false,
              note: result.note,
            },
            events: eventSummaries([]),
            request_id: requestId,
          },
        };
      } catch (error) {
        return toExecutionErrorHttpResult(error, requestId);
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

// ---------------------------------------------------------------------------
// POST /api/v1/artifact-versions/{versionId}/acceptance
// ---------------------------------------------------------------------------

export async function recordAcceptanceHandler(
  request: Request,
  versionId: string,
  deps: ExecutionRouteDeps = {},
): Promise<Response> {
  const started = await startCommand(request, {
    operation: "acceptance.decide",
    capability: ACCEPTANCE_DECIDE_CAPABILITY,
    pathParams: { versionId },
    schema: acceptanceRequestBodySchema,
    principalOverride: deps.principal,
  });
  if (!started.ok) return started.response;
  const { requestId, idempotencyKey, principal, ctx } = started.value;

  // The route enforces the reviewer's principal type BEFORE the database trigger can reject
  // the insert: agent principals can never record an acceptance decision (migration 001
  // acceptance_decision_guard; "Model cannot accept itself"). Human and system policy
  // principals are allowed, mirroring the trigger exactly.
  if (principal.principalType === "agent") {
    return errorResponse(
      403,
      "ACCEPTANCE_REVIEWER_NOT_HUMAN",
      "Agent principals cannot record acceptance decisions. Acceptance is human-owned; an agent may propose findings but never accept them.",
      requestId,
      { principal_type: principal.principalType, operation: ACCEPTANCE_DECIDE_CAPABILITY },
    );
  }

  const storeResult = resolveStore(deps, requestId);
  if (!storeResult.ok) return storeResult.response;

  const parsedBody = started.value.parsed as {
    decision: "accepted" | "revision_requested" | "rejected";
    reason: string;
    verification_run_id?: string;
  };

  const outcome = await runIdempotent(
    {
      principalId: principal.principalId,
      operation: "acceptance.decide",
      key: idempotencyKey,
      requestHash: hashRequest("acceptance.decide", {
        path: { versionId },
        body: parsedBody,
      }),
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const result = await recordAcceptanceDecision({
          store: storeResult.store,
          artifactVersionId: versionId,
          decision: parsedBody.decision,
          reason: parsedBody.reason,
          verificationRunId: parsedBody.verification_run_id,
          ctx,
        });
        return {
          status: 201,
          body: {
            data: {
              acceptance_decision: result.acceptance,
              artifact_version: result.artifact_version,
              reviewer: {
                principal_id: principal.principalId,
                principal_type: principal.principalType,
              },
              simulated: result.acceptance.simulated,
            },
            events: eventSummaries(result.events),
            event: eventSummaries(result.events)[0],
            request_id: requestId,
          },
        };
      } catch (error) {
        return toExecutionErrorHttpResult(error, requestId);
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
