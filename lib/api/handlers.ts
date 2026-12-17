/**
 * Route handler implementations for /api/v1. The files under app/api/** are thin wrappers that
 * bind Next.js route params to these functions, so the semantics live in one testable place.
 *
 * Status semantics (docs/implementation/03-api-and-command-contract.md §5):
 *   400 malformed request / missing or invalid Idempotency-Key / invalid path or query param
 *   401 no valid session
 *   403 authenticated but unauthorized
 *   404 object does not exist or is not visible
 *   409 idempotency key reused with a different body / state conflict
 *   422 valid JSON but schema or domain validation failed
 *   503 live backend not configured (scaffold)
 *   500 unexpected error, no internal detail leaked
 */

import type { z } from "zod";
import { getSessionPrincipal, principalHasCapability } from "../auth";
import { getConfig } from "../config";
import { getStore } from "../store";
import { StoreError } from "../store/types";
import type { CommandContext, CommandResult } from "../store/types";
import {
  coordinationRequestCreateSchema,
  eventsQuerySchema,
  goalCreateSchema,
  sourceSpaceCreateSchema,
} from "../validation/schemas";
import {
  ERROR_CODES,
  errorResponse,
  formatZodIssues,
  getRequestId,
  hashRequest,
  isUuid,
  jsonResponse,
  readIdempotencyKey,
  readJsonBody,
} from "./http";
import type { CommandHttpResult } from "./idempotency";
import { runIdempotent } from "./idempotency";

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

interface CommandSpec<TInput> {
  operation: string;
  capability: string;
  schema: z.ZodType<TInput, z.ZodTypeDef, unknown>;
  execute: (input: TInput, ctx: CommandContext) => Promise<CommandResult<unknown>>;
}

