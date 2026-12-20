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
import { getSessionPrincipal, principalHasCapability, type SessionPrincipal } from "../auth";
import { getConfig } from "../config";
import { listExecutionRuntimes } from "../runtime";
import { getStore } from "../store";
import { StoreError } from "../store/types";
import { asMembershipStore } from "../store/types";
import type { CommandContext, CommandResult, MembershipGrantInput, MembershipRecord } from "../store/types";
import {
  artifactSubmitSchema,
  coordinationAcknowledgeSchema,
  coordinationDeclineSchema,
  coordinationRequestCreateSchema,
  coordinationRespondSchema,
  dependencyCreateSchema,
  dossierAssembleSchema,
  eventsQuerySchema,
  goalCreateSchema,
  mandateCreateSchema,
  membershipGrantSchema,
  membershipRevokeSchema,
  agentCreateSchema,
  sourceSpaceCreateSchema,
  taskCreateSchema,
  taskTransitionSchema,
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

/** Error code for non-POST requests on a command route (405). Shared error body shape. */
export const METHOD_NOT_ALLOWED = "METHOD_NOT_ALLOWED";

interface CommandSpec<TInput> {
  operation: string;
  capability: string;
  schema: z.ZodType<TInput, z.ZodTypeDef, unknown>;
  /**
   * Path params bound by the route wrapper. Included in the idempotency request hash so the
   * same Idempotency-Key aimed at a different object is a different command (doc 03 §7) —
   * essential for empty-body commands like acknowledge/submit.
   */
  pathParams?: Record<string, string>;
  execute: (input: TInput, ctx: CommandContext) => Promise<CommandResult<unknown>>;
}

async function handleCommand<TInput>(
  request: Request,
  spec: CommandSpec<TInput>,
): Promise<Response> {
  const requestId = getRequestId(request);

  // Command routes are POST-only. Next.js answers 405 at the route-file level for methods
  // that are not exported; this guard gives the same answer when the handler is called
  // directly (tests, server components) and keeps the method contract in one place.
  if (request.method !== "POST") {
    return errorResponse(
      405,
      METHOD_NOT_ALLOWED,
      `Method ${request.method} is not allowed. This endpoint accepts POST only.`,
      requestId,
      { allowed_methods: ["POST"] },
    );
  }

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
  // Path params (when the command is bound to one) are part of the hashed request, so a key
  // replay against a different object is a conflict rather than a false replay (doc 03 §7).
  const requestHash = spec.pathParams
    ? hashRequest(spec.operation, { path: spec.pathParams, body: input })
    : hashRequest(spec.operation, input);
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
  /**
   * `principal` is the authenticated caller for session-gated reads (null only when the
   * query is `publicRead` and the caller is anonymous). Tenant-scoped reads pass
   * `principal.organizationId` to the store so another organization's ids answer 404.
   */
  execute: (input: TInput, principal: SessionPrincipal | null) => Promise<unknown | null>;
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
    const result = await spec.execute(parsed.value, principal);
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

type PathParamCheck =
  | { ok: true; value: string }
  | { ok: false; status: number; code: string; message: string };

function parseUuidParam(name: string, value: string): PathParamCheck {
  if (!isUuid(value)) {
    return {
      ok: false,
      status: 400,
      code: ERROR_CODES.INVALID_PATH_PARAM,
      message: `${name} must be a UUID.`,
    };
  }
  return { ok: true, value };
}

function parseGoalIdParam(goalId: string): PathParamCheck {
  return parseUuidParam("goalId", goalId);
}

/**
 * Validates every route param as a UUID and returns the 400 INVALID_PATH_PARAM response for
 * the first malformed one, or null when all params are valid. Mirrors how
 * createSourceSpaceHandler pre-checks goalId before delegating to handleCommand.
 */
function invalidUuidParams(request: Request, params: Record<string, string>): Response | null {
  for (const [name, value] of Object.entries(params)) {
    const check = parseUuidParam(name, value);
    if (!check.ok) {
      return errorResponse(check.status, check.code, check.message, getRequestId(request));
    }
  }
  return null;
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
    execute: async (id, principal) => getStore().getGoal(id, principal?.organizationId),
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
// POST /api/v1/goals/{goalId}/agents
// ---------------------------------------------------------------------------

/**
 * Creates an agent principal in the caller's organization so a self-serve owner can issue a
 * mandate to it without knowing any principal id up front. The row is org-scoped; the command
 * is goal-scoped only so the domain event carries a goal_id.
 */
export async function createAgentHandler(request: Request, goalId: string): Promise<Response> {
  const param = parseGoalIdParam(goalId);
  if (!param.ok) {
    return errorResponse(param.status, param.code, param.message, getRequestId(request));
  }
  return handleCommand(request, {
    operation: "agent.create",
    capability: "agent.create",
    schema: agentCreateSchema,
    execute: (input, ctx) => getStore().createAgentPrincipal(param.value, input, ctx),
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
// GET /api/v1/goals/{goalId}/performance — who did what on this goal and how it turned out.
// Public read, same contract as the Space View: rows only, rates over stated denominators.
// ---------------------------------------------------------------------------

export async function getGoalPerformanceHandler(request: Request, goalId: string): Promise<Response> {
  return handleQuery(request, {
    capability: "space_view.read",
    publicRead: true,
    notFoundCode: "GOAL_NOT_FOUND",
    parse: () => parseGoalIdParam(goalId),
    execute: async (id) => {
      const performance = await getStore().getGoalPerformance(id);
      return performance as unknown as Record<string, unknown> | null;
    },
  });
}

// ---------------------------------------------------------------------------
// GET /api/v1/artifact-versions/{versionId}/support-assessments — advisory assessments, newest
// first. Public read, same contract as verification runs: advisory, never acceptance.
// ---------------------------------------------------------------------------

export async function listSupportAssessmentsHandler(
  request: Request,
  versionId: string,
): Promise<Response> {
  return handleQuery(request, {
    capability: "space_view.read",
    publicRead: true,
    notFoundCode: "ARTIFACT_VERSION_NOT_FOUND",
    parse: () => parseUuidParam("versionId", versionId),
    execute: async (id) => {
      const assessments = await getStore().listAdvisoryAssessments(id);
      if (assessments === null) return null;
      return {
        artifact_version_id: id,
        assessments,
        advisory: true,
        sets_acceptance: false,
        note:
          "Advisory only: model-assisted support judgements recorded separately from verification. They never change the deterministic verification result and never set acceptance.",
      } as unknown as Record<string, unknown>;
    },
  });
}

// ---------------------------------------------------------------------------
// GET /api/v1/runtimes — execution runtime adapters this deployment knows about.
// Secret-free: ids, providers, labels, models, configured flags. Never a base URL key.
// ---------------------------------------------------------------------------

export async function listRuntimesHandler(request: Request): Promise<Response> {
  const requestId = getRequestId(request);
  return jsonResponse(listExecutionRuntimes(process.env), 200, requestId);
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

// ---------------------------------------------------------------------------
// P0 completion commands (doc 03 §3–§4, doc 05 §8, doc 07 §6–§7). All POST-only, all
// strict-schema, all idempotency-keyed; path params are validated as UUIDs first (400
// INVALID_PATH_PARAM) and included in the idempotency request hash.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks
// ---------------------------------------------------------------------------

export async function createTaskHandler(
  request: Request,
  goalId: string,
  sourceSpaceId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { goalId, sourceSpaceId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "task.create",
    capability: "task.create",
    schema: taskCreateSchema,
    pathParams: { goalId, sourceSpaceId },
    execute: (input, ctx) => getStore().createTask(goalId, sourceSpaceId, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/dependencies
// ---------------------------------------------------------------------------

export async function createDependencyHandler(request: Request, goalId: string): Promise<Response> {
  const invalid = invalidUuidParams(request, { goalId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "dependency.create",
    capability: "dependency.create",
    schema: dependencyCreateSchema,
    pathParams: { goalId },
    execute: (input, ctx) => getStore().createDependency(goalId, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/mandates
// ---------------------------------------------------------------------------

export async function createMandateHandler(
  request: Request,
  goalId: string,
  sourceSpaceId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { goalId, sourceSpaceId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "mandate.issue",
    capability: "mandate.issue",
    schema: mandateCreateSchema,
    pathParams: { goalId, sourceSpaceId },
    execute: (input, ctx) => getStore().createMandate(goalId, sourceSpaceId, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/coordination-requests/{requestId}/acknowledge
// ---------------------------------------------------------------------------

export async function acknowledgeCoordinationRequestHandler(
  request: Request,
  requestId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { requestId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "coordination.acknowledge",
    capability: "coordination.respond",
    schema: coordinationAcknowledgeSchema,
    pathParams: { requestId },
    execute: (_input, ctx) => getStore().acknowledgeCoordinationRequest(requestId, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/coordination-requests/{requestId}/respond
// ---------------------------------------------------------------------------

export async function respondCoordinationRequestHandler(
  request: Request,
  requestId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { requestId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "coordination.respond",
    capability: "coordination.respond",
    schema: coordinationRespondSchema,
    pathParams: { requestId },
    execute: (input, ctx) => getStore().respondToCoordinationRequest(requestId, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/coordination-requests/{requestId}/decline
// ---------------------------------------------------------------------------

export async function declineCoordinationRequestHandler(
  request: Request,
  requestId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { requestId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "coordination.decline",
    capability: "coordination.respond",
    schema: coordinationDeclineSchema,
    pathParams: { requestId },
    execute: (input, ctx) => getStore().declineCoordinationRequest(requestId, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/artifact-versions/{versionId}/submit
// ---------------------------------------------------------------------------

export async function submitArtifactVersionHandler(
  request: Request,
  versionId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { versionId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "artifact.submit",
    capability: "artifact.submit",
    schema: artifactSubmitSchema,
    pathParams: { versionId },
    execute: (_input, ctx) => getStore().submitArtifactVersion(versionId, ctx),
  });
}

// ---------------------------------------------------------------------------
// Gap-closing commands and reads (2026-12-18): task state machine + decision
// dossier export (doc 02 §6, doc 10 §3F).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// POST /api/v1/tasks/{taskId}/transition
// ---------------------------------------------------------------------------

export async function transitionTaskHandler(
  request: Request,
  taskId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { taskId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "task.transition",
    capability: "task.transition",
    schema: taskTransitionSchema,
    pathParams: { taskId },
    execute: (input, ctx) => getStore().transitionTask(taskId, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/dossier
// ---------------------------------------------------------------------------

export async function assembleDecisionDossierHandler(
  request: Request,
  goalId: string,
): Promise<Response> {
  const invalid = invalidUuidParams(request, { goalId });
  if (invalid) return invalid;
  return handleCommand(request, {
    operation: "dossier.assemble",
    capability: "dossier.assemble",
    schema: dossierAssembleSchema,
    pathParams: { goalId },
    execute: (input, ctx) => getStore().assembleDecisionDossier(goalId, input, ctx),
  });
}

// ---------------------------------------------------------------------------
// GET /api/v1/goals/{goalId}/dossier — public read (like Space View): anonymous callers
// may inspect the assembled dossier; the goal must exist and a dossier must have been
// assembled, otherwise 404 with the specific code (GOAL_NOT_FOUND / DOSSIER_NOT_FOUND).
// ---------------------------------------------------------------------------

export async function getDecisionDossierHandler(
  request: Request,
  goalId: string,
): Promise<Response> {
  const requestId = getRequestId(request);

  const principal = await getSessionPrincipal(request);
  if (principal && !principalHasCapability(principal, "dossier.read")) {
    return errorResponse(
      403,
      ERROR_CODES.FORBIDDEN,
      "The caller is not authorized to perform this operation.",
      requestId,
      { operation: "dossier.read" },
    );
  }

  const param = parseGoalIdParam(goalId);
  if (!param.ok) {
    return errorResponse(param.status, param.code, param.message, requestId);
  }

  try {
    const goal = await getStore().getGoal(param.value);
    if (!goal) {
      return errorResponse(
        404,
        "GOAL_NOT_FOUND",
        "Resource not found or not visible.",
        requestId,
      );
    }
    const dossier = await getStore().getDecisionDossier(param.value);
    if (!dossier) {
      return errorResponse(
        404,
        "DOSSIER_NOT_FOUND",
        "No decision dossier has been assembled for this goal yet.",
        requestId,
      );
    }
    return jsonResponse({ data: dossier, request_id: requestId }, 200, requestId);
  } catch (error) {
    const mapped = toErrorHttpResult(error, requestId);
    return jsonResponse(mapped.body, mapped.status, requestId);
  }
}

// ---------------------------------------------------------------------------
// Membership management: POST /goals/{goalId}/memberships,
// POST /memberships/{membershipId}/revoke, GET /goals/{goalId}/memberships
// ---------------------------------------------------------------------------

function membershipStoreOr501() {
  const membershipStore = asMembershipStore(getStore());
  if (membershipStore === null) {
    throw new StoreError(
      "BACKEND_NOT_CONFIGURED",
      "The configured store backend does not implement membership management (MembershipStore); this route needs the Postgres live store.",
      501,
      { store_kind: getStore().kind },
    );
  }
  return membershipStore;
}

/** POST /api/v1/goals/{goalId}/memberships — grant a goal-wide or Source-Space-scoped role. */
export async function grantMembershipHandler(request: Request, goalId: string): Promise<Response> {
  const param = parseGoalIdParam(goalId);
  if (!param.ok) {
    return errorResponse(param.status, param.code, param.message, getRequestId(request));
  }
  return handleCommand(request, {
    operation: "member.grant",
    capability: "member.grant",
    schema: membershipGrantSchema,
    execute: (input, ctx) => {
      const membershipStore = membershipStoreOr501();
      const grant: MembershipGrantInput = {
        email: input.email,
        role: input.role,
        source_space_id: input.source_space_id ?? null,
      };
      return membershipStore.grantMembership(param.value, grant, ctx) as Promise<CommandResult<unknown>>;
    },
  });
}

/** POST /api/v1/memberships/{membershipId}/revoke — revoke a membership (scope-checked). */
export async function revokeMembershipHandler(request: Request, membershipId: string): Promise<Response> {
  const param = parseUuidParam("membershipId", membershipId);
  if (!param.ok) {
    return errorResponse(param.status, param.code, param.message, getRequestId(request));
  }
  return handleCommand(request, {
    operation: "member.revoke",
    capability: "member.revoke",
    schema: membershipRevokeSchema,
    execute: (_input, ctx) => {
      const membershipStore = membershipStoreOr501();
      return membershipStore.revokeMembership(param.value, ctx) as Promise<CommandResult<unknown>>;
    },
  });
}

/** GET /api/v1/goals/{goalId}/memberships — the Goal Space roster (tenant-scoped read). */
export async function listMembershipsHandler(request: Request, goalId: string): Promise<Response> {
  return handleQuery(request, {
    capability: "goal.read",
    notFoundCode: "GOAL_NOT_FOUND",
    parse: () => parseGoalIdParam(goalId),
    execute: async (id: string, principal) => {
      const membershipStore = membershipStoreOr501();
      const memberships: MembershipRecord[] = await membershipStore.listMemberships(
        id,
        principal?.organizationId,
      );
      return { memberships };
    },
  });
}
