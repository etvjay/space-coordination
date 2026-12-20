/**
 * Per-Space authorization boundary — live store against the real migrations.
 *
 * Memberships carry a Goal Space (goal_id) and optionally a Source Space (source_space_id).
 * A membership with a null source_space_id covers the whole Goal Space; one with a
 * source_space_id covers only that Source Space. lib/store/live-store.ts assertScope reads
 * the membership rows from the database on every command and answers 403 FORBIDDEN when no
 * grant covers the target, so:
 *   - a space-scoped member (space_lead / contributor / reviewer on space S) can write only
 *     inside S, never in a sibling space of the same Goal Space;
 *   - goal-wide commands (create Source Space, assemble dossier, unassigned document) need a
 *     goal-wide membership;
 *   - a goal-wide membership covers every Source Space of that goal;
 *   - a membership in another Goal Space of the same organization covers nothing here;
 *   - narrowing a membership takes effect on the next command (no token caching).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLiveStore } from "../lib/store/live-store";
import {
  asExecutionStore,
  StoreError,
  type CommandContext,
  type ExecutionStore,
  type SpaceCoordStore,
} from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_AGENT_ID,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";

const GOAL_INPUT = {
  title: "Scoped goal",
  objective: "Prove the per-Source-Space authorization boundary.",
  definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
};

const SPACE_INPUT = {
  name: "Scoped space",
  purpose: "A Source Space inside the goal.",
  responsibility_statement: "Own this space's work.",
};

let harness: PgliteHarness;
let store: SpaceCoordStore;
let execStore: ExecutionStore;

function ctx(principalId: string, organizationId: string = TEST_ORG_ID): CommandContext {
  return {
    principalId,
    organizationId,
    simulated: false,
    idempotencyKey: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  };
}

function fresh(context: CommandContext): CommandContext {
  return { ...context, idempotencyKey: crypto.randomUUID(), traceId: crypto.randomUUID() };
}

async function expectStoreError(promise: Promise<unknown>, code: string, httpStatus: number) {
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

interface World {
  goalId: string;
  space1: string;
  space2: string;
  mandate1: string;
  mandate2: string;
  task1: string;
  task2: string;
}

/** Owner (goal-wide) builds goal → two spaces → a mandate + task in each space. */
async function buildWorld(): Promise<World> {
  const owner = ctx(TEST_OWNER_ID);
  const goal = (await store.createGoal(GOAL_INPUT, fresh(owner))).data;
  const space1 = (await store.createSourceSpace(goal.id, { ...SPACE_INPUT, name: "Space 1" }, fresh(owner))).data;
  const space2 = (await store.createSourceSpace(goal.id, { ...SPACE_INPUT, name: "Space 2" }, fresh(owner))).data;
  const mandate1 = (
    await store.createMandate(goal.id, space1.id, { subject_principal_id: TEST_AGENT_ID }, fresh(owner))
  ).data;
  const mandate2 = (
    await store.createMandate(goal.id, space2.id, { subject_principal_id: TEST_AGENT_ID }, fresh(owner))
  ).data;
  const task1 = (
    await store.createTask(goal.id, space1.id, { title: "Task in space 1", mandate_id: mandate1.id }, fresh(owner))
  ).data;
  const task2 = (
    await store.createTask(goal.id, space2.id, { title: "Task in space 2", mandate_id: mandate2.id }, fresh(owner))
  ).data;
  return {
    goalId: goal.id,
    space1: space1.id,
    space2: space2.id,
    mandate1: mandate1.id,
    mandate2: mandate2.id,
    task1: task1.id,
    task2: task2.id,
  };
}

