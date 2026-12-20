/**
 * Cross-tenant isolation (multi-organization) — live store against the real migrations.
 *
 * Self-serve signup gives every account its own organization and an owner membership in
 * its first Goal Space. Capabilities are org-wide role grants (lib/auth.ts), so before the
 * tenant guard any owner of any workspace could act on another workspace's objects by id.
 * This suite pins the boundary at the store layer: every command resolves its target and
 * answers 404 ("not found or not visible") when the target belongs to another organization,
 * with no state change — and the owning organization keeps working.
 *
 * Covers: goal-rooted creates (source space, coordination request, task, dependency,
 * mandate, document, dossier), child-id commands (task transition, execution create,
 * execution complete/fail, artifact version submit, verification run, acceptance) and the
 * coordination request lifecycle (acknowledge, respond, decline).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLiveStore } from "../lib/store/live-store";
import {
  asAccountProvisioningStore,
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
  title: "Tenant A goal",
  objective: "Prove cross-tenant commands cannot touch this goal.",
  definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
};

const SPACE_INPUT = {
  name: "Tenant A space",
  purpose: "Space owned by organization A.",
  responsibility_statement: "Own A's work.",
};

let harness: PgliteHarness;
let store: SpaceCoordStore;
let execStore: ExecutionStore;

function ctx(principalId: string, organizationId: string): CommandContext {
  return {
    principalId,
    organizationId,
    simulated: false,
    idempotencyKey: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  };
}

/** Same caller, a fresh Idempotency-Key + trace: one key per command, as the API does. */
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

interface Tenant {
  ctx: CommandContext;
  goalId: string;
  spaceId: string;
  secondSpaceId: string;
  mandateId: string;
  taskId: string;
}

