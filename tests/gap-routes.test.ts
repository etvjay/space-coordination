import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assembleDecisionDossierHandler,
  createGoalHandler,
  createSourceSpaceHandler,
  createTaskHandler,
  getDecisionDossierHandler,
  transitionTaskHandler,
} from "../lib/api/handlers";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { resetMockStore } from "../lib/store/mock-store";

// ---------------------------------------------------------------------------
// Shared helpers (pattern: tests/p0-routes.test.ts — mock mode, handlers called
// directly with real Request objects so route wrappers stay thin).
// ---------------------------------------------------------------------------

const GOAL_BODY = {
  title: "Gap-closing route coverage goal",
  objective: "Exercise the task transition and decision dossier routes end to end.",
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
function nextKey(prefix = "gap-key"): string {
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

async function createTask(
  goalId: string,
  spaceId: string,
): Promise<{ id: string; status: string }> {
  const response = await createTaskHandler(
    postJson(`/api/v1/goals/${goalId}/source-spaces/${spaceId}/tasks`, TASK_BODY),
    goalId,
    spaceId,
  );
  expect(response.status).toBe(201);
  const body = await readJson<{ data: { id: string; status: string } }>(response);
  return body.data;
}

const UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999";

// ---------------------------------------------------------------------------
// Gap-closing routes: task transition + decision dossier (mock mode)
// ---------------------------------------------------------------------------

const originalMode = process.env.SPACECOORD_MODE;

describe("Gap-closing routes (mock mode)", () => {
  beforeEach(() => {
    process.env.SPACECOORD_MODE = "mock";
    resetMockStore();
    resetIdempotencyStore();
  });

  afterEach(() => {
    if (originalMode === undefined) delete process.env.SPACECOORD_MODE;
    else process.env.SPACECOORD_MODE = originalMode;
  });

  describe("POST /api/v1/tasks/{taskId}/transition", () => {
    it("answers 400 IDEMPOTENCY_KEY_REQUIRED without an Idempotency-Key", async () => {
      const response = await transitionTaskHandler(
        postJsonNoKey(`/api/v1/tasks/${UNKNOWN_UUID}/transition`, { status: "ready" }),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("IDEMPOTENCY_KEY_REQUIRED");
    });

    it("answers 405 METHOD_NOT_ALLOWED on GET", async () => {
      const response = await transitionTaskHandler(
        get(`/api/v1/tasks/${UNKNOWN_UUID}/transition`),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(405);
      expect(await readErrorCode(response)).toBe("METHOD_NOT_ALLOWED");
    });

    it("answers 422 VALIDATION_FAILED for an invalid status value", async () => {
      const response = await transitionTaskHandler(
        postJson(`/api/v1/tasks/${UNKNOWN_UUID}/transition`, { status: "done" }),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(422);
      expect(await readErrorCode(response)).toBe("VALIDATION_FAILED");
    });

    it("answers 422 VALIDATION_FAILED for a body with an unknown field (.strict())", async () => {
      const response = await transitionTaskHandler(
        postJson(`/api/v1/tasks/${UNKNOWN_UUID}/transition`, {
          status: "ready",
          note: "note is allowed",
          unknown_field: true,
        }),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(422);
      const body = await readJson<{
        error: {
          code: string;
          details: { issues: Array<{ path: string; code: string }> };
        };
      }>(response);
      expect(body.error.code).toBe("VALIDATION_FAILED");
      expect(body.error.details.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(
        true,
      );
    });

    it("answers 400 INVALID_PATH_PARAM for a non-UUID taskId", async () => {
      const response = await transitionTaskHandler(
        postJson("/api/v1/tasks/not-a-uuid/transition", { status: "ready" }),
        "not-a-uuid",
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
    });

    it("answers 404 for an unknown task id", async () => {
      const response = await transitionTaskHandler(
        postJson(`/api/v1/tasks/${UNKNOWN_UUID}/transition`, { status: "ready" }),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(404);
      expect(await readErrorCode(response)).toContain("NOT_FOUND");
    });

    it("transitions a task draft → ready with 201 and the standard command envelope", async () => {
      const goal = await createGoal();
      const space = await createSpace(goal.id);
      const task = await createTask(goal.id, space.id);
      expect(task.status).toBe("draft");

      const response = await transitionTaskHandler(
        postJson(`/api/v1/tasks/${task.id}/transition`, {
          status: "ready",
          note: "Criteria agreed, ready for assignment.",
        }),
        task.id,
      );
      expect(response.status).toBe(201);
      const body = await readJson<{
        data: { id: string; status: string; goal_id: string; simulated: boolean };
        event: { event_id: string; event_seq: number };
        request_id: string;
      }>(response);
      expect(body.data.id).toBe(task.id);
      expect(body.data.status).toBe("ready");
      expect(body.data.goal_id).toBe(goal.id);
      expect(body.data.simulated).toBe(true);
      expect(body.event.event_id).toBeTruthy();
      expect(typeof body.event.event_seq).toBe("number");
      expect(body.request_id).toBe(response.headers.get("x-request-id"));
    });
  });

  describe("POST /api/v1/goals/{goalId}/dossier", () => {
    it("answers 400 IDEMPOTENCY_KEY_REQUIRED without an Idempotency-Key", async () => {
      const goal = await createGoal();
      const response = await assembleDecisionDossierHandler(
        postJsonNoKey(`/api/v1/goals/${goal.id}/dossier`, {}),
        goal.id,
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("IDEMPOTENCY_KEY_REQUIRED");
    });

    it("answers 422 VALIDATION_FAILED for a body with an unknown field (.strict())", async () => {
      const goal = await createGoal();
      const response = await assembleDecisionDossierHandler(
        postJson(`/api/v1/goals/${goal.id}/dossier`, { unknown_field: true }),
        goal.id,
      );
      expect(response.status).toBe(422);
      const body = await readJson<{
        error: {
          code: string;
          details: { issues: Array<{ path: string; code: string }> };
        };
      }>(response);
      expect(body.error.code).toBe("VALIDATION_FAILED");
      expect(body.error.details.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(
        true,
      );
    });

    it("answers 400 INVALID_PATH_PARAM for a non-UUID goalId", async () => {
      const response = await assembleDecisionDossierHandler(
        postJson("/api/v1/goals/not-a-uuid/dossier", {}),
        "not-a-uuid",
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
    });

    it("answers 409 DOSSIER_NOT_COMPOSABLE in mock mode (no accepted versions exist)", async () => {
      const goal = await createGoal();
      const response = await assembleDecisionDossierHandler(
        postJson(`/api/v1/goals/${goal.id}/dossier`, {}),
        goal.id,
      );
      expect(response.status).toBe(409);
      expect(await readErrorCode(response)).toBe("DOSSIER_NOT_COMPOSABLE");
    });
  });

  describe("GET /api/v1/goals/{goalId}/dossier", () => {
    it("answers 404 GOAL_NOT_FOUND for an unknown goal", async () => {
      const response = await getDecisionDossierHandler(
        get(`/api/v1/goals/${UNKNOWN_UUID}/dossier`),
        UNKNOWN_UUID,
      );
      expect(response.status).toBe(404);
      expect(await readErrorCode(response)).toBe("GOAL_NOT_FOUND");
    });

    it("answers 404 DOSSIER_NOT_FOUND for a known goal with no assembled dossier", async () => {
      const goal = await createGoal();
      const response = await getDecisionDossierHandler(
        get(`/api/v1/goals/${goal.id}/dossier`),
        goal.id,
      );
      expect(response.status).toBe(404);
      const body = await readJson<{
        error: { code: string; message: string };
        request_id: string;
      }>(response);
      expect(body.error.code).toBe("DOSSIER_NOT_FOUND");
      expect(body.error.message).toBe("No decision dossier has been assembled for this goal yet.");
      expect(body.request_id).toBe(response.headers.get("x-request-id"));
    });

    it("answers 400 INVALID_PATH_PARAM for a non-UUID goalId", async () => {
      const response = await getDecisionDossierHandler(
        get("/api/v1/goals/not-a-uuid/dossier"),
        "not-a-uuid",
      );
      expect(response.status).toBe(400);
      expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
    });
  });
});