async function handleCommand<TInput>(
  request: Request,
  spec: CommandSpec<TInput>,
): Promise<Response> {
  const requestId = getRequestId(request);

  const idempotencyKey = readIdempotencyKey(request);
  if (!idempotencyKey.ok) {
    return errorResponse(400, idempotencyKey.code, idempotencyKey.message, requestId);
  }

  const principal = await getSessionPrincipal(request);
  if (!principal) {
    return errorResponse(
      401,
      ERROR_CODES.UNAUTHENTICATED,
      "A valid session is required.",
      requestId,
    );
  }
  if (!principalHasCapability(principal, spec.capability)) {
    return errorResponse(
      403,
      ERROR_CODES.FORBIDDEN,
      "The caller is not authorized to perform this operation.",
      requestId,
      { operation: spec.capability },
    );
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return errorResponse(400, body.code, body.message, requestId);
  }

  const parsed = spec.schema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      "Request body failed schema validation.",
      requestId,
      { issues: formatZodIssues(parsed.error) },
    );
  }

  const input = parsed.data;
  const requestHash = hashRequest(spec.operation, input);
  const ctx: CommandContext = {
    principalId: principal.principalId,
    organizationId: principal.organizationId,
    simulated: principal.simulated,
    idempotencyKey: idempotencyKey.key,
    traceId: crypto.randomUUID(),
  };

  const outcome = await runIdempotent(
    {
      principalId: principal.principalId,
      operation: spec.operation,
      key: idempotencyKey.key,
      requestHash,
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const result = await spec.execute(input, ctx);
        return {
          status: 201,
          body: {
            data: result.data as unknown as Record<string, unknown>,
            event: { event_id: result.event.event_id, event_seq: result.event.event_seq },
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

interface QuerySpec<TInput> {
  capability: string;
  /**
   * Public read-only projection endpoints (Space View, events catch-up) are readable
   * anonymously by design: value before identity (doc 18 §7). Writes stay session-gated.
   */
  publicRead?: boolean;
  notFoundCode: string;
  parse: (
    url: URL,
  ) =>
    | { ok: true; value: TInput }
    | {
        ok: false;
        status: number;
        code: string;
        message: string;
        details?: Record<string, unknown>;
      };
  execute: (input: TInput) => Promise<unknown | null>;
}

async function handleQuery<TInput>(request: Request, spec: QuerySpec<TInput>): Promise<Response> {
  const requestId = getRequestId(request);

  const principal = await getSessionPrincipal(request);
  if (!principal && !spec.publicRead) {
    return errorResponse(
      401,
      ERROR_CODES.UNAUTHENTICATED,
      "A valid session is required.",
      requestId,
    );
  }
  if (principal && !principalHasCapability(principal, spec.capability)) {
    return errorResponse(
      403,
      ERROR_CODES.FORBIDDEN,
      "The caller is not authorized to perform this operation.",
      requestId,
      { operation: spec.capability },
    );
  }

  const parsed = spec.parse(new URL(request.url));
  if (!parsed.ok) {
    return errorResponse(parsed.status, parsed.code, parsed.message, requestId, parsed.details);
  }

  try {
    const result = await spec.execute(parsed.value);
    if (result === null) {
      return errorResponse(
        404,
        spec.notFoundCode,
        "Resource not found or not visible.",
        requestId,
      );
    }
    return jsonResponse(result, 200, requestId);
  } catch (error) {
    const mapped = toErrorHttpResult(error, requestId);
    return jsonResponse(mapped.body, mapped.status, requestId);
  }
}

function parseGoalIdParam(goalId: string): { ok: true; value: string } | { ok: false; status: number; code: string; message: string } {
  if (!isUuid(goalId)) {
    return {
      ok: false,
      status: 400,
      code: ERROR_CODES.INVALID_PATH_PARAM,
      message: "goalId must be a UUID.",
    };
  }
  return { ok: true, value: goalId };
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals
// ---------------------------------------------------------------------------

export async function createGoalHandler(request: Request): Promise<Response> {
  return handleCommand(request, {
    operation: "goal.create",
    capability: "goal.create",
    schema: goalCreateSchema,
    execute: (input, ctx) => getStore().createGoal(input, ctx),
  });
}

// ---------------------------------------------------------------------------
// GET /api/v1/goals/{goalId}
// ---------------------------------------------------------------------------

export async function getGoalHandler(request: Request, goalId: string): Promise<Response> {
  return handleQuery(request, {
    capability: "goal.read",
    notFoundCode: "GOAL_NOT_FOUND",
    parse: () => parseGoalIdParam(goalId),
    execute: async (id) => getStore().getGoal(id),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/source-spaces
// ---------------------------------------------------------------------------

export async function createSourceSpaceHandler(request: Request, goalId: string): Promise<Response> {
  const param = parseGoalIdParam(goalId);
  if (!param.ok) {
    return errorResponse(param.status, param.code, param.message, getRequestId(request));
  }
  return handleCommand(request, {
    operation: "space.create",
    capability: "space.create",
    schema: sourceSpaceCreateSchema,
    execute: (input, ctx) => getStore().createSourceSpace(param.value, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/coordination-requests
// ---------------------------------------------------------------------------

export async function createCoordinationRequestHandler(request: Request): Promise<Response> {
  return handleCommand(request, {
    operation: "coordination.create",
    capability: "coordination.create",
    schema: coordinationRequestCreateSchema,
    execute: (input, ctx) => getStore().createCoordinationRequest(input, ctx),
  });
}

// ---------------------------------------------------------------------------
// GET /api/v1/goals/{goalId}/events?after=&limit=
// ---------------------------------------------------------------------------

export async function listEventsHandler(request: Request, goalId: string): Promise<Response> {
  return handleQuery(request, {
    capability: "event.read",
    publicRead: true,
    notFoundCode: "GOAL_NOT_FOUND",
    parse: (url) => {
      const param = parseGoalIdParam(goalId);
      if (!param.ok) return param;
      const raw: Record<string, string> = {};
      for (const key of ["after", "limit"]) {
        const value = url.searchParams.get(key);
        if (value !== null) raw[key] = value;
      }
      const parsed = eventsQuerySchema.safeParse(raw);
      if (!parsed.success) {
        return {
          ok: false,
          status: 400,
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "Query parameters are invalid.",
          details: { issues: formatZodIssues(parsed.error) },
        };
      }
      return { ok: true, value: { goalId: param.value, ...parsed.data } };
    },
    execute: async ({ goalId: id, after, limit }) => {
      const page = await getStore().listEvents(id, after, limit);
      return page as unknown as Record<string, unknown>;
    },
  });
}

// ---------------------------------------------------------------------------
// GET /api/v1/goals/{goalId}/space-view
// ---------------------------------------------------------------------------

export async function getSpaceViewHandler(request: Request, goalId: string): Promise<Response> {
  return handleQuery(request, {
    capability: "space_view.read",
    publicRead: true,
    notFoundCode: "GOAL_NOT_FOUND",
    parse: () => parseGoalIdParam(goalId),
    execute: async (id) => {
      const projection = await getStore().getSpaceView(id);
      return projection as unknown as Record<string, unknown> | null;
    },
  });
}

// ---------------------------------------------------------------------------
// GET /api/health — app process/build status only; no secret values (doc 11 §5)
// ---------------------------------------------------------------------------

export async function healthHandler(request: Request): Promise<Response> {
  const requestId = getRequestId(request);
  const config = getConfig();
  return jsonResponse(
    {
      status: "ok",
      mode: config.mode,
      mock_mode: config.isMock,
      banner: config.banner,
      live_backend_ready: config.liveBackendReady,
      store: getStore().kind,
      time: new Date().toISOString(),
      request_id: requestId,
    },
    200,
    requestId,
  );
}