/** Builds a complete tenant: goal → two spaces → mandate → task (and a ready second task). */
async function buildTenant(ownerCtx: CommandContext, label: string): Promise<Tenant> {
  const goal = (await store.createGoal({ ...GOAL_INPUT, title: `${label} goal` }, fresh(ownerCtx))).data;
  const space = (
    await store.createSourceSpace(goal.id, { ...SPACE_INPUT, name: `${label} space 1` }, fresh(ownerCtx))
  ).data;
  const secondSpace = (
    await store.createSourceSpace(goal.id, { ...SPACE_INPUT, name: `${label} space 2` }, fresh(ownerCtx))
  ).data;
  const mandate = (
    await store.createMandate(goal.id, space.id, { subject_principal_id: TEST_AGENT_ID }, fresh(ownerCtx))
  ).data;
  const task = (
    await store.createTask(
      goal.id,
      space.id,
      { title: `${label} task`, mandate_id: mandate.id },
      fresh(ownerCtx),
    )
  ).data;
  return {
    ctx: ownerCtx,
    goalId: goal.id,
    spaceId: space.id,
    secondSpaceId: secondSpace.id,
    mandateId: mandate.id,
    taskId: task.id,
  };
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

describe("cross-tenant isolation (live store, real migrations)", () => {
  it("answers 404 and changes nothing when org B drives org A's goal-rooted commands", async () => {
    const tenantA = await buildTenant(ctx(TEST_OWNER_ID, TEST_ORG_ID), "A");

    // Org B is a self-serve signup: provisionAccount creates its own org + principal.
    const accountStore = asAccountProvisioningStore(store);
    expect(accountStore).not.toBeNull();
    const provisioned = await accountStore!.provisionAccount({
      auth_user_id: crypto.randomUUID(),
      email: "tenant-b@example.com",
      display_name: "Tenant B",
    });
    expect(provisioned.created).toBe(true);
    expect(provisioned.organization_id).not.toBe(TEST_ORG_ID);
    const ctxB = ctx(provisioned.principal_id, provisioned.organization_id);
    const tenantB = await buildTenant(ctxB, "B");
    expect(tenantB.goalId).not.toBe(tenantA.goalId);

    // B is a legitimate owner — of its own workspace only.
    await expectStoreError(
      store.createSourceSpace(tenantA.goalId, SPACE_INPUT, fresh(ctxB)),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createCoordinationRequest(
        {
          goal_id: tenantA.goalId,
          requester_space_id: tenantA.spaceId,
          target_space_id: tenantA.secondSpaceId,
          type: "clarification",
          title: "Cross-tenant ask",
          description: "Should be rejected.",
          required_output: { format: "text" },
        },
        fresh(ctxB),
      ),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createTask(
        tenantA.goalId,
        tenantA.spaceId,
        { title: "Cross-tenant task", mandate_id: tenantA.mandateId },
        fresh(ctxB),
      ),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createDependency(
        tenantA.goalId,
        {
          dependent_task_id: tenantA.taskId,
          prerequisite_type: "task",
          prerequisite_id: tenantA.taskId,
        },
        fresh(ctxB),
      ),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createMandate(tenantA.goalId, tenantA.spaceId, { subject_principal_id: TEST_AGENT_ID }, fresh(ctxB)),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.createDocument(
        tenantA.goalId,
        {
          source_space_id: tenantA.spaceId,
          original_filename: "intruder.pdf",
          content_type: "application/pdf",
          byte_size: 1024,
          storage_key: "mock-memory:intruder",
          content_sha256: "c".repeat(64),
        },
        fresh(ctxB),
      ),
      "GOAL_NOT_FOUND",
      404,
    );
    await expectStoreError(store.assembleDecisionDossier(tenantA.goalId, {}, fresh(ctxB)), "GOAL_NOT_FOUND", 404);

    // Nothing was written into A's goal by any of the attempts.
    const counts = await harness.db.query<{ spaces: number; tasks: number; mandates: number; docs: number }>(
      `select
         (select count(*)::int from source_spaces where goal_id = $1) as spaces,
         (select count(*)::int from tasks where goal_id = $1) as tasks,
         (select count(*)::int from mandates where goal_id = $1) as mandates,
         (select count(*)::int from documents where goal_id = $1) as docs`,
      [tenantA.goalId],
    );
    expect(counts.rows[0]).toEqual({ spaces: 2, tasks: 1, mandates: 1, docs: 0 });

    // Positive control: A's owner still runs its own workspace.
    const own = await store.createSourceSpace(tenantA.goalId, { ...SPACE_INPUT, name: "A space 3" }, fresh(tenantA.ctx));
    expect(own.data.goal_id).toBe(tenantA.goalId);
  });

  it("answers 404 on child-id commands: task transition, coordination lifecycle, execution", async () => {
    const tenantA = await buildTenant(ctx(TEST_OWNER_ID, TEST_ORG_ID), "A");
    const provisioned = await asAccountProvisioningStore(store)!.provisionAccount({
      auth_user_id: crypto.randomUUID(),
      email: "tenant-b2@example.com",
      display_name: "Tenant B2",
    });
    const ctxB = ctx(provisioned.principal_id, provisioned.organization_id);
    await buildTenant(ctxB, "B");

    // Coordination request in A.
    const requestA = (
      await store.createCoordinationRequest(
        {
          goal_id: tenantA.goalId,
          requester_space_id: tenantA.spaceId,
          target_space_id: tenantA.secondSpaceId,
          type: "clarification",
          title: "A request",
          description: "Owned by A.",
          required_output: { format: "text" },
        },
        fresh(tenantA.ctx),
      )
    ).data;

    await expectStoreError(
      store.transitionTask(tenantA.taskId, { status: "ready" }, fresh(ctxB)),
      "TASK_NOT_FOUND",
      404,
    );
    const taskRow = await harness.db.query<{ status: string }>("select status from tasks where id = $1", [
      tenantA.taskId,
    ]);
    expect(taskRow.rows[0]?.status).toBe("draft");

    await expectStoreError(
      store.acknowledgeCoordinationRequest(requestA.id, fresh(ctxB)),
      "COORDINATION_REQUEST_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.respondToCoordinationRequest(requestA.id, { response_text: "intruder", resolve: true }, fresh(ctxB)),
      "COORDINATION_REQUEST_NOT_FOUND",
      404,
    );
    await expectStoreError(
      store.declineCoordinationRequest(requestA.id, { reason: "intruder" }, fresh(ctxB)),
      "COORDINATION_REQUEST_NOT_FOUND",
      404,
    );
    const requestRow = await harness.db.query<{ state: string }>(
      "select state from coordination_requests where id = $1",
      [requestA.id],
    );
    expect(requestRow.rows[0]?.state).toBe("open");

    await expectStoreError(
      execStore.createExecution(
        {
          task_id: tenantA.taskId,
          mandate_id: tenantA.mandateId,
          agent_principal_id: TEST_AGENT_ID,
          provider: "fireworks",
          model: "auto",
          execution_mode: "inline",
        },
        fresh(ctxB),
      ),
      "TASK_NOT_FOUND",
      404,
    );
    const executions = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from executions where goal_id = $1",
      [tenantA.goalId],
    );
    expect(executions.rows[0]?.count).toBe(0);
  });

  it("answers 404 on the artifact chain: execution complete/fail, submit, verification, acceptance", async () => {
    const tenantA = await buildTenant(ctx(TEST_OWNER_ID, TEST_ORG_ID), "A");
    const provisioned = await asAccountProvisioningStore(store)!.provisionAccount({
      auth_user_id: crypto.randomUUID(),
      email: "tenant-b3@example.com",
      display_name: "Tenant B3",
    });
    const ctxB = ctx(provisioned.principal_id, provisioned.organization_id);
    await buildTenant(ctxB, "B");

    // Stage A's task ready (operator transition; orchestrator requires ready or in_progress).
    await harness.db.query("update tasks set status = 'ready' where id = $1", [tenantA.taskId]);
    const executionA = (
      await execStore.createExecution(
        {
          task_id: tenantA.taskId,
          mandate_id: tenantA.mandateId,
          agent_principal_id: TEST_AGENT_ID,
          provider: "fireworks",
          model: "auto",
          execution_mode: "inline",
        },
        fresh(tenantA.ctx),
      )
    ).data;
    expect(executionA.status).toBe("running");

    // B cannot complete or fail A's running execution.
    const completionInput = {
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
    };
    await expectStoreError(
      execStore.completeExecutionWithDraftVersion(executionA.id, completionInput, fresh(ctxB)),
      "EXECUTION_NOT_FOUND",
      404,
    );
    await expectStoreError(
      execStore.failExecution(
        executionA.id,
        { error_code: "INTRUDER", error_message_safe: "intruder", duration_ms: 1 },
        fresh(ctxB),
      ),
      "EXECUTION_NOT_FOUND",
      404,
    );
    const execRow = await harness.db.query<{ status: string }>(
      "select status from executions where id = $1",
      [executionA.id],
    );
    expect(execRow.rows[0]?.status).toBe("running");

    // A completes its own execution → draft version.
    const completed = await execStore.completeExecutionWithDraftVersion(
      executionA.id,
      completionInput,
      fresh(tenantA.ctx),
    );
    const versionId = completed.data.artifact_version.id;
    expect(completed.data.artifact_version.status).toBe("draft");

    // B cannot submit A's draft version.
    await expectStoreError(
      store.submitArtifactVersion(versionId, fresh(ctxB)),
      "ARTIFACT_VERSION_NOT_FOUND",
      404,
    );
    const versionRow = await harness.db.query<{ status: string }>(
      "select status from artifact_versions where id = $1",
      [versionId],
    );
    expect(versionRow.rows[0]?.status).toBe("draft");

    // A submits; B still cannot record verification or acceptance on it.
    const submitted = await store.submitArtifactVersion(versionId, fresh(tenantA.ctx));
    expect(submitted.data.status).toBe("submitted");
    await expectStoreError(
      execStore.recordVerificationRun(
        versionId,
        {
          check_set_id: "evidence_v1",
          check_set_revision: "1",
          result: "passed",
          findings: [],
          started_at: "2026-12-20T00:00:00.000Z",
          completed_at: "2026-12-20T00:00:01.000Z",
        },
        fresh(ctxB),
      ),
      "ARTIFACT_VERSION_NOT_FOUND",
      404,
    );
    await expectStoreError(
      execStore.recordAcceptance(versionId, { decision: "accepted", reason: "intruder" }, fresh(ctxB)),
      "ARTIFACT_VERSION_NOT_FOUND",
      404,
    );
    const state = await harness.db.query<{ runs: number; decisions: number; status: string }>(
      `select
         (select count(*)::int from verification_runs where artifact_version_id = $1) as runs,
         (select count(*)::int from acceptance_decisions where artifact_version_id = $1) as decisions,
         (select status from artifact_versions where id = $1) as status`,
      [versionId],
    );
    expect(state.rows[0]).toEqual({ runs: 0, decisions: 0, status: "submitted" });

    // Positive control: A's human owner records acceptance on its own version.
    const accepted = await execStore.recordAcceptance(
      versionId,
      { decision: "accepted", reason: "Verified by the owner." },
      fresh(tenantA.ctx),
    );
    expect(accepted.data.acceptance.decision).toBe("accepted");
    expect(accepted.data.artifact_version.status).toBe("accepted");
  });

  it("scopes authenticated reads: another tenant's goal and document answer not found", async () => {
    const tenantA = await buildTenant(ctx(TEST_OWNER_ID, TEST_ORG_ID), "A");
    const provisioned = await asAccountProvisioningStore(store)!.provisionAccount({
      auth_user_id: crypto.randomUUID(),
      email: "tenant-b4@example.com",
      display_name: "Tenant B4",
    });
    const ctxB = ctx(provisioned.principal_id, provisioned.organization_id);
    await buildTenant(ctxB, "B");

    const docA = (
      await store.createDocument(
        tenantA.goalId,
        {
          source_space_id: tenantA.spaceId,
          original_filename: "tenant-a-doc.pdf",
          content_type: "application/pdf",
          byte_size: 2048,
          storage_key: "mock-memory:tenant-a-doc",
          content_sha256: "e".repeat(64),
        },
        fresh(tenantA.ctx),
      )
    ).data;

    // Goal read: scoped → null across tenants, visible inside the owning org.
    expect(await store.getGoal(tenantA.goalId, provisioned.organization_id)).toBeNull();
    expect((await store.getGoal(tenantA.goalId, TEST_ORG_ID))?.id).toBe(tenantA.goalId);

    // Document read: scoped → null across tenants, visible inside the owning org.
    expect(await store.getDocument(docA.id, provisioned.organization_id)).toBeNull();
    expect((await store.getDocument(docA.id, TEST_ORG_ID))?.id).toBe(docA.id);

    // Document list: another tenant's goal answers 404 GOAL_NOT_FOUND.
    await expectStoreError(
      store.listDocuments(tenantA.goalId, provisioned.organization_id),
      "GOAL_NOT_FOUND",
      404,
    );
    expect((await store.listDocuments(tenantA.goalId, TEST_ORG_ID)).map((d) => d.id)).toEqual([
      docA.id,
    ]);
  });
});
