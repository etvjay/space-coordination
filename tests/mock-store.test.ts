import { beforeEach, describe, expect, it } from "vitest";
import { resetMockStore } from "../lib/store/mock-store";
import { getStore } from "../lib/store";
import { StoreError } from "../lib/store/types";
import type { CommandContext } from "../lib/store/types";

const GOAL_INPUT = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment.",
  definition_of_done: [
    { id: "retention_deletion", title: "Retention and deletion", mandatory: true },
    { id: "subprocessors", title: "Subprocessor disclosure", mandatory: true },
  ],
};

const SPACE_INPUT = {
  name: "Due Diligence",
  purpose: "Extract vendor facts and source evidence from the supplied packet.",
  responsibility_statement: "Identify supported, missing and conflicting evidence.",
};

function context(key: string): CommandContext {
  return {
    principalId: "00000000-0000-4000-8000-000000000002",
    organizationId: "00000000-0000-4000-8000-000000000001",
    simulated: true,
    idempotencyKey: key,
    traceId: crypto.randomUUID(),
  };
}

async function expectStoreError(promise: Promise<unknown>, code: string, httpStatus: number) {
  await expect(promise).rejects.toBeInstanceOf(StoreError);
  await promise.catch((error: StoreError) => {
    expect(error.code).toBe(code);
    expect(error.httpStatus).toBe(httpStatus);
  });
}

