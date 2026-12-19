/**
 * Mock-mode tests for the public demo surface:
 *   - the demo-run command answers 501 MOCK_UNSUPPORTED (mock mode has no Fireworks and no
 *     live store) — with the Idempotency-Key requirement still enforced first;
 *   - the mock store's Space View agent_activity is clearly labelled simulated: two fixed
 *     rows, their summed cost, the served models, and demo_run_available: false with the
 *     honest mock note. Nothing is invented as live data.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { demoRunHandler, DEMO_RUN_MOCK_MESSAGE } from "../lib/api/demo-handlers";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { mockStore, resetMockStore } from "../lib/store/mock-store";
import { StoreError } from "../lib/store/types";

const GOAL_INPUT = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment for the stated business use.",
  definition_of_done: [
    { id: "retention_deletion", title: "Retention period and post-termination deletion", mandatory: true },
  ],
};

let keyCounter = 0;
function nextKey(prefix = "mock-demo-key"): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}-${crypto.randomUUID().slice(0, 8)}`;
}

function ctx() {
  return {
    principalId: "00000000-0000-4000-8000-000000000011",
    organizationId: "00000000-0000-4000-8000-000000000001",
    simulated: true,
    idempotencyKey: nextKey(),
    traceId: crypto.randomUUID(),
  };
}

function postDemo(goalId: string, key: string | null = nextKey()): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== null) headers["idempotency-key"] = key;
  return new Request(`http://localhost/api/v1/goals/${goalId}/demo-run`, {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  });
}

const originalMode = process.env.SPACECOORD_MODE;

beforeEach(() => {
  process.env.SPACECOORD_MODE = "mock";
  resetMockStore();
  resetIdempotencyStore();
});

afterEach(() => {
  if (originalMode === undefined) delete process.env.SPACECOORD_MODE;
  else process.env.SPACECOORD_MODE = originalMode;
});

describe("POST /api/v1/goals/{goalId}/demo-run (mock mode)", () => {
  it("answers 501 MOCK_UNSUPPORTED for a known goal", async () => {
    const goal = await mockStore.createGoal(GOAL_INPUT, ctx());
    const response = await demoRunHandler(postDemo(goal.data.id), goal.data.id);
    expect(response.status).toBe(501);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("MOCK_UNSUPPORTED");
    expect(body.error.message).toBe(DEMO_RUN_MOCK_MESSAGE);
  });

  it("still requires an Idempotency-Key before the mock-mode check", async () => {
    const goal = await mockStore.createGoal(GOAL_INPUT, ctx());
    const response = await demoRunHandler(postDemo(goal.data.id, null), goal.data.id);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });
});

describe("mock store agent_activity", () => {
  it("labels the two simulated executions and never offers the live demo action", async () => {
    const goal = await mockStore.createGoal(GOAL_INPUT, ctx());
    const view = await mockStore.getSpaceView(goal.data.id);
    expect(view).not.toBeNull();
    if (!view) return;

    const activity = view.agent_activity;
    expect(activity.executions).toHaveLength(2);
    expect(activity.executions.every((row) => row.simulated === true)).toBe(true);
    expect(activity.executions.every((row) => row.requested_model === "auto")).toBe(true);
    expect(activity.executions.every((row) => row.provider === "fireworks")).toBe(true);

    // Most recent first (00:56 before 00:54).
    const [newest, oldest] = activity.executions;
    expect(newest?.id).toBe("sim-exec-2");
    expect(newest?.model).toBe("deepseek-v4p1-flash-1214-ultrafast");
    expect(newest?.cost_usd).toBe(0.0039);
    expect(newest?.duration_ms).toBe(2200);
    expect(newest?.evidence_count).toBe(3);
    expect(newest?.verification_result).toBe("passed");
    expect(newest?.created_at).toBe("2026-12-18T00:56:00.000Z");

    expect(oldest?.id).toBe("sim-exec-1");
    expect(oldest?.model).toBe("glm-5p3");
    expect(oldest?.cost_usd).toBe(0.0065);
    expect(oldest?.duration_ms).toBe(6369);
    expect(oldest?.evidence_count).toBe(4);
    expect(oldest?.verification_result).toBe("failed");
    expect(oldest?.created_at).toBe("2026-12-18T00:54:00.000Z");
    expect(oldest?.task_title).toBe("Simulated due diligence (mock)");
    expect(oldest?.task_id).toBe("sim-task-1");

    expect(activity.total_cost_usd).toBe(0.0104);
    expect(activity.served_models).toEqual(["glm-5p3", "deepseek-v4p1-flash-1214-ultrafast"]);
    expect(activity.demo_run_available).toBe(false);
    expect(activity.demo_run_note).toBe(
      "Mock mode: no live Fireworks calls; run the live deployment for the real thing.",
    );

    // The dedicated methods mirror the projection.
    const listed = await mockStore.listGoalExecutionSummaries(goal.data.id);
    expect(listed).toHaveLength(2);
    expect(listed[0]?.id).toBe("sim-exec-2");
    expect(listed.every((row) => row.simulated === true)).toBe(true);
    expect(await mockStore.getDemoRunTask(goal.data.id)).toBeNull();
    expect(await mockStore.countRecentDemoRuns(goal.data.id, 24)).toBe(0);

    await expect(
      mockStore.listGoalExecutionSummaries("99999999-9999-4999-8999-999999999999"),
    ).rejects.toBeInstanceOf(StoreError);
    try {
      await mockStore.listGoalExecutionSummaries("99999999-9999-4999-8999-999999999999");
    } catch (error) {
      expect((error as StoreError).code).toBe("GOAL_NOT_FOUND");
      expect((error as StoreError).httpStatus).toBe(404);
    }
  });
});
