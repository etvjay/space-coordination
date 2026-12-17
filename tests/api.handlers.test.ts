import { beforeEach, describe, expect, it } from "vitest";
import {
  createCoordinationRequestHandler,
  createGoalHandler,
  createSourceSpaceHandler,
  getGoalHandler,
  getSpaceViewHandler,
  healthHandler,
  listEventsHandler,
} from "../lib/api/handlers";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { resetMockStore } from "../lib/store/mock-store";

const GOAL_BODY = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment for the stated business use.",
  definition_of_done: [
    { id: "retention_deletion", title: "Retention and deletion", mandatory: true },
  ],
};

const SPACE_BODY = {
  name: "Due Diligence",
  purpose: "Extract vendor facts and source evidence.",
  responsibility_statement: "Identify supported, missing and conflicting evidence.",
};

let keyCounter = 0;
function nextKey(): string {
  keyCounter += 1;
  return `test-idempotency-key-${keyCounter}`;
}

function postJson(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": nextKey(), ...headers },
    body: JSON.stringify(body),
  });
}

function get(path: string): Request {
  return new Request(`http://localhost${path}`, { method: "GET" });
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function createGoal(): Promise<{ id: string }> {
  const response = await createGoalHandler(postJson("/api/v1/goals", GOAL_BODY));
  expect(response.status).toBe(201);
  const body = await readJson<{ data: { id: string } }>(response);
  return body.data;
}

describe("POST /api/v1/goals", () => {
  beforeEach(() => {
    resetMockStore();
    resetIdempotencyStore();
  });

  it("rejects a missing Idempotency-Key with 400", async () => {
    const request = new Request("http://localhost/api/v1/goals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(GOAL_BODY),
    });
    const response = await createGoalHandler(request);
    expect(response.status).toBe(400);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("creates a goal with 201 and the standard command envelope", async () => {
    const response = await createGoalHandler(postJson("/api/v1/goals", GOAL_BODY));
    expect(response.status).toBe(201);
    const body = await readJson<{
      data: { id: string; status: string; simulated: boolean };
      event: { event_id: string; event_seq: number };
      request_id: string;
    }>(response);
    expect(body.data.status).toBe("draft");
    expect(body.data.simulated).toBe(true);
    expect(body.event.event_seq).toBe(1);
    expect(body.request_id).toBe(response.headers.get("x-request-id"));
  });

  it("replays the original response for a repeated key and identical body", async () => {
    const key = "replay-key-0001";
    const first = await createGoalHandler(postJson("/api/v1/goals", GOAL_BODY, { "idempotency-key": key }));
    const firstBody = await readJson<{ data: { id: string } }>(first);
    const second = await createGoalHandler(postJson("/api/v1/goals", GOAL_BODY, { "idempotency-key": key }));
    const secondBody = await readJson<{ data: { id: string } }>(second);
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(secondBody.data.id).toBe(firstBody.data.id);
  });

  it("answers 409 when the same key is reused with a different body", async () => {
    const key = "conflict-key-0001";
    await createGoalHandler(postJson("/api/v1/goals", GOAL_BODY, { "idempotency-key": key }));
    const second = await createGoalHandler(
      postJson("/api/v1/goals", { ...GOAL_BODY, title: "A different goal" }, { "idempotency-key": key }),
    );
    expect(second.status).toBe(409);
    const body = await readJson<{ error: { code: string } }>(second);
    expect(body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("returns 400 for malformed JSON", async () => {
    const request = new Request("http://localhost/api/v1/goals", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "malformed-json-1" },
      body: "{not json",
    });
    const response = await createGoalHandler(request);
    expect(response.status).toBe(400);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("INVALID_JSON");
  });

  it("returns 422 with issues for schema validation failures", async () => {
    const response = await createGoalHandler(
      postJson("/api/v1/goals", { ...GOAL_BODY, definition_of_done: [] }),
    );
    expect(response.status).toBe(422);
    const body = await readJson<{ error: { code: string; details: { issues: unknown[] } } }>(response);
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.details.issues.length).toBeGreaterThan(0);
  });
});

describe("goal reads", () => {
  beforeEach(() => {
    resetMockStore();
    resetIdempotencyStore();
  });

  it("reads a created goal and 404s for an unknown one", async () => {
    const goal = await createGoal();
    const found = await getGoalHandler(get(`/api/v1/goals/${goal.id}`), goal.id);
    expect(found.status).toBe(200);
    const foundBody = await readJson<{ id: string }>(found);
    expect(foundBody.id).toBe(goal.id);

    const missing = await getGoalHandler(
      get("/api/v1/goals/99999999-9999-4999-8999-999999999999"),
      "99999999-9999-4999-8999-999999999999",
    );
    expect(missing.status).toBe(404);
    const missingBody = await readJson<{ error: { code: string } }>(missing);
    expect(missingBody.error.code).toBe("GOAL_NOT_FOUND");
  });

  it("rejects a malformed goal id with 400", async () => {
    const response = await getGoalHandler(get("/api/v1/goals/not-a-uuid"), "not-a-uuid");
    expect(response.status).toBe(400);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("INVALID_PATH_PARAM");
  });

  it("returns the Space View projection with no_data metrics", async () => {
    const goal = await createGoal();
    const response = await getSpaceViewHandler(get(`/api/v1/goals/${goal.id}/space-view`), goal.id);
    expect(response.status).toBe(200);
    const body = await readJson<{
      simulated: boolean;
      metrics: { acknowledgement_latency: { state: string; value_seconds: null } };
    }>(response);
    expect(body.simulated).toBe(true);
    expect(body.metrics.acknowledgement_latency.state).toBe("no_data");
    expect(body.metrics.acknowledgement_latency.value_seconds).toBeNull();
  });

  it("serves events with default limit and validates query parameters", async () => {
    const goal = await createGoal();
    const response = await listEventsHandler(get(`/api/v1/goals/${goal.id}/events`), goal.id);
    expect(response.status).toBe(200);
    const body = await readJson<{ events: unknown[]; next_cursor: number | null }>(response);
    expect(body.events).toHaveLength(1);
    expect(body.next_cursor).toBeNull();

    const bad = await listEventsHandler(get(`/api/v1/goals/${goal.id}/events?limit=0`), goal.id);
    expect(bad.status).toBe(400);
  });
});

describe("Source Space and coordination request commands", () => {
  beforeEach(() => {
    resetMockStore();
    resetIdempotencyStore();
  });

  it("creates a Source Space and 404s under an unknown goal", async () => {
    const goal = await createGoal();
    const created = await createSourceSpaceHandler(
      postJson(`/api/v1/goals/${goal.id}/source-spaces`, SPACE_BODY),
      goal.id,
    );
    expect(created.status).toBe(201);
    const createdBody = await readJson<{ data: { goal_id: string; simulated: boolean } }>(created);
    expect(createdBody.data.goal_id).toBe(goal.id);
    expect(createdBody.data.simulated).toBe(true);

    const missing = await createSourceSpaceHandler(
      postJson("/api/v1/goals/99999999-9999-4999-8999-999999999999/source-spaces", SPACE_BODY),
      "99999999-9999-4999-8999-999999999999",
    );
    expect(missing.status).toBe(404);
  });

  it("creates a cross-space coordination request and rejects same-space requests at validation", async () => {
    const goal = await createGoal();
    const requesterResponse = await createSourceSpaceHandler(
      postJson(`/api/v1/goals/${goal.id}/source-spaces`, SPACE_BODY),
      goal.id,
    );
    const requester = await readJson<{ data: { id: string } }>(requesterResponse);
    const targetResponse = await createSourceSpaceHandler(
      postJson(`/api/v1/goals/${goal.id}/source-spaces`, { ...SPACE_BODY, name: "Security Review" }),
      goal.id,
    );
    const target = await readJson<{ data: { id: string } }>(targetResponse);

    const created = await createCoordinationRequestHandler(
      postJson("/api/v1/coordination-requests", {
        goal_id: goal.id,
        requester_space_id: requester.data.id,
        target_space_id: target.data.id,
        type: "input_required",
        title: "Provide retention terms",
        description: "The packet does not identify a retention period.",
        required_output: { kind: "source_document_or_explicit_gap" },
      }),
    );
    expect(created.status).toBe(201);
    const createdBody = await readJson<{ data: { state: string } }>(created);
    expect(createdBody.data.state).toBe("open");

    const sameSpace = await createCoordinationRequestHandler(
      postJson("/api/v1/coordination-requests", {
        goal_id: goal.id,
        requester_space_id: requester.data.id,
        target_space_id: requester.data.id,
        type: "input_required",
        title: "Self request",
        description: "Not a cross-space request.",
        required_output: {},
      }),
    );
    expect(sameSpace.status).toBe(422);
  });
});

describe("GET /api/health", () => {
  it("reports mock mode without exposing secrets", async () => {
    const response = await healthHandler(get("/api/health"));
    expect(response.status).toBe(200);
    const body = await readJson<Record<string, unknown>>(response);
    expect(body.status).toBe("ok");
    expect(body.mock_mode).toBe(true);
    expect(body.banner).toBe("MOCK MODE — no live backend configured");
    expect(body.store).toBe("mock");
    expect(JSON.stringify(body)).not.toContain("KEY");
  });
});
