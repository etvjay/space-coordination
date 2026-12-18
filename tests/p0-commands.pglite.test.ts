/**
 * P0 command + execution-surface integration tests for the LIVE store against the real
 * migrations (PGlite harness, tests/helpers/pglite.ts).
 *
 * Covers the Phase-3/4 P0 store layer (lib/store/live-store.ts):
 *   - createTask / createDependency / createMandate with the documented guard rails
 *     (scope, mandate denial, assignee-membership trigger mapping, DEPENDENCY_CYCLE);
 *   - the coordination lifecycle commands (acknowledge / respond+resolve / decline),
 *     including dependency satisfaction and task.unblocked;
 *   - the FULL execution chain through the real orchestrator
 *     (lib/execution/orchestrator.ts) with a mock Fireworks transport:
 *     goal → space → mandate → task → execution → draft version + evidence (one VALID row,
 *     one out-of-range INVALID row proving migration 002 lets candidate rows be stored) →
 *     submit → deterministic verification (invalid candidate recorded as failing) →
 *     human acceptance;
 *   - the enriched getSpaceView: real tasks, dependencies and the three measured metrics.
 *
 * All demo data is fictional and labelled (simulated: false records come from the real
 * Postgres rows; the Fireworks transport is the test double from tests/helpers/mock-transport).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFireworksClient } from "../lib/fireworks/client";
import type { FireworksTransport } from "../lib/fireworks/client";
import {
  recordAcceptanceDecision,
  runDeterministicVerification,
  runDueDiligenceExecution,
} from "../lib/execution/orchestrator";
import { createLiveStore, liveStore } from "../lib/store/live-store";
import { asExecutionStore, StoreError } from "../lib/store/types";
import type {
  CommandContext,
  ExecutionStore,
  SpaceCoordStore,
} from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_AGENT_ID,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";
import {
  FIXTURE_DOCUMENT_IDS,
  FIXTURE_FILES,
  INITIAL_PACKET_KEYS,
  SAMPLE_AGENT_RESPONSE,
  loadFixturePack,
  type FixtureKey,
} from "./helpers/fixtures";
import {
  completionEnvelope,
  createMockTransport,
  jsonHttpResponse,
} from "./helpers/mock-transport";

const GOAL_INPUT = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment for the stated business use.",
  constraints: ["Use only the supplied fictional vendor packet."],
  definition_of_done: [
    { id: "retention_deletion", title: "Retention period and post-termination deletion", mandatory: true },
    { id: "subprocessors", title: "Subprocessor disclosure and change notification", mandatory: true },
    { id: "data_residency", title: "Documented storage/processing region", mandatory: true },
    { id: "incident_notice", title: "Incident notification commitment", mandatory: true },
    { id: "security_assurance", title: "Available independent security assurance", mandatory: true },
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

let keyCounter = 0;
function nextKey(prefix = "p0-key"): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}-${crypto.randomUUID().slice(0, 8)}`;
}

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    principalId: TEST_OWNER_ID,
    organizationId: TEST_ORG_ID,
    simulated: false,
    idempotencyKey: nextKey(),
    traceId: crypto.randomUUID(),
    ...overrides,
  };
}

async function expectStoreError(
  promise: Promise<unknown>,
  code: string,
  httpStatus: number,
): Promise<StoreError> {
  await expect(promise).rejects.toBeInstanceOf(StoreError);
  try {
    await promise;
  } catch (error) {
    const storeError = error as StoreError;
    expect(storeError.code).toBe(code);
    expect(storeError.httpStatus).toBe(httpStatus);
    return storeError;
  }
  throw new Error("expected rejection");
}

/** Narrows a live store to the execution surface, failing loudly when it is absent. */
function narrow(store: SpaceCoordStore): ExecutionStore {
  const narrowed = asExecutionStore(store);
  if (!narrowed) throw new Error("live store does not implement the ExecutionStore surface");
  return narrowed;
}

function successTransport(
  content: unknown,
  options: { id?: string } = {},
): { transport: FireworksTransport; calls: unknown[] } {
  const handle = createMockTransport(() =>
    jsonHttpResponse(completionEnvelope(typeof content === "string" ? content : JSON.stringify(content), {
      id: options.id ?? "chatcmpl-p0-0001",
    })),
  );
  return { transport: handle.transport, calls: handle.calls };
}

function testClient(transport: FireworksTransport) {
  return createFireworksClient({
    apiKey: "test-only-key",
    baseUrl: "https://fireworks.test/inference/v1",
    model: "auto",
    transport,
    sleep: async () => {},
    random: () => 0,
    now: () => 0,
  });
}

let harness: PgliteHarness;
let store: SpaceCoordStore;

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  store = createLiveStore(harness.db);
});

afterEach(async () => {
  await harness.close();
});

