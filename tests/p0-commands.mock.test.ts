/**
 * Mock-mode parity tests for the P0 commands (lib/store/mock-store.ts).
 *
 * The mock store models goals, source spaces, coordination requests, tasks, dependencies
 * and mandates in memory with the same StoreError codes and HTTP statuses as the live
 * store, so routes behave identically in MOCK MODE. It seeds a minimal fictional demo
 * principal registry (mock owner + demo agent) so mandate subject existence/type checks
 * match the live store. Two things are honestly NOT modelled by the mock and therefore
 * not asserted here: memberships (assignee checks, ASSIGNEE_NOT_MEMBER) and artifact
 * versions (submitArtifactVersion answers 404; asExecutionStore stays null).
 */

import { beforeEach, describe, expect, it } from "vitest";
import { resetMockStore } from "../lib/store/mock-store";
import { getStore } from "../lib/store";
import { StoreError, asExecutionStore } from "../lib/store/types";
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
const AGENT_PRINCIPAL = "00000000-0000-4000-8000-000000000003";
const ORG_ID = "00000000-0000-4000-8000-000000000001";

let keyCounter = 0;
function nextKey(): string {
  keyCounter += 1;
  return `p0-mock-key-${keyCounter}-${crypto.randomUUID().slice(0, 8)}`;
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

describe("mock store — P0 command parity", () => {
  beforeEach(() => {
    resetMockStore();
  });

  it("keeps asExecutionStore(mock) null and submitArtifactVersion 404 (no versions are modelled)", async () => {
    expect(asExecutionStore(getStore())).toBeNull();
    await expectStoreError(
      getStore().submitArtifactVersion(UNKNOWN_UUID, context()),
      "ARTIFACT_VERSION_NOT_FOUND",
      404,
    );
  });

  it("creates mandates and tasks with the same guards as the live store", async () => {
    const store = getStore();
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const otherGoal = (
      await store.createGoal({ ...GOAL_INPUT, title: "Other fictional goal" }, context())
    ).data;
    const otherGoalSpace = (await store.createSourceSpace(otherGoal.id, SPACE_INPUT, context())).data;
    const secondSpace = (
      await store.createSourceSpace(goal.id, SECOND_SPACE_INPUT, context())
    ).data;

    const mandate = (
      await store.createMandate(
        goal.id,
        space.id,
        { subject_principal_id: AGENT_PRINCIPAL, allowed_operations: ["task.execute"] },
        context(),
      )
    ).data;
    expect(mandate.status).toBe("active");
    expect(mandate.simulated).toBe(true);
    expect(mandate.issued_by_principal_id).toBe(HUMAN_PRINCIPAL);

    const task = await store.createTask(
      goal.id,
      space.id,
      {
        title: "Due diligence findings — vendor packet",
        description: "Assess the assigned criteria against the supplied packet.",
        mandate_id: mandate.id,
        acceptance_criteria: [
          { id: "retention_deletion", title: "Retention and deletion", mandatory: true },
        ],
        priority: "high",
      },
      context(),
    );
    expect(task.data.status).toBe("draft");
    expect(task.data.mandate_id).toBe(mandate.id);
    expect(task.data.simulated).toBe(true);
    expect(task.data.acceptance_criteria).toEqual([
      { id: "retention_deletion", title: "Retention and deletion", mandatory: true },
    ]);
    expect(task.event.event_type).toBe("task.created");
    expect(task.event.simulated).toBe(true);
    expect(task.event.data).toMatchObject({
      goal_id: goal.id,
      source_space_id: space.id,
      task_id: task.data.id,
      title: task.data.title,
      status: "draft",
    });

    await expectStoreError(
      store.createTask(UNKNOWN_UUID, space.id, { title: "No goal" }, context()),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createTask(goal.id, UNKNOWN_UUID, { title: "No space" }, context()),
      "SOURCE_SPACE_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createTask(goal.id, otherGoalSpace.id, { title: "Wrong goal" }, context()),
      "SOURCE_SPACE_GOAL_MISMATCH",
      422,
    );
    await expectStoreError(
      store.createTask(goal.id, secondSpace.id, { title: "Wrong space", mandate_id: mandate.id }, context()),
      "MANDATE_SCOPE_DENIED",
      422,
    );
    await expectStoreError(
      store.createTask(goal.id, space.id, { title: "Unknown mandate", mandate_id: UNKNOWN_UUID }, context()),
      "MANDATE_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createMandate(goal.id, space.id, { subject_principal_id: UNKNOWN_UUID }, context()),
      "PRINCIPAL_NOT_FOUND",
      404,
    );

    const events = await store.listEvents(goal.id, 0, 100);
    expect(events.events.map((event) => event.event_type)).toContain("mandate.issued");
    expect(events.events.every((event) => event.simulated)).toBe(true);
  });

  it("creates dependencies, blocks tasks and detects cycles in memory", async () => {
    const store = getStore();
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const taskX = (await store.createTask(goal.id, space.id, { title: "X" }, context())).data;
    const taskY = (await store.createTask(goal.id, space.id, { title: "Y" }, context())).data;

    const dependency = await store.createDependency(
      goal.id,
      { dependent_task_id: taskX.id, prerequisite_type: "task", prerequisite_id: taskY.id },
      context(),
    );
    expect(dependency.data.state).toBe("pending");
    expect(dependency.data.dependency_kind).toBe("required");
    expect(dependency.data.simulated).toBe(true);
    expect(dependency.event.event_type).toBe("dependency.created");

    await expectStoreError(
      store.createDependency(
        goal.id,
        { dependent_task_id: taskY.id, prerequisite_type: "task", prerequisite_id: taskX.id },
        context(),
      ),
      "DEPENDENCY_CYCLE",
      422,
    );
    await expectStoreError(
      store.createDependency(
        goal.id,
        { dependent_task_id: taskX.id, prerequisite_type: "task", prerequisite_id: UNKNOWN_UUID },
        context(),
      ),
      "PREREQUISITE_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createDependency(
        goal.id,
        { dependent_task_id: UNKNOWN_UUID, prerequisite_type: "task", prerequisite_id: taskY.id },
        context(),
      ),
      "TASK_NOT_FOUND",
      404,
    );

    const view = await store.getSpaceView(goal.id);
    const tasks = view?.topology.tasks as Array<{ id: string; status: string }>;
    expect(tasks.find((task) => task.id === taskX.id)?.status).toBe("blocked");
    expect(tasks.find((task) => task.id === taskY.id)?.status).toBe("draft");
    expect((view?.topology.dependencies as unknown[]).length).toBe(1);
    expect(view?.metrics.blocked_duration.state).toBe("measured");
    expect(view?.metrics.blocked_duration.sample_size).toBe(1);
    expect(view?.metrics.blocked_duration.denominator).toBe(1);
  });

  it("runs the coordination lifecycle: acknowledge, respond+resolve (unblocks), decline", async () => {
    const store = getStore();
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const ddSpace = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const secSpace = (await store.createSourceSpace(goal.id, SECOND_SPACE_INPUT, context())).data;
    const task = (
      await store.createTask(goal.id, ddSpace.id, { title: "Blocked by coordination" }, context())
    ).data;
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

    const acknowledged = await store.acknowledgeCoordinationRequest(request.id, context());
    expect(acknowledged.data.state).toBe("acknowledged");
    expect(acknowledged.data.acknowledged_at).not.toBeNull();
    expect(acknowledged.data.simulated).toBe(true);
    expect(acknowledged.event.event_type).toBe("coordination_request.acknowledged");
    expect(acknowledged.event.simulated).toBe(true);
    await expectStoreError(
      store.acknowledgeCoordinationRequest(request.id, context()),
      "COORDINATION_REQUEST_NOT_ACKNOWLEDGEABLE",
      409,
    );
    await expectStoreError(
      store.acknowledgeCoordinationRequest(UNKNOWN_UUID, context()),
      "COORDINATION_REQUEST_NOT_FOUND",
      404,
    );

    const acknowledgedLatency = await store.getSpaceView(goal.id);
    expect(acknowledgedLatency?.metrics.acknowledgement_latency.state).toBe("measured");
    expect(acknowledgedLatency?.metrics.acknowledgement_latency.sample_size).toBe(1);
    expect(acknowledgedLatency?.metrics.acknowledgement_latency.denominator).toBe(1);

    const responded = await store.respondToCoordinationRequest(
      request.id,
      { response_text: "Retention terms supplied.", resolve: true },
      context(),
    );
    expect(responded.data.response_kind).toBe("response");
    expect(responded.data.request_id).toBe(request.id);
    expect(responded.data.responder_principal_id).toBe(HUMAN_PRINCIPAL);
    expect(responded.data.simulated).toBe(true);

    const resolvedView = await store.getSpaceView(goal.id);
    const resolvedRequest = resolvedView?.coordination.requests.find((r) => r.id === request.id);
    expect(resolvedRequest?.state).toBe("resolved");
    expect(resolvedRequest?.resolved_at).not.toBeNull();
    const resolvedDependency = (resolvedView?.topology.dependencies ?? []) as Array<{
      id: string;
      state: string;
    }>;
    expect(resolvedDependency.find((dep) => dep.id === dependency.data.id)?.state).toBe("satisfied");
    const unblockedTask = (resolvedView?.topology.tasks as Array<{ id: string; status: string }>).find(
      (candidate) => candidate.id === task.id,
    );
    expect(unblockedTask?.status).toBe("ready");

    const ledger = await store.listEvents(goal.id, 0, 500);
    const types = ledger.events.map((event) => event.event_type);
    expect(types).toContain("coordination_request.responded");
    expect(types).toContain("coordination_request.resolved");
    expect(types).toContain("task.unblocked");

    // Decline path on a second request.
    const secondRequest = (
      await store.createCoordinationRequest(
        {
          goal_id: goal.id,
          requester_space_id: secSpace.id,
          target_space_id: ddSpace.id,
          type: "clarification",
          title: "Clarify subprocessor notice",
          description: "Notice period for subprocessor changes is unclear.",
          required_output: { kind: "answer" },
        },
        context(),
      )
    ).data;
    const declined = await store.declineCoordinationRequest(secondRequest.id, { reason: "Answered elsewhere." }, context());
    expect(declined.data.state).toBe("declined");
    expect(declined.event.event_type).toBe("coordination_request.declined");
    await expectStoreError(
      store.respondToCoordinationRequest(secondRequest.id, { response_text: "Too late." }, context()),
      "COORDINATION_REQUEST_NOT_RESPONDABLE",
      409,
    );

    // Evidence completeness honestly reports no_data: the mock models no evidence rows.
    expect(resolvedView?.metrics.evidence_completeness.state).toBe("no_data");
  });
});
