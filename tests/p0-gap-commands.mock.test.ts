/**
 * Mock-mode parity tests for the P0 gap-closing commands (lib/store/mock-store.ts):
 * transitionTask (task state machine, TASK_STILL_BLOCKED guard, TASK_NOT_COMPLETABLE because
 * the mock models no artifact versions) and the decision dossier stubs
 * (assembleDecisionDossier → 409 DOSSIER_NOT_COMPOSABLE, getDecisionDossier → null).
 *
 * Every record and event produced by the mock is simulated: true, and nothing is invented:
 * the mock cannot compose a dossier because it never holds an accepted artifact version.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { resetMockStore } from "../lib/store/mock-store";
import { getStore } from "../lib/store";
import { StoreError } from "../lib/store/types";
import type { CommandContext } from "../lib/store/types";

const GOAL_INPUT = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment.",
  constraints: ["Use only the supplied fictional vendor packet."],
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

const SECOND_SPACE_INPUT = {
  name: "Security and Privacy Review",
  purpose: "Review the vendor packet for security, privacy and operational risks.",
  responsibility_statement: "Raise explicit requests for missing evidence.",
};

const UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999";
const HUMAN_PRINCIPAL = "00000000-0000-4000-8000-000000000002";
const ORG_ID = "00000000-0000-4000-8000-000000000001";

let keyCounter = 0;
function nextKey(): string {
  keyCounter += 1;
  return `gap-mock-key-${keyCounter}-${crypto.randomUUID().slice(0, 8)}`;
}

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    principalId: HUMAN_PRINCIPAL,
    organizationId: ORG_ID,
    simulated: true,
    idempotencyKey: nextKey(),
    traceId: crypto.randomUUID(),
    ...overrides,
  };
}

async function expectStoreError(promise: Promise<unknown>, code: string, httpStatus: number) {
  await expect(promise).rejects.toBeInstanceOf(StoreError);
  await promise.catch((error: StoreError) => {
    expect(error.code).toBe(code);
    expect(error.httpStatus).toBe(httpStatus);
  });
}

describe("mock store — P0 gap command parity", () => {
  beforeEach(() => {
    resetMockStore();
  });

  it("transitions a task draft→ready with simulated events and rejects invalid edges", async () => {
    const store = getStore();
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const task = (await store.createTask(goal.id, space.id, { title: "Retention review" }, context())).data;

    const moved = await store.transitionTask(task.id, { status: "ready" }, context());
    expect(moved.data.status).toBe("ready");
    expect(moved.data.simulated).toBe(true);
    expect(moved.event.event_type).toBe("task.transitioned");
    expect(moved.event.simulated).toBe(true);
    expect(moved.event.aggregate_type).toBe("task");
    expect(moved.event.aggregate_id).toBe(task.id);
    expect(moved.event.data).toMatchObject({
      task_id: task.id,
      goal_id: goal.id,
      source_space_id: space.id,
      from_status: "draft",
      to_status: "ready",
      simulated: true,
    });

    // ready→submitted is not an allowed edge; same-state is not allowed either.
    await expectStoreError(
      store.transitionTask(task.id, { status: "submitted" }, context()),
      "TASK_TRANSITION_INVALID",
      409,
    );
    await expectStoreError(
      store.transitionTask(task.id, { status: "ready" }, context()),
      "TASK_TRANSITION_INVALID",
      409,
    );

    // draft→in_progress is invalid on a fresh task.
    const fresh = (await store.createTask(goal.id, space.id, { title: "Fresh draft" }, context())).data;
    await expectStoreError(
      store.transitionTask(fresh.id, { status: "in_progress" }, context()),
      "TASK_TRANSITION_INVALID",
      409,
    );

    await expectStoreError(
      store.transitionTask(UNKNOWN_UUID, { status: "ready" }, context()),
      "TASK_NOT_FOUND",
      404,
    );

    // The allowed chain ready→in_progress→blocked→ready→in_progress→canceled works in memory.
    const inProgress = await store.transitionTask(task.id, { status: "in_progress" }, context());
    expect(inProgress.data.status).toBe("in_progress");
    const blocked = await store.transitionTask(task.id, { status: "blocked" }, context());
    expect(blocked.data.status).toBe("blocked");
    const back = await store.transitionTask(task.id, { status: "ready" }, context());
    expect(back.data.status).toBe("ready");
    await store.transitionTask(task.id, { status: "in_progress" }, context());
    const canceled = await store.transitionTask(task.id, { status: "canceled" }, context());
    expect(canceled.data.status).toBe("canceled");

    const events = await store.listEvents(goal.id, 0, 500);
    expect(events.events.every((event) => event.simulated)).toBe(true);
    expect(
      events.events.filter(
        (event) => event.event_type === "task.transitioned" && event.aggregate_id === task.id,
      ),
    ).toHaveLength(6);
  });

  it("keeps the blocked→ready guard in memory and replays idempotent transitions", async () => {
    const store = getStore();
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const ddSpace = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const secSpace = (await store.createSourceSpace(goal.id, SECOND_SPACE_INPUT, context())).data;
    const task = (await store.createTask(goal.id, ddSpace.id, { title: "Blocked by coordination" }, context())).data;
    const request = (
      await store.createCoordinationRequest(
        {
          goal_id: goal.id,
          requester_space_id: secSpace.id,
          target_space_id: ddSpace.id,
          type: "input_required",
          title: "Provide retention terms",
          description: "Retention period is not stated.",
          required_output: { kind: "source_document_or_explicit_gap" },
        },
        context(),
      )
    ).data;
    const dependency = await store.createDependency(
      goal.id,
      {
        dependent_task_id: task.id,
        prerequisite_type: "coordination_request",
        prerequisite_id: request.id,
      },
      context(),
    );
    expect(dependency.data.state).toBe("pending");

    // createDependency blocked the task: blocked→ready is refused while the dependency is pending.
    const view = await store.getSpaceView(goal.id);
    const blockedTask = (view?.topology.tasks as Array<{ id: string; status: string }>).find(
      (candidate) => candidate.id === task.id,
    );
    expect(blockedTask?.status).toBe("blocked");
    await expectStoreError(
      store.transitionTask(task.id, { status: "ready" }, context()),
      "TASK_STILL_BLOCKED",
      409,
    );

    // Replay/idempotency: a draft→ready transition on a second task replays the stored result.
    const other = (await store.createTask(goal.id, ddSpace.id, { title: "Idempotent task" }, context())).data;
    const replayCtx = context({ idempotencyKey: "gap-mock-replay-key-0001" });
    const first = await store.transitionTask(other.id, { status: "ready" }, replayCtx);
    const replay = await store.transitionTask(other.id, { status: "ready" }, replayCtx);
    expect(replay.data.id).toBe(first.data.id);
    expect(replay.data.status).toBe("ready");
    expect(replay.event.event_id).toBe(first.event.event_id);
    await expectStoreError(
      store.transitionTask(other.id, { status: "blocked" }, replayCtx),
      "IDEMPOTENCY_KEY_REUSED",
      409,
    );

    // Resolving the request satisfies the dependency and unblocks the task.
    await store.respondToCoordinationRequest(
      request.id,
      { response_text: "Retention terms supplied.", resolve: true },
      context(),
    );
    const resolvedView = await store.getSpaceView(goal.id);
    const unblocked = (resolvedView?.topology.tasks as Array<{ id: string; status: string }>).find(
      (candidate) => candidate.id === task.id,
    );
    expect(unblocked?.status).toBe("ready");
  });

  it("always answers TASK_NOT_COMPLETABLE for submitted→completed (no artifact versions in mock)", async () => {
    const store = getStore();
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const task = (await store.createTask(goal.id, space.id, { title: "Submit me" }, context())).data;

    await store.transitionTask(task.id, { status: "ready" }, context());
    await store.transitionTask(task.id, { status: "in_progress" }, context());
    await store.transitionTask(task.id, { status: "submitted" }, context());

    await expectStoreError(
      store.transitionTask(task.id, { status: "completed" }, context()),
      "TASK_NOT_COMPLETABLE",
      409,
    );

    // The refused transition left the task submitted.
    const view = await store.getSpaceView(goal.id);
    const submittedTask = (view?.topology.tasks as Array<{ id: string; status: string }>).find(
      (candidate) => candidate.id === task.id,
    );
    expect(submittedTask?.status).toBe("submitted");
  });

  it("never fabricates a dossier: assembleDecisionDossier 409, getDecisionDossier null", async () => {
    const store = getStore();
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    await store.createTask(goal.id, space.id, { title: "Some task" }, context());

    await expect(store.getDecisionDossier(goal.id)).resolves.toBeNull();
    await expectStoreError(
      store.assembleDecisionDossier(goal.id, {}, context()),
      "DOSSIER_NOT_COMPOSABLE",
      409,
    );
    await expectStoreError(
      store.assembleDecisionDossier(UNKNOWN_UUID, {}, context()),
      "DOSSIER_NOT_COMPOSABLE",
      409,
    );
    await expect(store.getDecisionDossier(UNKNOWN_UUID)).resolves.toBeNull();
  });
});