/** Adds an active human member with a role scoped to a Source Space (null = whole goal). */
async function addMember(goalId: string, sourceSpaceId: string | null, role: string): Promise<string> {
  const principalId = crypto.randomUUID();
  await harness.db.query(
    `insert into principals (id, organization_id, principal_type, display_name, auth_user_id)
     values ($1, $2, 'human', $3, $4)`,
    [principalId, TEST_ORG_ID, `Member ${role}`, crypto.randomUUID()],
  );
  await harness.db.query(
    `insert into memberships (organization_id, goal_id, source_space_id, principal_id, role, status, granted_by_principal_id)
     values ($1, $2, $3, $4, $5, 'active', $6)`,
    [TEST_ORG_ID, goalId, sourceSpaceId, principalId, role, TEST_OWNER_ID],
  );
  return principalId;
}

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  store = createLiveStore(harness.db);
  const narrowed = asExecutionStore(store);
  if (!narrowed) throw new Error("live store does not implement ExecutionStore");
  execStore = narrowed;
});

afterEach(async () => {
  await harness.close();
});

describe("per-Source-Space authorization (live store, real migrations)", () => {
  it("a space-scoped space_lead writes inside its Source Space and gets 403 everywhere else in the goal", async () => {
    const world = await buildWorld();
    const lead = await addMember(world.goalId, world.space1, "space_lead");
    const leadCtx = ctx(lead);

    // Inside its own Source Space: allowed.
    const ownTask = await store.createTask(
      world.goalId,
      world.space1,
      { title: "Lead task in space 1", mandate_id: world.mandate1 },
      fresh(leadCtx),
    );
    expect(ownTask.data.source_space_id).toBe(world.space1);
    const transitioned = await store.transitionTask(world.task1, { status: "ready" }, fresh(leadCtx));
    expect(transitioned.data.status).toBe("ready");
    const ownDoc = await store.createDocument(
      world.goalId,
      {
        source_space_id: world.space1,
        original_filename: "space-1-doc.pdf",
        content_type: "application/pdf",
        byte_size: 1024,
        storage_key: "mock-memory:space-1-doc",
        content_sha256: "a".repeat(64),
      },
      fresh(leadCtx),
    );
    expect(ownDoc.data.source_space_id).toBe(world.space1);

    // Sibling Source Space in the same goal: 403, nothing changes.
    await expectStoreError(
      store.createTask(world.goalId, world.space2, { title: "Lead task in space 2", mandate_id: world.mandate2 }, fresh(leadCtx)),
      "FORBIDDEN",
      403,
    );
    const task2Row = await harness.db.query<{ status: string }>("select status from tasks where id = $1", [world.task2]);
    expect(task2Row.rows[0]?.status).toBe("draft");
    await expectStoreError(store.transitionTask(world.task2, { status: "ready" }, fresh(leadCtx)), "FORBIDDEN", 403);
    await expectStoreError(
      store.createDocument(
        world.goalId,
        {
          source_space_id: world.space2,
          original_filename: "space-2-doc.pdf",
          content_type: "application/pdf",
          byte_size: 1024,
          storage_key: "mock-memory:space-2-doc",
          content_sha256: "b".repeat(64),
        },
        fresh(leadCtx),
      ),
      "FORBIDDEN",
      403,
    );
    await expectStoreError(
      store.createMandate(world.goalId, world.space2, { subject_principal_id: TEST_AGENT_ID }, fresh(leadCtx)),
      "FORBIDDEN",
      403,
    );

    // Goal-wide commands need a goal-wide membership.
    await expectStoreError(
      store.createSourceSpace(world.goalId, { ...SPACE_INPUT, name: "Space 3" }, fresh(leadCtx)),
      "FORBIDDEN",
      403,
    );
    await expectStoreError(store.assembleDecisionDossier(world.goalId, {}, fresh(leadCtx)), "FORBIDDEN", 403);
    await expectStoreError(
      store.createDocument(
        world.goalId,
        {
          original_filename: "unassigned.pdf",
          content_type: "application/pdf",
          byte_size: 1024,
          storage_key: "mock-memory:unassigned",
          content_sha256: "c".repeat(64),
        },
        fresh(leadCtx),
      ),
      "FORBIDDEN",
      403,
    );

    // Coordination: a request FROM its own space is allowed; FROM the sibling space is not.
    const outward = await store.createCoordinationRequest(
      {
        goal_id: world.goalId,
        requester_space_id: world.space1,
        target_space_id: world.space2,
        type: "clarification",
        title: "Ask from space 1",
        description: "Raised by space 1's lead.",
        required_output: { format: "text" },
      },
      fresh(leadCtx),
    );
    expect(outward.data.requester_space_id).toBe(world.space1);
    await expectStoreError(
      store.createCoordinationRequest(
        {
          goal_id: world.goalId,
          requester_space_id: world.space2,
          target_space_id: world.space1,
          type: "clarification",
          title: "Ask from space 2",
          description: "Raised by someone who does not cover space 2.",
          required_output: { format: "text" },
        },
        fresh(leadCtx),
      ),
      "FORBIDDEN",
      403,
    );

    // Responding is the target space's job: space 1's lead cannot answer a request aimed at space 2.
    await expectStoreError(
      store.acknowledgeCoordinationRequest(outward.data.id, fresh(leadCtx)),
      "FORBIDDEN",
      403,
    );
    await expectStoreError(
      store.respondToCoordinationRequest(
        outward.data.id,
        { response_text: "not my space", resolve: true },
        fresh(leadCtx),
      ),
      "FORBIDDEN",
      403,
    );
    await expectStoreError(store.declineCoordinationRequest(outward.data.id, { reason: "not mine" }, fresh(leadCtx)), "FORBIDDEN", 403);
    const requestRow = await harness.db.query<{ state: string }>(
      "select state from coordination_requests where id = $1",
      [outward.data.id],
    );
    expect(requestRow.rows[0]?.state).toBe("open");

    // The target space's own lead answers it.
    const targetLead = await addMember(world.goalId, world.space2, "space_lead");
    const acknowledged = await store.acknowledgeCoordinationRequest(outward.data.id, fresh(ctx(targetLead)));
    expect(acknowledged.data.state).toBe("acknowledged");
  });

  it("artifact chain: a space-scoped reviewer verifies and accepts only its own space's artifact", async () => {
    const world = await buildWorld();
    const owner = ctx(TEST_OWNER_ID);

    // Stage task 2 ready, run the execution, complete it, submit the draft version.
    await harness.db.query("update tasks set status = 'ready' where id = $1", [world.task2]);
    const execution = (
      await execStore.createExecution(
        {
          task_id: world.task2,
          mandate_id: world.mandate2,
          agent_principal_id: TEST_AGENT_ID,
          provider: "fireworks",
          model: "auto",
          execution_mode: "inline",
        },
        fresh(owner),
      )
    ).data;
    const completed = await execStore.completeExecutionWithDraftVersion(
      execution.id,
      {
        provider_request_id: null,
        served_model: "auto",
        finish_reason: "stop",
        input_tokens: 10,
        output_tokens: 10,
        cost_usd: 0.001,
        duration_ms: 100,
        artifact: {
          name: "Findings",
          artifact_type: "due_diligence_findings",
          content_type: "application/json",
          content_sha256: "d".repeat(64),
          content: { criteria_results: [] },
          source_refs: [],
        },
        evidence: [],
      },
      fresh(owner),
    );
    const versionId = completed.data.artifact_version.id;
    await store.submitArtifactVersion(versionId, fresh(owner));

    const verificationInput = {
      check_set_id: "evidence_v1",
      check_set_revision: "1",
      result: "passed" as const,
      findings: [],
      started_at: "2026-12-20T00:00:00.000Z",
      completed_at: "2026-12-20T00:00:01.000Z",
    };

    // Reviewer scoped to space 1 cannot touch space 2's artifact.
    const scopedReviewer = await addMember(world.goalId, world.space1, "reviewer");
    await expectStoreError(
      execStore.recordVerificationRun(versionId, verificationInput, fresh(ctx(scopedReviewer))),
      "FORBIDDEN",
      403,
    );
    await expectStoreError(
      execStore.recordAcceptance(versionId, { decision: "accepted", reason: "out of scope" }, fresh(ctx(scopedReviewer))),
      "FORBIDDEN",
      403,
    );
    const untouched = await harness.db.query<{ runs: number; decisions: number; status: string }>(
      `select
         (select count(*)::int from verification_runs where artifact_version_id = $1) as runs,
         (select count(*)::int from acceptance_decisions where artifact_version_id = $1) as decisions,
         (select status from artifact_versions where id = $1) as status`,
      [versionId],
    );
    expect(untouched.rows[0]).toEqual({ runs: 0, decisions: 0, status: "submitted" });

    // A reviewer scoped to space 2 verifies; a goal-wide reviewer accepts.
    const space2Reviewer = await addMember(world.goalId, world.space2, "reviewer");
    const run = await execStore.recordVerificationRun(versionId, verificationInput, fresh(ctx(space2Reviewer)));
    expect(run.data.result).toBe("passed");
    const goalReviewer = await addMember(world.goalId, null, "reviewer");
    const accepted = await execStore.recordAcceptance(
      versionId,
      { decision: "accepted", reason: "Verified in scope." },
      fresh(ctx(goalReviewer)),
    );
    expect(accepted.data.artifact_version.status).toBe("accepted");
  });

  it("a membership in another Goal Space of the same organization covers nothing here, and narrowing applies immediately", async () => {
    const world = await buildWorld();
    const owner = ctx(TEST_OWNER_ID);

    // A second goal in the same organization.
    const otherGoal = (await store.createGoal({ ...GOAL_INPUT, title: "Other goal" }, fresh(owner))).data;
    const otherSpace = (
      await store.createSourceSpace(otherGoal.id, { ...SPACE_INPUT, name: "Other space" }, fresh(owner))
    ).data;
    const otherMandate = (
      await store.createMandate(otherGoal.id, otherSpace.id, { subject_principal_id: TEST_AGENT_ID }, fresh(owner))
    ).data;

    // Member is space_lead in the OTHER goal only: the world's goal is closed to them.
    const outsider = await addMember(otherGoal.id, null, "space_lead");
    const outsiderCtx = ctx(outsider);
    const ownOther = await store.createTask(
      otherGoal.id,
      otherSpace.id,
      { title: "Own task in other goal", mandate_id: otherMandate.id },
      fresh(outsiderCtx),
    );
    expect(ownOther.data.goal_id).toBe(otherGoal.id);
    await expectStoreError(
      store.createTask(world.goalId, world.space1, { title: "Outsider task", mandate_id: world.mandate1 }, fresh(outsiderCtx)),
      "FORBIDDEN",
      403,
    );
    await expectStoreError(store.transitionTask(world.task1, { status: "ready" }, fresh(outsiderCtx)), "FORBIDDEN", 403);

    // Narrowing: start goal-wide, then narrow to space 1 and watch space 2 close immediately.
    const member = await addMember(world.goalId, null, "space_lead");
    const memberCtx = ctx(member);
    const wide = await store.createTask(
      world.goalId,
      world.space2,
      { title: "Goal-wide task", mandate_id: world.mandate2 },
      fresh(memberCtx),
    );
    expect(wide.data.source_space_id).toBe(world.space2);
    await harness.db.query(
      "update memberships set source_space_id = $1 where principal_id = $2 and goal_id = $3 and status = 'active'",
      [world.space1, member, world.goalId],
    );
    await expectStoreError(
      store.createTask(world.goalId, world.space2, { title: "After narrowing", mandate_id: world.mandate2 }, fresh(memberCtx)),
      "FORBIDDEN",
      403,
    );
    const stillAllowed = await store.createTask(
      world.goalId,
      world.space1,
      { title: "Inside narrowed space", mandate_id: world.mandate1 },
      fresh(memberCtx),
    );
    expect(stillAllowed.data.source_space_id).toBe(world.space1);
  });
});