// ---------------------------------------------------------------------------
// createTask / createMandate
// ---------------------------------------------------------------------------

describe("createTask and createMandate (live store, P0 commands)", () => {
  it("creates a draft task with a mandate and emits task.created", async () => {
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const mandate = (
      await store.createMandate(
        goal.id,
        space.id,
        {
          subject_principal_id: TEST_AGENT_ID,
          allowed_operations: ["task.read", "task.execute", "artifact.create"],
          allowed_models: ["auto"],
        },
        context(),
      )
    ).data;
    expect(mandate.status).toBe("active");
    expect(mandate.subject_principal_id).toBe(TEST_AGENT_ID);
    expect(mandate.issued_by_principal_id).toBe(TEST_OWNER_ID);
    expect(mandate.source_space_id).toBe(space.id);
    expect(mandate.allowed_operations).toEqual(["task.read", "task.execute", "artifact.create"]);
    expect(mandate.simulated).toBe(false);

    const taskResult = await store.createTask(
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
    expect(taskResult.data.status).toBe("draft");
    expect(taskResult.data.source_space_id).toBe(space.id);
    expect(taskResult.data.goal_id).toBe(goal.id);
    expect(taskResult.data.organization_id).toBe(TEST_ORG_ID);
    expect(taskResult.data.mandate_id).toBe(mandate.id);
    expect(taskResult.data.priority).toBe("high");
    expect(taskResult.data.assignee_principal_id).toBeNull();
    expect(taskResult.data.acceptance_criteria).toEqual([
      { id: "retention_deletion", title: "Retention and deletion", mandatory: true },
    ]);
    expect(taskResult.data.simulated).toBe(false);
    expect(taskResult.event.event_type).toBe("task.created");
    expect(taskResult.event.event_seq).toBeGreaterThan(0);
    expect(taskResult.event.data).toMatchObject({
      goal_id: goal.id,
      source_space_id: space.id,
      task_id: taskResult.data.id,
      title: taskResult.data.title,
      status: "draft",
    });

    const events = await store.listEvents(goal.id, 0, 100);
    expect(events.events.map((event) => event.event_type)).toContain("mandate.issued");
  });

  it("enforces goal, space, mandate and assignee guards with stable StoreError codes", async () => {
    const goalA = (await store.createGoal(GOAL_INPUT, context())).data;
    const goalB = (await store.createGoal({ ...GOAL_INPUT, title: "Other Goal" }, context())).data;
    const spaceA = (await store.createSourceSpace(goalA.id, SPACE_INPUT, context())).data;
    const spaceB = (
      await store.createSourceSpace(goalA.id, { ...SPACE_INPUT, name: "Second space" }, context())
    ).data;
    const spaceOtherGoal = (await store.createSourceSpace(goalB.id, SPACE_INPUT, context())).data;
    const mandateA = (
      await store.createMandate(
        goalA.id,
        spaceA.id,
        { subject_principal_id: TEST_AGENT_ID },
        context(),
      )
    ).data;

    await expectStoreError(
      store.createTask(UNKNOWN_UUID, spaceA.id, { title: "No goal" }, context()),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createTask(goalA.id, UNKNOWN_UUID, { title: "No space" }, context()),
      "SOURCE_SPACE_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createTask(goalA.id, spaceOtherGoal.id, { title: "Wrong goal" }, context()),
      "SOURCE_SPACE_GOAL_MISMATCH",
      422,
    );
    await expectStoreError(
      store.createTask(goalA.id, spaceB.id, { title: "Wrong space", mandate_id: mandateA.id }, context()),
      "MANDATE_SCOPE_DENIED",
      422,
    );
    await expectStoreError(
      store.createTask(goalA.id, spaceA.id, { title: "Unknown mandate", mandate_id: UNKNOWN_UUID }, context()),
      "MANDATE_NOT_FOUND",
      404,
    );

    // Revoked mandate: seed via SQL so no extra command surface is needed.
    await harness.db.query("update mandates set status = 'revoked', revoked_at = now() where id = $1", [
      mandateA.id,
    ]);
    await expectStoreError(
      store.createTask(goalA.id, spaceA.id, { title: "Revoked mandate", mandate_id: mandateA.id }, context()),
      "MANDATE_NOT_ACTIVE",
      422,
    );

    // Assignee must hold an active membership (task_assignee_membership_guard → ASSIGNEE_NOT_MEMBER).
    await expectStoreError(
      store.createTask(
        goalA.id,
        spaceA.id,
        { title: "Unassigned member", assignee_principal_id: TEST_AGENT_ID },
        context(),
      ),
      "ASSIGNEE_NOT_MEMBER",
      422,
    );
    await harness.db.query(
      `insert into memberships (organization_id, goal_id, principal_id, role, granted_by_principal_id)
       values ($1, $2, $3, 'contributor', $4)`,
      [TEST_ORG_ID, goalA.id, TEST_AGENT_ID, TEST_OWNER_ID],
    );
    const assigned = await store.createTask(
      goalA.id,
      spaceA.id,
      { title: "Assigned member", assignee_principal_id: TEST_AGENT_ID },
      context(),
    );
    expect(assigned.data.assignee_principal_id).toBe(TEST_AGENT_ID);
  });

  it("enforces mandate subject guards: principal must exist and be an agent", async () => {
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    await expectStoreError(
      store.createMandate(goal.id, space.id, { subject_principal_id: UNKNOWN_UUID }, context()),
      "PRINCIPAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createMandate(goal.id, space.id, { subject_principal_id: TEST_OWNER_ID }, context()),
      "MANDATE_SUBJECT_MUST_BE_AGENT",
      422,
    );
    await expectStoreError(
      store.createMandate(UNKNOWN_UUID, space.id, { subject_principal_id: TEST_AGENT_ID }, context()),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createMandate(goal.id, UNKNOWN_UUID, { subject_principal_id: TEST_AGENT_ID }, context()),
      "SOURCE_SPACE_NOT_FOUND",
      404,
    );
  });

  it("replays a createTask command for a repeated idempotency key without duplicate rows", async () => {
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const ctx = context({ idempotencyKey: "p0-task-replay-0001" });
    const input = { title: "Replayed task", description: "Same body, same key." };

    const first = await store.createTask(goal.id, space.id, input, ctx);
    const replay = await store.createTask(goal.id, space.id, input, ctx);
    expect(replay.data.id).toBe(first.data.id);
    expect(replay.event.event_id).toBe(first.event.event_id);

    const rows = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from tasks where title = $1",
      [input.title],
    );
    expect(rows.rows[0]?.count).toBe(1);

    await expectStoreError(
      store.createTask(goal.id, space.id, { ...input, title: "Different body same key" }, ctx),
      "IDEMPOTENCY_KEY_REUSED",
      409,
    );
  });
});

