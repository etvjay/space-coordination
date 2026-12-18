import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acknowledgeCoordinationRequestHandler,
  createDependencyHandler,
  createGoalHandler,
  createMandateHandler,
  createSourceSpaceHandler,
  createTaskHandler,
  declineCoordinationRequestHandler,
  respondCoordinationRequestHandler,
  submitArtifactVersionHandler,
} from "../lib/api/handlers";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { getSessionPrincipal, principalHasCapability } from "../lib/auth";
import { resetMockStore } from "../lib/store/mock-store";

// ---------------------------------------------------------------------------
// Shared helpers (pattern: tests/api.documents.test.ts — mock mode, handlers called
// directly with real Request objects so route wrappers stay thin and untested logic
// lives in exactly one place).
// ---------------------------------------------------------------------------

const GOAL_BODY = {
  title: "P0 route coverage goal",
  objective: "Exercise the P0 completion command routes end to end.",
  definition_of_done: [
    { id: "coverage", title: "Routes behave per contract", mandatory: true },
  ],
};

const SPACE_BODY = {
  name: "Due Diligence",
  purpose: "Extract vendor facts and source evidence.",
  responsibility_statement: "Identify supported, missing and conflicting evidence.",
};

const TASK_BODY = {
  title: "Map retention obligations",
  description: "Extract retention and deletion obligations from the vendor documents.",
  acceptance_criteria: [
    { id: "retention", title: "Retention obligation listed with source", mandatory: true },
  ],
  priority: "high",
};

let keyCounter = 0;
function nextKey(prefix = "p0-key"): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}-${crypto.randomUUID().slice(0, 8)}`;
}

function postJson(pathname: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": nextKey(), ...headers },
    body: JSON.stringify(body),
  });
}

/** POST request WITHOUT an Idempotency-Key (for the 400 IDEMPOTENCY_KEY_REQUIRED case). */
function postJsonNoKey(pathname: string, body: unknown): Request {
  return new Request(`http://localhost${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function get(pathname: string): Request {
  return new Request(`http://localhost${pathname}`, { method: "GET" });
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function readErrorCode(response: Response): Promise<string> {
  const body = await readJson<{ error: { code: string } }>(response);
  return body.error.code;
}

async function createGoal(title = GOAL_BODY.title): Promise<{ id: string }> {
  const response = await createGoalHandler(postJson("/api/v1/goals", { ...GOAL_BODY, title }));
  expect(response.status).toBe(201);
  const body = await readJson<{ data: { id: string } }>(response);
  return body.data;
}

async function createSpace(goalId: string, name = SPACE_BODY.name): Promise<{ id: string }> {
  const response = await createSourceSpaceHandler(
    postJson(`/api/v1/goals/${goalId}/source-spaces`, { ...SPACE_BODY, name }),
    goalId,
  );
  expect(response.status).toBe(201);
  const body = await readJson<{ data: { id: string } }>(response);
  return body.data;
}

const UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999";

// ---------------------------------------------------------------------------
// P0 command routes (mock mode)
// ---------------------------------------------------------------------------

const originalMode = process.env.SPACECOORD_MODE;