describe("mock store", () => {
  beforeEach(() => {
    resetMockStore();
  });

  it("is selected when no live env vars are present", () => {
    expect(getStore().kind).toBe("mock");
  });

  it("creates a labelled goal and appends a goal.created event", async () => {
    const store = getStore();
    const result = await store.createGoal(GOAL_INPUT, context("key-goal-1"));
    expect(result.data.simulated).toBe(true);
    expect(result.data.status).toBe("draft");
    expect(result.data.criteria_revision).toBe("v1");
    expect(result.data.constraints).toEqual([]);
    expect(result.event.event_seq).toBe(1);
    expect(result.event.goal_id).toBe(result.data.id);
    expect(result.event.event_type).toBe("goal.created");
    expect(result.event.simulated).toBe(true);
    expect(result.event.data).toMatchObject({
      goal_id: result.data.id,
      status: "draft",
      mandatory_criteria_count: 2,
    });

    const fetched = await store.getGoal(result.data.id);
    expect(fetched?.id).toBe(result.data.id);
  });

  it("returns null for an unknown goal", async () => {
    expect(await getStore().getGoal("99999999-9999-4999-8999-999999999999")).toBeNull();
  });

  it("rejects a Source Space for a missing goal with 404", async () => {
    await expectStoreError(
      getStore().createSourceSpace("99999999-9999-4999-8999-999999999999", SPACE_INPUT, context("k1")),
      "GOAL_NOT_FOUND",
      404,
    );
  });

  it("enforces parent-space scope and one child level", async () => {
    const store = getStore();
    const goalA = await store.createGoal(GOAL_INPUT, context("key-a"));
    const goalB = await store.createGoal(GOAL_INPUT, context("key-b"));
    const parent = await store.createSourceSpace(goalA.data.id, SPACE_INPUT, context("key-p"));

    // parent from a different goal
    await expectStoreError(
      store.createSourceSpace(goalB.data.id, { ...SPACE_INPUT, parent_space_id: parent.data.id }, context("k2")),
      "PARENT_SPACE_INVALID",
      422,
    );

    // child of a child exceeds the one-level MVP limit
    const child = await store.createSourceSpace(
      goalA.data.id,
      { ...SPACE_INPUT, parent_space_id: parent.data.id },
      context("key-c"),
    );
    await expectStoreError(
      store.createSourceSpace(
        goalA.data.id,
        { ...SPACE_INPUT, parent_space_id: child.data.id },
        context("key-g"),
      ),
      "PARENT_SPACE_DEPTH_EXCEEDED",
      422,
    );
  });

  it("rejects a coordination request whose spaces belong to different goals", async () => {
    const store = getStore();
    const goalA = await store.createGoal(GOAL_INPUT, context("key-a"));
    const goalB = await store.createGoal(GOAL_INPUT, context("key-b"));
    const spaceA = await store.createSourceSpace(goalA.data.id, SPACE_INPUT, context("key-sa"));
    const spaceB = await store.createSourceSpace(goalB.data.id, SPACE_INPUT, context("key-sb"));

    await expectStoreError(
      store.createCoordinationRequest(
        {
          goal_id: goalA.data.id,
          requester_space_id: spaceA.data.id,
          target_space_id: spaceB.data.id,
          type: "input_required",
          title: "Provide retention terms",
          description: "The packet does not identify a retention period.",
          required_output: { kind: "source_document_or_explicit_gap" },
        },
        context("key-cr"),
      ),
      "SPACE_NOT_IN_GOAL",
      422,
    );
  });

  it("creates an open coordination request between two spaces of the same goal", async () => {
    const store = getStore();
    const goal = await store.createGoal(GOAL_INPUT, context("key-goal"));
    const requester = await store.createSourceSpace(goal.data.id, SPACE_INPUT, context("key-r"));
    const target = await store.createSourceSpace(
      goal.data.id,
      { ...SPACE_INPUT, name: "Security and Privacy Review" },
      context("key-t"),
    );
    const result = await store.createCoordinationRequest(
      {
        goal_id: goal.data.id,
        requester_space_id: requester.data.id,
        target_space_id: target.data.id,
        type: "input_required",
        title: "Provide retention terms",
        description: "The packet does not identify a retention period.",
        required_output: { kind: "source_document_or_explicit_gap" },
      },
      context("key-cr"),
    );
    expect(result.data.state).toBe("open");
    expect(result.data.requester_principal_id).toBe(context("x").principalId);
    expect(result.data.simulated).toBe(true);
    expect(result.event.event_type).toBe("coordination_request.created");
    expect(result.event.source_space_id).toBe(requester.data.id);
    expect(result.event.target_space_id).toBe(target.data.id);
  });

  it("pages events with a durable cursor", async () => {
    const store = getStore();
    const goal = await store.createGoal(GOAL_INPUT, context("key-goal"));
    await store.createSourceSpace(goal.data.id, SPACE_INPUT, context("key-s1"));
    await store.createSourceSpace(goal.data.id, { ...SPACE_INPUT, name: "Second" }, context("key-s2"));

    const first = await store.listEvents(goal.data.id, 0, 2);
    expect(first.events.map((event) => event.event_seq)).toEqual([1, 2]);
    expect(first.next_cursor).toBe(2);

    const second = await store.listEvents(goal.data.id, 2, 2);
    expect(second.events.map((event) => event.event_seq)).toEqual([3]);
    expect(second.next_cursor).toBeNull();

    const afterAll = await store.listEvents(goal.data.id, 3, 100);
    expect(afterAll.events).toEqual([]);
    expect(afterAll.next_cursor).toBeNull();
  });

  it("builds a Space View projection with no_data metrics and no invented numbers", async () => {
    const store = getStore();
    const goal = await store.createGoal(GOAL_INPUT, context("key-goal"));
    await store.createSourceSpace(goal.data.id, SPACE_INPUT, context("key-s1"));

    const projection = await store.getSpaceView(goal.data.id);
    expect(projection).not.toBeNull();
    if (!projection) return;
    expect(projection.simulated).toBe(true);
    expect(projection.backend).toBe("mock");
    expect(projection.topology.source_spaces).toHaveLength(1);
    expect(projection.event_cursor).toBe(2);
    for (const metric of Object.values(projection.metrics)) {
      expect(metric.state).toBe("no_data");
      expect(metric.value_seconds).toBeNull();
      expect(metric.sample_size).toBe(0);
      expect(metric.denominator).toBe(0);
      expect(metric.freshness).toBeNull();
    }
    expect(await store.getSpaceView("99999999-9999-4999-8999-999999999999")).toBeNull();
  });
});