// ---------------------------------------------------------------------------
// createDependency
// ---------------------------------------------------------------------------

describe("createDependency (live store, P0 command)", () => {
  it("creates a required dependency, blocks the dependent task and emits both events", async () => {
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const taskX = (
      await store.createTask(goal.id, space.id, { title: "Dependent task" }, context())
    ).data;
    const taskY = (
      await store.createTask(goal.id, space.id, { title: "Prerequisite task" }, context())
    ).data;

    const dependency = await store.createDependency(
      goal.id,
      {
        dependent_task_id: taskX.id,
        prerequisite_type: "task",
        prerequisite_id: taskY.id,
      },
      context(),
    );
    expect(dependency.data.state).toBe("pending");
    expect(dependency.data.dependency_kind).toBe("required");
    expect(dependency.data.dependent_task_id).toBe(taskX.id);
    expect(dependency.data.prerequisite_id).toBe(taskY.id);
    expect(dependency.data.goal_id).toBe(goal.id);
    expect(dependency.data.simulated).toBe(false);
    expect(dependency.event.event_type).toBe("dependency.created");

    const narrowed = narrow(store);
    expect((await narrowed.getTask(goal.id, space.id, taskX.id))?.status).toBe("blocked");
    expect((await narrowed.getTask(goal.id, space.id, taskY.id))?.status).toBe("draft");

    const ledger = await store.listEvents(goal.id, 0, 100);
    const types = ledger.events.map((event) => event.event_type);
    expect(types).toContain("task.blocked");
    expect(types.indexOf("dependency.created")).toBeLessThan(types.indexOf("task.blocked"));

    // Replay: same key + body → same row, no duplicate.
    const ctx = context({ idempotencyKey: "p0-dep-replay-0001" });
    const depInput = {
      dependent_task_id: taskX.id,
      prerequisite_type: "task" as const,
      prerequisite_id: taskY.id,
    };
    const first = await store.createDependency(goal.id, depInput, ctx);
    await harness.db.query("delete from dependencies where id = $1", [first.data.id]);
    const replay = await store.createDependency(goal.id, depInput, ctx);
    expect(replay.data.id).toBe(first.data.id);
  });

  it("maps the DB integrity guard to StoreError codes: cycle, scope, missing prerequisite", async () => {
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const otherGoal = (await store.createGoal({ ...GOAL_INPUT, title: "Other Goal" }, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const otherSpace = (await store.createSourceSpace(otherGoal.id, SPACE_INPUT, context())).data;
    const taskX = (await store.createTask(goal.id, space.id, { title: "X" }, context())).data;
    const taskY = (await store.createTask(goal.id, space.id, { title: "Y" }, context())).data;
    const otherTask = (
      await store.createTask(otherGoal.id, otherSpace.id, { title: "Other goal task" }, context())
    ).data;

    await store.createDependency(
      goal.id,
      { dependent_task_id: taskX.id, prerequisite_type: "task", prerequisite_id: taskY.id },
      context(),
    );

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
        { dependent_task_id: taskX.id, prerequisite_type: "task", prerequisite_id: otherTask.id },
        context(),
      ),
      "DEPENDENCY_SCOPE",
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
        {
          dependent_task_id: taskX.id,
          prerequisite_type: "artifact_version",
          prerequisite_id: UNKNOWN_UUID,
        },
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

    // An informational dependency never blocks the dependent task.
    const taskW = (await store.createTask(goal.id, space.id, { title: "W" }, context())).data;
    await store.createDependency(
      goal.id,
      {
        dependent_task_id: taskW.id,
        prerequisite_type: "task",
        prerequisite_id: taskY.id,
        dependency_kind: "informational",
      },
      context(),
    );
    const narrowed = narrow(store);
    expect((await narrowed.getTask(goal.id, space.id, taskW.id))?.status).toBe("draft");
  });
});

// ---------------------------------------------------------------------------
// Full P0 chain: coordination lifecycle + execution surface + space view
// ---------------------------------------------------------------------------

describe("P0 chain: coordination lifecycle, execution, verification, acceptance, space view", () => {
  it("answers 501-shaped narrowing honestly: the live store DOES implement ExecutionStore", () => {
    expect(asExecutionStore(liveStore)).not.toBeNull();
    expect(asExecutionStore(store)).not.toBeNull();
    // The mock store models goals/spaces/documents only (mock parity, other commands).
  });

  it("runs the full chain and computes real metrics in getSpaceView", async () => {
    const narrowed = narrow(store);

    // 1. Goal + two spaces (coordination requests are cross-space).
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const ddSpace = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const secSpace = (
      await store.createSourceSpace(goal.id, SECOND_SPACE_INPUT, context())
    ).data;

    // 2. Agent mandate in the due diligence space.
    const mandate = (
      await store.createMandate(
        goal.id,
        ddSpace.id,
        {
          subject_principal_id: TEST_AGENT_ID,
          allowed_operations: ["task.read", "task.execute", "artifact.create", "artifact.submit"],
        },
        context(),
      )
    ).data;

    // 3. Tasks: A plain, B carrying the mandate (B will be executed).
    const taskA = (
      await store.createTask(goal.id, ddSpace.id, { title: "Reference task" }, context())
    ).data;
    const taskB = (
      await store.createTask(
        goal.id,
        ddSpace.id,
        {
          title: "Due diligence findings — vendor packet",
          description: "Assess the assigned criteria against the supplied packet and cite page-anchored evidence.",
          mandate_id: mandate.id,
        },
        context(),
      )
    ).data;

    // 4. Coordination request security → due diligence; B depends on it.
    const request = (
      await store.createCoordinationRequest(
        {
          goal_id: goal.id,
          requester_space_id: secSpace.id,
          target_space_id: ddSpace.id,
          type: "input_required",
          title: "Provide retention and deletion terms",
          description: "The supplied packet does not identify a retention period.",
          required_output: { kind: "source_document_or_explicit_gap" },
        },
        context(),
      )
    ).data;

    const dependency = await store.createDependency(
      goal.id,
      {
        dependent_task_id: taskB.id,
        prerequisite_type: "coordination_request",
        prerequisite_id: request.id,
      },
      context(),
    );
    expect((await narrowed.getTask(goal.id, ddSpace.id, taskB.id))?.status).toBe("blocked");

    // Blocked-duration metric is measured while B is blocked by the pending dependency.
    const blockedView = await store.getSpaceView(goal.id);
    expect(blockedView?.metrics.blocked_duration.state).toBe("measured");
    expect(blockedView?.metrics.blocked_duration.sample_size).toBe(1);
    expect(blockedView?.metrics.blocked_duration.denominator).toBe(1);
    expect(blockedView?.metrics.blocked_duration.value_seconds).not.toBeNull();
    expect(blockedView?.metrics.blocked_duration.freshness).not.toBeNull();

    // 5. Acknowledge → acknowledged; double-acknowledge is a 409.
    const acknowledged = await store.acknowledgeCoordinationRequest(request.id, context());
    expect(acknowledged.data.state).toBe("acknowledged");
    expect(acknowledged.data.acknowledged_at).not.toBeNull();
    expect(acknowledged.data.resolved_at).toBeNull();
    expect(acknowledged.event.event_type).toBe("coordination_request.acknowledged");
    expect(acknowledged.event.data).toMatchObject({
      request_id: request.id,
      from_state: "open",
      to_state: "acknowledged",
    });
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

    // Acknowledgement-latency metric is measured from the acknowledged request.
    const ackView = await store.getSpaceView(goal.id);
    expect(ackView?.metrics.acknowledgement_latency.state).toBe("measured");
    expect(ackView?.metrics.acknowledgement_latency.sample_size).toBe(1);
    expect(ackView?.metrics.acknowledgement_latency.denominator).toBe(1);
    expect((ackView?.metrics.acknowledgement_latency.value_seconds ?? -1)).toBeGreaterThanOrEqual(0);
    expect(ackView?.metrics.acknowledgement_latency.freshness).not.toBeNull();

    // 6. Respond with resolve: the dependency is satisfied and B unblocks (task.unblocked).
    const respondCtx = context({ idempotencyKey: "p0-respond-key-0001" });
    const responded = await store.respondToCoordinationRequest(
      request.id,
      { response_text: "Packet supplied via the due diligence space.", resolve: true },
      respondCtx,
    );
    expect(responded.data.response_kind).toBe("response");
    expect(responded.data.request_id).toBe(request.id);
    expect(responded.data.responder_principal_id).toBe(TEST_OWNER_ID);
    expect(responded.data.artifact_version_id).toBeNull();
    expect(responded.data.simulated).toBe(false);

    const afterRespondView = await store.getSpaceView(goal.id);
    const resolvedRequest = afterRespondView?.coordination.requests.find((r) => r.id === request.id);
    expect(resolvedRequest?.state).toBe("resolved");
    expect(resolvedRequest?.resolved_at).not.toBeNull();
    const resolvedDependency = (afterRespondView?.topology.dependencies ?? []) as Array<{
      id: string;
      state: string;
      resolved_at: string | null;
    }>;
    const resolved = resolvedDependency.find((dep) => dep.id === dependency.data.id);
    expect(resolved?.state).toBe("satisfied");
    expect(resolved?.resolved_at).not.toBeNull();
    expect((await narrowed.getTask(goal.id, ddSpace.id, taskB.id))?.status).toBe("ready");

    const unblockLedger = await store.listEvents(goal.id, 0, 500);
    const unblockTypes = unblockLedger.events.map((event) => event.event_type);
    expect(unblockTypes).toContain("coordination_request.responded");
    expect(unblockTypes).toContain("coordination_request.resolved");
    expect(unblockTypes).toContain("task.unblocked");
    expect(unblockTypes.indexOf("task.blocked")).toBeLessThan(
      unblockTypes.indexOf("task.unblocked"),
    );

    // Respond replay: same key + body → same response row, no duplicate rows.
    const replayed = await store.respondToCoordinationRequest(
      request.id,
      { response_text: "Packet supplied via the due diligence space.", resolve: true },
      respondCtx,
    );
    expect(replayed.data.id).toBe(responded.data.id);
    const responseRows = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from coordination_responses where request_id = $1",
      [request.id],
    );
    expect(responseRows.rows[0]?.count).toBe(2); // acknowledgement + response

    // 7. Decline path on a second request.
    const secondRequest = (
      await store.createCoordinationRequest(
        {
          goal_id: goal.id,
          requester_space_id: secSpace.id,
          target_space_id: ddSpace.id,
          type: "clarification",
          title: "Clarify subprocessor change notice",
          description: "The register does not state the notice period for subprocessor changes.",
          required_output: { kind: "answer" },
        },
        context(),
      )
    ).data;
    const declined = await store.declineCoordinationRequest(
      secondRequest.id,
      { reason: "The notice period is stated in the service terms, section Subprocessor changes." },
      context(),
    );
    expect(declined.data.state).toBe("declined");
    expect(declined.event.event_type).toBe("coordination_request.declined");
    await expectStoreError(
      store.respondToCoordinationRequest(secondRequest.id, { response_text: "Too late." }, context()),
      "COORDINATION_REQUEST_NOT_RESPONDABLE",
      409,
    );
    await expectStoreError(
      store.declineCoordinationRequest(secondRequest.id, { reason: "Already declined." }, context()),
      "COORDINATION_REQUEST_NOT_DECLINABLE",
      409,
    );

    // 8. Seed the fictional vendor packet as documents with extracted pages.
    const fixturePages = loadFixturePack(INITIAL_PACKET_KEYS);
    const createdDocumentIdByKey = new Map<FixtureKey, string>();
    let docIndex = 0;
    for (const key of INITIAL_PACKET_KEYS as FixtureKey[]) {
      docIndex += 1;
      const documentId = FIXTURE_DOCUMENT_IDS[key];
      const pages = fixturePages.filter((page) => page.document_id === documentId);
      const document = (
        await store.createDocument(
          goal.id,
          {
            source_space_id: ddSpace.id,
            original_filename: FIXTURE_FILES[key],
            content_type: "application/pdf",
            byte_size: 10_000 + docIndex,
            storage_key: `mock-memory:${TEST_ORG_ID}/goals/${goal.id}/documents/${docIndex}`,
            content_sha256: `${String(docIndex).padStart(2, "0")}`.padEnd(64, "0"),
          },
          context(),
        )
      ).data;
      createdDocumentIdByKey.set(key, document.id);
      await store.updateDocumentExtraction(document.id, {
        status: "completed",
        pages: pages.map((page) => ({ page_number: page.page_number, extracted_text: page.text })),
      });
    }

    // 9. Mock agent response, remapped to the created document ids, with one doctored
    //    out-of-range citation (incident_notice cites page 4; the fixture has pages 1-3).
    const sampleResponse = structuredClone(SAMPLE_AGENT_RESPONSE);
    const remapDocumentId = (fixtureId: string): string => {
      for (const [key, createdId] of createdDocumentIdByKey) {
        if (fixtureId === FIXTURE_DOCUMENT_IDS[key]) return createdId;
      }
      return fixtureId;
    };
    for (const result of sampleResponse.criteria_results) {
      for (const reference of result.evidence) {
        reference.document_id = remapDocumentId(reference.document_id);
      }
    }
    const incident = sampleResponse.criteria_results.find(
      (result) => result.criterion_id === "incident_notice",
    );
    expect(incident).toBeTruthy();
    (incident?.evidence[0] as { page_number: number }).page_number = 4;

    // 10. Execution through the real orchestrator with the mock Fireworks transport.
    const { transport, calls } = successTransport(sampleResponse);
    const outcome = await runDueDiligenceExecution({
      store: narrowed,
      client: testClient(transport),
      goalId: goal.id,
      sourceSpaceId: ddSpace.id,
      taskId: taskB.id,
      ctx: context(),
    });
    expect(outcome.kind).toBe("completed");
    if (outcome.kind !== "completed") return;
    expect(calls).toHaveLength(1);
    expect(outcome.execution.status).toBe("completed");
    expect(outcome.execution.provider).toBe("fireworks");
    expect(outcome.execution.model).toBe("deepseek-v4p1-flash-1214-ultrafast");
    expect(outcome.execution.cost_usd).toBe(0.00004);
    expect(outcome.execution.mandate_id).toBe(mandate.id);
    expect(outcome.execution.principal_id).toBe(TEST_AGENT_ID);
    expect(outcome.execution.simulated).toBe(false);
    expect(outcome.artifact_version.status).toBe("draft");
    expect(outcome.artifact_version.version_number).toBe(1);
    expect(outcome.evidence).toHaveLength(3);
    expect(
      outcome.events.map((event) => event.event_type),
    ).toEqual(
      expect.arrayContaining([
        "execution.created",
        "execution.started",
        "artifact.created",
        "artifact_version.created",
        "evidence.recorded",
        "execution.completed",
      ]),
    );

    // Migration 002 proof: the out-of-range candidate evidence row IS stored.
    const outOfRange = await harness.db.query<{ count: number }>(
      `select count(*)::int as count
         from evidence e
         join artifact_versions av on av.id = e.artifact_version_id
         join artifacts a on a.id = av.artifact_id
        where a.goal_id = $1 and e.page_number = 4`,
      [goal.id],
    );
    expect(outOfRange.rows[0]?.count).toBe(1);

    // 11. Deterministic verification records the invalid candidate as a FAILING finding.
    const versionId = outcome.artifact_version.id;
    const verification = await runDeterministicVerification({
      store: narrowed,
      artifactVersionId: versionId,
      ctx: context(),
    });
    expect(verification.result).toBe("failed");
    expect(verification.verification_run.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          criterion_id: "incident_notice",
          valid: false,
          failed_checks: expect.arrayContaining(["PAGE_OUT_OF_RANGE"]),
        }),
      ]),
    );
    expect(verification.evaluation.completeness.numerator).toBe(2);
    expect(verification.evaluation.completeness.denominator).toBe(5);

    // 12. Submit the version (draft → submitted; content becomes immutable).
    const submitted = await store.submitArtifactVersion(versionId, context());
    expect(submitted.data.status).toBe("submitted");
    expect(submitted.data.submitted_at).not.toBeNull();
    expect(submitted.event.event_type).toBe("artifact_version.submitted");
    expect(submitted.event.data).toMatchObject({
      version_id: versionId,
      artifact_id: outcome.artifact_version.artifact_id,
      version_number: 1,
    });
    await expectStoreError(
      store.submitArtifactVersion(versionId, context()),
      "ARTIFACT_VERSION_NOT_SUBMITTABLE",
      409,
    );
    await expectStoreError(
      store.submitArtifactVersion(UNKNOWN_UUID, context()),
      "ARTIFACT_VERSION_NOT_FOUND",
      404,
    );

    // 13. Human acceptance referencing the verification run advances the version status.
    const accepted = await recordAcceptanceDecision({
      store: narrowed,
      artifactVersionId: versionId,
      decision: "accepted",
      reason: "The cited source excerpts were checked against the stated criteria by a human reviewer.",
      verificationRunId: verification.verification_run.id,
      ctx: context(),
    });
    expect(accepted.acceptance.decision).toBe("accepted");
    expect(accepted.acceptance.reviewer_principal_id).toBe(TEST_OWNER_ID);
    expect(accepted.acceptance.verification_run_id).toBe(verification.verification_run.id);
    expect(accepted.artifact_version.status).toBe("accepted");

    // 14. Enriched space view: real topology and measured metrics from Postgres records.
    const view = await store.getSpaceView(goal.id);
    expect(view).not.toBeNull();
    if (!view) return;
    expect(view.backend).toBe("supabase");
    expect(view.simulated).toBe(false);
    expect(view.note).toMatch(/supabase/i);

    const tasks = view.topology.tasks as Array<{ id: string; status: string; source_space_id: string }>;
    expect(tasks.length).toBeGreaterThanOrEqual(2);
    expect(tasks.some((task) => task.id === taskA.id)).toBe(true);
    const viewTaskB = tasks.find((task) => task.id === taskB.id);
    expect(viewTaskB?.status).toBe("ready");
    expect(viewTaskB?.source_space_id).toBe(ddSpace.id);

    const dependencies = view.topology.dependencies as Array<{
      id: string;
      state: string;
      prerequisite_type: string;
    }>;
    expect(dependencies.length).toBeGreaterThanOrEqual(1);
    expect(
      dependencies.some(
        (dep) => dep.id === dependency.data.id && dep.state === "satisfied" && dep.prerequisite_type === "coordination_request",
      ),
    ).toBe(true);

    expect(view.metrics.acknowledgement_latency.state).toBe("measured");
    expect(view.metrics.acknowledgement_latency.sample_size).toBe(1);
    expect(view.metrics.acknowledgement_latency.denominator).toBe(1);

    expect(view.metrics.evidence_completeness.state).toBe("measured");
    expect(view.metrics.evidence_completeness.value_seconds).toBe(2);
    expect(view.metrics.evidence_completeness.denominator).toBe(5);
    expect(view.metrics.evidence_completeness.sample_size).toBe(3);
    expect(view.metrics.evidence_completeness.freshness).not.toBeNull();

    // Nothing is blocked any more: blocked_duration honestly reports no_data again.
    expect(view.metrics.blocked_duration.state).toBe("no_data");

    // 15. The ledger reconstructs the whole journey in order.
    const ledger = await store.listEvents(goal.id, 0, 500);
    const types = ledger.events.map((event) => event.event_type);
    const indexOf = (type: string) => types.indexOf(type);
    expect(indexOf("goal.created")).toBeLessThan(indexOf("mandate.issued"));
    expect(indexOf("mandate.issued")).toBeLessThan(indexOf("task.created"));
    expect(indexOf("task.blocked")).toBeLessThan(indexOf("coordination_request.acknowledged"));
    expect(indexOf("coordination_request.acknowledged")).toBeLessThan(
      indexOf("coordination_request.resolved"),
    );
    expect(indexOf("coordination_request.resolved")).toBeLessThan(indexOf("task.unblocked"));
    expect(indexOf("task.unblocked")).toBeLessThan(indexOf("execution.created"));
    expect(indexOf("execution.created")).toBeLessThan(indexOf("artifact_version.created"));
    expect(indexOf("artifact_version.created")).toBeLessThan(indexOf("verification_run.recorded"));
    expect(indexOf("verification_run.recorded")).toBeLessThan(indexOf("artifact_version.submitted"));
    expect(indexOf("artifact_version.submitted")).toBeLessThan(
      indexOf("acceptance.decision.recorded"),
    );
  });

  it("rejects a completion of a non-running execution and an unknown execution (409/404)", async () => {
    const narrowed = narrow(store);
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const mandate = (
      await store.createMandate(goal.id, space.id, { subject_principal_id: TEST_AGENT_ID }, context())
    ).data;
    const task = (
      await store.createTask(goal.id, space.id, { title: "Exec task", mandate_id: mandate.id }, context())
    ).data;

    await expectStoreError(
      narrowed.completeExecutionWithDraftVersion(UNKNOWN_UUID, {
        provider_request_id: null,
        served_model: null,
        finish_reason: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        duration_ms: null,
        artifact: {
          name: "x",
          artifact_type: "due_diligence_findings",
          content_type: "application/json",
          content_sha256: "a".repeat(64),
          content: {},
          source_refs: [],
        },
        evidence: [],
      }, context()),
      "EXECUTION_NOT_FOUND",
      404,
    );

    const created = await narrowed.createExecution(
      {
        task_id: task.id,
        mandate_id: mandate.id,
        agent_principal_id: TEST_AGENT_ID,
        provider: "fireworks",
        model: "auto",
        execution_mode: "inline",
      },
      context(),
    );
    expect(created.data.status).toBe("running");
    expect(created.data.started_at).not.toBeNull();
    expect(created.events.map((event) => event.event_type)).toEqual([
      "execution.created",
      "execution.started",
    ]);

    const failed = await narrowed.failExecution(
      created.data.id,
      { error_code: "FIREWORKS_HTTP_RETRYABLE", error_message_safe: "HTTP 500 after 3 attempts", duration_ms: 3000 },
      context(),
    );
    expect(failed.data.status).toBe("failed");
    expect(failed.data.error_code).toBe("FIREWORKS_HTTP_RETRYABLE");
    expect(failed.data.finished_at).not.toBeNull();

    await expectStoreError(
      narrowed.failExecution(created.data.id, {
        error_code: "X",
        error_message_safe: "Already failed.",
        duration_ms: 1,
      }, context()),
      "EXECUTION_STATE_INVALID",
      409,
    );
  });

  it("keeps acceptance guards: draft version, wrong verification run, agent reviewer", async () => {
    const narrowed = narrow(store);
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const mandate = (
      await store.createMandate(goal.id, space.id, { subject_principal_id: TEST_AGENT_ID }, context())
    ).data;
    const task = (
      await store.createTask(goal.id, space.id, { title: "Exec task", mandate_id: mandate.id }, context())
    ).data;
    // Task lifecycle commands beyond createTask are out of P0 scope: advance the draft to
    // ready directly, the same row staging tests/execution.db-triggers.pglite.test.ts uses
    // (the operator's ready transition; the orchestrator requires ready or in_progress).
    await harness.db.query("update tasks set status = 'ready' where id = $1", [task.id]);

    // Seed one real document with three pages so the sample response's citations
    // reference a document that exists — evidence.document_id keeps its FK; it is
    // out-of-range PAGES that migration 002 deliberately allows through unvalidated.
    const document = (
      await store.createDocument(
        goal.id,
        {
          source_space_id: space.id,
          original_filename: "fictional-vendor-overview.pdf",
          content_type: "application/pdf",
          byte_size: 4_242,
          storage_key: `mock-memory:${TEST_ORG_ID}/goals/${goal.id}/documents/1`,
          content_sha256: "01".padEnd(64, "0"),
        },
        context(),
      )
    ).data;
    await store.updateDocumentExtraction(document.id, {
      status: "completed",
      pages: [1, 2, 3].map((page_number) => ({
        page_number,
        extracted_text: `Fictional vendor packet page ${page_number} (demo data).`,
      })),
    });
    const remappedResponse = structuredClone(SAMPLE_AGENT_RESPONSE);
    for (const result of remappedResponse.criteria_results) {
      for (const reference of result.evidence) {
        reference.document_id = document.id;
      }
    }

    const { transport } = successTransport(remappedResponse);
    const outcome = await runDueDiligenceExecution({
      store: narrowed,
      client: testClient(transport),
      goalId: goal.id,
      sourceSpaceId: space.id,
      taskId: task.id,
      ctx: context(),
    });
    // The response's evidence rows cite the seeded fictional document, so the draft
    // version is created with real candidate evidence rows.
    expect(outcome.kind).toBe("completed");
    if (outcome.kind !== "completed") return;
    const versionId = outcome.artifact_version.id;

    // Draft version cannot be accepted.
    await expectStoreError(
      narrowed.recordAcceptance(
        versionId,
        { decision: "accepted", reason: "Attempt to accept a draft." },
        context(),
      ),
      "ARTIFACT_VERSION_STATE_INVALID",
      409,
    );

    await store.submitArtifactVersion(versionId, context());

    // Unknown verification run reference.
    await expectStoreError(
      narrowed.recordAcceptance(
        versionId,
        { decision: "accepted", reason: "Unknown run.", verification_run_id: UNKNOWN_UUID },
        context(),
      ),
      "ACCEPTANCE_VERIFICATION_MISMATCH",
      422,
    );

    // Agent reviewer is rejected by the store as defence in depth (route enforces first).
    await expectStoreError(
      narrowed.recordAcceptance(
        versionId,
        { decision: "accepted", reason: "Agent self-acceptance attempt." },
        context({ principalId: TEST_AGENT_ID }),
      ),
      "ACCEPTANCE_REVIEWER_NOT_HUMAN",
      403,
    );

    // Human acceptance without a run reference succeeds.
    const accepted = await narrowed.recordAcceptance(
      versionId,
      { decision: "revision_requested", reason: "Evidence coverage is insufficient; add source anchors." },
      context(),
    );
    expect(accepted.data.acceptance.decision).toBe("revision_requested");
    expect(accepted.data.artifact_version.status).toBe("revision_requested");
    expect(accepted.events.map((event) => event.event_type)).toContain(
      "acceptance.decision.recorded",
    );
  });
});