describe("P0 command routes (mock mode)", () => {
  beforeEach(() => {
    process.env.SPACECOORD_MODE = "mock";
    resetMockStore();
    resetIdempotencyStore();
  });

  afterEach(() => {
    if (originalMode === undefined) delete process.env.SPACECOORD_MODE;
    else process.env.SPACECOORD_MODE = originalMode;
  });

  describe("POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks", () => {
    it("creates a task with 201 and the standard command envelope", async () => {
      const goal = await createGoal();
      const space = await createSpace(goal.id);

      const response = await createTaskHandler(
        postJson(`/api/v1/goals/${goal.id}/source-spaces/${space.id}/tasks`, TASK_BODY),
        goal.id,
        space.id,
      );
      expect(response.status).toBe(201);
      const body = await readJson<{
        data: {
          id: string;
          goal_id: string;
          source_space_id: string;
          title: string;
          simulated: boolean;
        };
        event: { event_id: string; event_seq: number };
        request_id: string;
      }>(response);
      expect(body.data.id).toBeTruthy();
      expect(body.data.goal_id).toBe(goal.id);
      expect(body.data.source_space_id).toBe(space.id);
      expect(body.data.title).toBe(TASK_BODY.title);
      expect(body.data.simulated).toBe(true);
      expect(body.event.event_id).toBeTruthy();
      expect(typeof body.event.event_seq).toBe("number");
      expect(body.request_id).toBe(response.headers.get("x-request-id"));
    });

    it("answers 400 IDEMPOTENCY_KEY_REQUIRED without an Idempotency-Key", async () => {
      const goal = await createGoal();
      const space = await createSpace(goal.id);

      const response = await createTaskHandler(
        postJsonNoKey(`/api/v1/goals/${goal.id}/source-spaces/${space.id}/tasks`, TASK_BODY),
        goal.id,
        space.id,
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("IDEMPOTENCY_KEY_REQUIRED");
    });

    it("answers 405 METHOD_NOT_ALLOWED on GET", async () => {
      const goal = await createGoal();
      const space = await createSpace(goal.id);

      const response = await createTaskHandler(
        get(`/api/v1/goals/${goal.id}/source-spaces/${space.id}/tasks`),
        goal.id,
        space.id,
      );
      expect(response.status).toBe(405);
      expect(await readErrorCode(response)).toBe("METHOD_NOT_ALLOWED");
    });

    it("answers 422 VALIDATION_FAILED for a body with an unknown field (.strict())", async () => {
      const goal = await createGoal();
      const space = await createSpace(goal.id);

      const response = await createTaskHandler(
        postJson(`/api/v1/goals/${goal.id}/source-spaces/${space.id}/tasks`, {
          ...TASK_BODY,
          status: "completed",
        }),
        goal.id,
        space.id,
      );
      expect(response.status).toBe(422);
      const body = await readJson<{
        error: {
          code: string;
          details: { issues: Array<{ path: string; code: string }> };
        };
      }>(response);
      expect(body.error.code).toBe("VALIDATION_FAILED");
      expect(body.error.details.issues.length).toBeGreaterThan(0);
      expect(body.error.details.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(
        true,
      );
    });

    it("answers 422 VALIDATION_FAILED for an invalid body (missing title, bad priority)", async () => {
      const goal = await createGoal();
      const space = await createSpace(goal.id);

      const response = await createTaskHandler(
        postJson(`/api/v1/goals/${goal.id}/source-spaces/${space.id}/tasks`, {
          description: "no title, bad priority",
          priority: "whenever",
        }),
        goal.id,
        space.id,
      );
      expect(response.status).toBe(422);
      expect(await readErrorCode(response)).toBe("VALIDATION_FAILED");
    });

    it("answers 400 INVALID_PATH_PARAM for a non-UUID sourceSpaceId", async () => {
      const goal = await createGoal();
      const response = await createTaskHandler(
        postJson(`/api/v1/goals/${goal.id}/source-spaces/not-a-uuid/tasks`, TASK_BODY),
        goal.id,
        "not-a-uuid",
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
    });
  });

  describe("POST /api/v1/goals/{goalId}/dependencies", () => {
    it("answers 422 VALIDATION_FAILED when dependent_task_id is missing", async () => {
      const goal = await createGoal();
      const response = await createDependencyHandler(
        postJson(`/api/v1/goals/${goal.id}/dependencies`, {
          prerequisite_type: "task",
          prerequisite_id: UNKNOWN_UUID,
        }),
        goal.id,
      );
      expect(response.status).toBe(422);
      expect(await readErrorCode(response)).toBe("VALIDATION_FAILED");
    });

    it("answers 400 INVALID_PATH_PARAM for a non-UUID goalId", async () => {
      const response = await createDependencyHandler(
        postJson("/api/v1/goals/not-a-uuid/dependencies", {
          dependent_task_id: UNKNOWN_UUID,
          prerequisite_type: "task",
          prerequisite_id: UNKNOWN_UUID,
        }),
        "not-a-uuid",
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
    });
  });

  describe("POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/mandates", () => {
    it("answers 422 VALIDATION_FAILED when subject_principal_id is missing", async () => {
      const goal = await createGoal();
      const space = await createSpace(goal.id);
      const response = await createMandateHandler(
        postJson(`/api/v1/goals/${goal.id}/source-spaces/${space.id}/mandates`, {
          allowed_operations: ["task.create"],
        }),
        goal.id,
        space.id,
      );
      expect(response.status).toBe(422);
      expect(await readErrorCode(response)).toBe("VALIDATION_FAILED");
    });
  });

  describe("POST /api/v1/coordination-requests/{requestId}/acknowledge", () => {
    it("answers 404 for an unknown coordination request", async () => {
      const response = await acknowledgeCoordinationRequestHandler(
        postJson(`/api/v1/coordination-requests/${UNKNOWN_UUID}/acknowledge`, {}),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(404);
      expect(await readErrorCode(response)).toContain("NOT_FOUND");
    });

    it("answers 400 INVALID_PATH_PARAM for a non-UUID requestId", async () => {
      const response = await acknowledgeCoordinationRequestHandler(
        postJson("/api/v1/coordination-requests/not-a-uuid/acknowledge", {}),
        "not-a-uuid",
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
    });
  });

  describe("POST /api/v1/coordination-requests/{requestId}/respond", () => {
    it("answers 422 when neither response_text nor artifact_version_id is present", async () => {
      const response = await respondCoordinationRequestHandler(
        postJson(`/api/v1/coordination-requests/${UNKNOWN_UUID}/respond`, { resolve: true }),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(422);
      expect(await readErrorCode(response)).toBe("VALIDATION_FAILED");
    });
  });

  describe("POST /api/v1/coordination-requests/{requestId}/decline", () => {
    it("answers 422 VALIDATION_FAILED when reason is missing", async () => {
      const response = await declineCoordinationRequestHandler(
        postJson(`/api/v1/coordination-requests/${UNKNOWN_UUID}/decline`, {}),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(422);
      expect(await readErrorCode(response)).toBe("VALIDATION_FAILED");
    });
  });

  describe("POST /api/v1/artifact-versions/{versionId}/submit", () => {
    it("answers 404 for an unknown artifact version", async () => {
      const response = await submitArtifactVersionHandler(
        postJson(`/api/v1/artifact-versions/${UNKNOWN_UUID}/submit`, {}),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(404);
      expect(await readErrorCode(response)).toContain("NOT_FOUND");
    });

    it("answers 400 INVALID_PATH_PARAM for a non-UUID versionId", async () => {
      const response = await submitArtifactVersionHandler(
        postJson("/api/v1/artifact-versions/not-a-uuid/submit", {}),
        "not-a-uuid",
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
    });
  });
});

// ---------------------------------------------------------------------------
// lib/auth.ts — shared demo credential (live-mode env, unit level)
// ---------------------------------------------------------------------------

/** Fake value used only inside these tests; never printed or asserted by content. */
const DEMO_TOKEN = "unit-demo-session-token-4d1f8b";
/** A second fake value with a deliberately DIFFERENT length than DEMO_TOKEN. */
const WRONG_TOKEN_DIFFERENT_LENGTH =
  "a-much-longer-wrong-token-value-0123456789abcdefghijklmnopqrstuvwxyz";

/** Dummy non-secret values that force getConfig() into live mode for these tests. */
const LIVE_MODE_ENV: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://unit-test.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "unit-test-anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role-key",
  FIREWORKS_API_KEY: "unit-test-fireworks-key",
  DATABASE_URL: "postgres://unit-test:unit-test@localhost:5432/unit_test",
};

const TOUCHED_ENV_KEYS = [
  "SPACECOORD_MODE",
  "SPACECOORD_DEMO_SESSION_TOKEN",
  ...Object.keys(LIVE_MODE_ENV),
];

let savedEnv: Record<string, string | undefined> = {};

function bearerRequest(token: string): Request {
  return new Request("http://localhost/api/v1/goals", {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
  });
}

function noAuthRequest(): Request {
  return new Request("http://localhost/api/v1/goals", { method: "GET" });
}

describe("lib/auth getSessionPrincipal — shared demo credential", () => {
  beforeEach(() => {
    savedEnv = {};
    for (const key of TOUCHED_ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    // Force live mode (no SPACECOORD_MODE=mock override, all live vars present).
    delete process.env.SPACECOORD_MODE;
    for (const [key, value] of Object.entries(LIVE_MODE_ENV)) {
      process.env[key] = value;
    }
  });

  afterEach(() => {
    for (const key of TOUCHED_ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("resolves the seeded demo owner for the exact Bearer token", async () => {
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = DEMO_TOKEN;

    const principal = await getSessionPrincipal(bearerRequest(DEMO_TOKEN));
    expect(principal).not.toBeNull();
    expect(principal?.principalId).toBe("10000000-0000-4000-8000-000000000011");
    expect(principal?.organizationId).toBe("10000000-0000-4000-8000-000000000001");
    expect(principal?.principalType).toBe("human");
    expect(principal?.displayName).toBe("Demo owner (shared demo credential)");
    expect(principal?.simulated).toBe(false);
    expect(principal?.authenticated).toBe(true);
    expect(principal?.capabilities).toEqual(["*"]);
    // The wildcard must actually grant command capabilities (live-mode write access).
    expect(principalHasCapability(principal!, "task.create")).toBe(true);
    expect(principalHasCapability(principal!, "artifact.submit")).toBe(true);
  });

  it("trims the env value before comparing", async () => {
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = `  ${DEMO_TOKEN}  `;

    const principal = await getSessionPrincipal(bearerRequest(DEMO_TOKEN));
    expect(principal?.authenticated).toBe(true);
  });

  it("returns null for a wrong token, without throwing", async () => {
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = DEMO_TOKEN;

    const principal = await getSessionPrincipal(bearerRequest("totally-wrong-token"));
    expect(principal).toBeNull();
  });

  it("never throws on tokens of different lengths (timingSafeEqual digest path)", async () => {
    // Presented token longer than the configured one.
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = "short-token";
    await expect(getSessionPrincipal(bearerRequest(WRONG_TOKEN_DIFFERENT_LENGTH))).resolves.toBeNull();

    // Presented token shorter than the configured one.
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = WRONG_TOKEN_DIFFERENT_LENGTH;
    await expect(getSessionPrincipal(bearerRequest("short-token"))).resolves.toBeNull();
  });

  it("returns null when the credential env var is unset (live mode denies by default)", async () => {
    delete process.env.SPACECOORD_DEMO_SESSION_TOKEN;

    // Even the would-be correct token is refused when the credential is not configured.
    expect(await getSessionPrincipal(bearerRequest(DEMO_TOKEN))).toBeNull();
    expect(await getSessionPrincipal(noAuthRequest())).toBeNull();
  });

  it("treats a whitespace-only env value as unset", async () => {
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = "   ";

    expect(await getSessionPrincipal(bearerRequest(DEMO_TOKEN))).toBeNull();
  });

  it("ignores an Authorization header that is not a Bearer credential", async () => {
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = DEMO_TOKEN;

    const basic = new Request("http://localhost/api/v1/goals", {
      method: "GET",
      headers: { authorization: `Basic ${DEMO_TOKEN}` },
    });
    expect(await getSessionPrincipal(basic)).toBeNull();
  });
});

describe("lib/auth getSessionPrincipal — mock mode fallback", () => {
  beforeEach(() => {
    savedEnv = {};
    for (const key of TOUCHED_ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    process.env.SPACECOORD_MODE = "mock";
    delete process.env.SPACECOORD_DEMO_SESSION_TOKEN;
    for (const key of Object.keys(LIVE_MODE_ENV)) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of TOUCHED_ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("still returns the clearly-labelled simulated owner in mock mode", async () => {
    const principal = await getSessionPrincipal(noAuthRequest());
    expect(principal).not.toBeNull();
    expect(principal?.simulated).toBe(true);
    expect(principal?.authenticated).toBe(false);
    expect(principal?.capabilities).toEqual(["*"]);
  });
});
