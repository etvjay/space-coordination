/**
 * P0 gap-closing command tests for the LIVE store against the real migrations (PGlite
 * harness, tests/helpers/pglite.ts) — the two surfaces the P0 commands file deliberately
 * left out (lib/store/live-store.ts):
 *
 *   - transitionTask: the doc-02 §6 task state machine (allowed edges exactly), the
 *     TASK_STILL_BLOCKED dependency guard, the TASK_NOT_COMPLETABLE accepted-version guard,
 *     started_at/completed_at side effects, task.completed events and idempotency behaviour;
 *   - assembleDecisionDossier / getDecisionDossier: composition ONLY from accepted artifact
 *     versions, page-anchored evidence anchors validated like evidence_completeness,
 *     explicit unresolved items, the deterministic markdown rendering, the three domain
 *     events (artifact.created, artifact_version.created, dossier.assembled) and idempotent
 *     replay.
 *
 * All demo data is fictional; records come from the real Postgres rows (simulated: false).
 */

import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  recordAcceptanceDecision,
  runDeterministicVerification,
} from "../lib/execution/orchestrator";
import { createLiveStore } from "../lib/store/live-store";
import { asExecutionStore, StoreError } from "../lib/store/types";
import type {
  ArtifactVersionRecord,
  CommandContext,
  CoordinationRequestRecord,
  DocumentRecord,
  ExecutionStore,
  GoalRecord,
  MandateRecord,
  SourceSpaceRecord,
  SpaceCoordStore,
  TaskRecord,
} from "../lib/store/types";
import type { EvidenceRowInput } from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_AGENT_ID,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";

const RUBRIC = [
  { id: "retention_deletion", title: "Retention period and post-termination deletion", mandatory: true },
  { id: "subprocessors", title: "Subprocessor disclosure and change notification", mandatory: true },
];

const GOAL_INPUT = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment for the stated business use.",
  constraints: ["Use only the supplied fictional vendor packet."],
  definition_of_done: RUBRIC,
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

const DOSSIER_SPACE_INPUT = {
  name: "Decision Dossier",
  purpose: "Assemble the human decision dossier from accepted artifact versions.",
  responsibility_statement: "Carry unresolved items explicitly, never silently.",
};

const PAGE_TEXT =
  "Northstar retains customer data for seven years after contract termination. " +
  "The subprocessor register is published in the trust portal and changes are notified within 30 days.";
const QUOTE_RETENTION =
  "Northstar retains customer data for seven years after contract termination.";
const QUOTE_SUBPROCESSORS =
  "The subprocessor register is published in the trust portal and changes are notified within 30 days.";
const QUOTE_DRAFT_ONLY =
  "This draft-only sentence never appears in an accepted artifact version.";

const UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999";

let keyCounter = 0;
function nextKey(prefix = "gap-key"): string {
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

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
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
// Shared fixture builders
// ---------------------------------------------------------------------------

interface TaskSeed {
  goal: GoalRecord;
  space: SourceSpaceRecord;
  task: TaskRecord;
}

/** Minimal goal + space + draft task, enough for pure task.state-machine tests. */
async function seedTask(): Promise<TaskSeed> {
  const goal = (await store.createGoal(GOAL_INPUT, context())).data;
  const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
  const task = (
    await store.createTask(goal.id, space.id, { title: "Retention review" }, context())
  ).data;
  return { goal, space, task };
}

/**
 * Creates one real document with a single extracted page holding the two fictional quotes
 * used as valid evidence anchors.
 */
async function seedDocument(goal: GoalRecord, space: SourceSpaceRecord): Promise<DocumentRecord> {
  const document = (
    await store.createDocument(
      goal.id,
      {
        source_space_id: space.id,
        original_filename: "northstar-dpa-excerpt.pdf",
        content_type: "application/pdf",
        byte_size: 2_048,
        storage_key: `mock-memory:${TEST_ORG_ID}/goals/${goal.id}/documents/1`,
        content_sha256: "ab".padEnd(64, "0"),
      },
      context(),
    )
  ).data;
  await store.updateDocumentExtraction(document.id, {
    status: "completed",
    pages: [{ page_number: 1, extracted_text: PAGE_TEXT }],
  });
  return document;
}

/**
 * Completes an execution with a draft artifact version carrying the given evidence rows.
 * The direct store path mirrors what runDueDiligenceExecution does internally (the gap
 * tests own the agent response instead of the fixture pack, so coverage is explicit).
 */
async function completeDraftVersion(
  narrowed: ExecutionStore,
  executionId: string,
  documentId: string,
  evidence: EvidenceRowInput[],
  requestId: string,
): Promise<ArtifactVersionRecord> {
  const content = {
    summary: "Fictional due diligence findings for the demo vendor packet.",
    request_id: requestId,
  };
  const completed = await narrowed.completeExecutionWithDraftVersion(
    executionId,
    {
      provider_request_id: requestId,
      served_model: "auto",
      finish_reason: "stop",
      input_tokens: 120,
      output_tokens: 80,
      cost_usd: 0.00004,
      duration_ms: 1_500,
      artifact: {
        name: "Due diligence findings — vendor packet",
        artifact_type: "due_diligence_findings",
        content_type: "application/json",
        content_sha256: sha256Hex(JSON.stringify(content)),
        content,
        source_refs: [{ document_id: documentId, page_number: 1 }],
      },
      evidence,
    },
    context(),
  );
  return completed.data.artifact_version;
}

async function verifyAndAccept(
  narrowed: ExecutionStore,
  versionId: string,
  decision: "accepted" | "revision_requested",
  reason: string,
): Promise<void> {
  const verification = await runDeterministicVerification({
    store: narrowed,
    artifactVersionId: versionId,
    ctx: context(),
  });
  await store.submitArtifactVersion(versionId, context());
  await recordAcceptanceDecision({
    store: narrowed,
    artifactVersionId: versionId,
    decision,
    reason,
    verificationRunId: verification.verification_run.id,
    ctx: context(),
  });
}

interface DossierSeed {
  goal: GoalRecord;
  dossierSpace: SourceSpaceRecord;
  workSpace: SourceSpaceRecord;
  document: DocumentRecord;
  mandate: MandateRecord;
  task: TaskRecord;
  acceptedVersion: ArtifactVersionRecord;
  openRequest: CoordinationRequestRecord;
  blockedTask: TaskRecord;
}

/**
 * The full accepted chain: goal + dossier/work spaces + extracted document + mandate +
 * task (advanced draft→ready→in_progress with transitionTask) + execution + draft version
 * with two VALID evidence anchors + verification + submit + human acceptance. Also seeds
 * one still-open coordination request and one blocked task for the unresolved section.
 */
async function seedAcceptedChain(): Promise<DossierSeed> {
  const narrowed = narrow(store);
  const goal = (await store.createGoal(GOAL_INPUT, context())).data;
  const dossierSpace = (
    await store.createSourceSpace(goal.id, DOSSIER_SPACE_INPUT, context())
  ).data;
  const workSpace = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
  const document = await seedDocument(goal, workSpace);
  const mandate = (
    await store.createMandate(
      goal.id,
      workSpace.id,
      { subject_principal_id: TEST_AGENT_ID },
      context(),
    )
  ).data;
  const task = (
    await store.createTask(
      goal.id,
      workSpace.id,
      { title: "Due diligence findings — vendor packet", mandate_id: mandate.id },
      context(),
    )
  ).data;
  await store.transitionTask(task.id, { status: "ready" }, context());
  await store.transitionTask(task.id, { status: "in_progress" }, context());

  const execution = (
    await narrowed.createExecution(
      {
        task_id: task.id,
        mandate_id: mandate.id,
        agent_principal_id: TEST_AGENT_ID,
        provider: "fireworks",
        model: "auto",
        execution_mode: "inline",
      },
      context(),
    )
  ).data;
  const draft = await completeDraftVersion(
    narrowed,
    execution.id,
    document.id,
    [
      {
        criterion_id: "retention_deletion",
        evidence_type: "document_quote",
        document_id: document.id,
        page_number: 1,
        quote_text: QUOTE_RETENTION,
        locator: "Retention section",
      },
      {
        criterion_id: "subprocessors",
        evidence_type: "document_quote",
        document_id: document.id,
        page_number: 1,
        quote_text: QUOTE_SUBPROCESSORS,
        locator: "Subprocessor section",
      },
    ],
    "req-gap-accepted-0001",
  );
  await verifyAndAccept(
    narrowed,
    draft.id,
    "accepted",
    "The cited source excerpts were checked against the packet by a human reviewer.",
  );

  // Unresolved items the dossier must carry: one still-open request and one blocked task.
  const openRequest = (
    await store.createCoordinationRequest(
      {
        goal_id: goal.id,
        requester_space_id: dossierSpace.id,
        target_space_id: workSpace.id,
        type: "input_required",
        title: "Provide the retention schedule source",
        description: "The retention period is only stated in the agent findings so far.",
        required_output: { kind: "source_document_or_explicit_gap" },
      },
      context(),
    )
  ).data;
  const blockedTask = (
    await store.createTask(goal.id, workSpace.id, { title: "Blocked follow-up check" }, context())
  ).data;
  await store.transitionTask(blockedTask.id, { status: "ready" }, context());
  await store.transitionTask(blockedTask.id, { status: "blocked" }, context());

  const acceptedRow = await harness.db.query<{ status: string }>(
    "select status from artifact_versions where id = $1",
    [draft.id],
  );
  expect(acceptedRow.rows[0]?.status).toBe("accepted");

  return {
    goal,
    dossierSpace,
    workSpace,
    document,
    mandate,
    task,
    acceptedVersion: { ...draft, status: "accepted" },
    openRequest,
    blockedTask,
  };
}

// ---------------------------------------------------------------------------
// transitionTask
// ---------------------------------------------------------------------------

describe("transitionTask (live store, P0 gap commands)", () => {
  it("walks draft→ready, emits task.transitioned, rejects illegal edges and unknown tasks", async () => {
    const { goal, space, task } = await seedTask();

    const moved = await store.transitionTask(task.id, { status: "ready" }, context());
    expect(moved.data.status).toBe("ready");
    expect(moved.event.event_type).toBe("task.transitioned");
    expect(moved.event.aggregate_type).toBe("task");
    expect(moved.event.aggregate_id).toBe(task.id);
    expect(moved.event.data).toMatchObject({
      task_id: task.id,
      goal_id: goal.id,
      source_space_id: space.id,
      from_status: "draft",
      to_status: "ready",
      simulated: false,
    });

    // ready→submitted is not an allowed edge.
    const invalidEdge = await expectStoreError(
      store.transitionTask(task.id, { status: "submitted" }, context()),
      "TASK_TRANSITION_INVALID",
      409,
    );
    expect(invalidEdge.details).toMatchObject({
      task_id: task.id,
      from_status: "ready",
      to_status: "submitted",
    });

    // draft→in_progress is not an allowed edge, and the failed command changes nothing.
    const fresh = (
      await store.createTask(goal.id, space.id, { title: "Fresh draft task" }, context())
    ).data;
    const invalidDraft = await expectStoreError(
      store.transitionTask(fresh.id, { status: "in_progress" }, context()),
      "TASK_TRANSITION_INVALID",
      409,
    );
    expect(invalidDraft.details).toMatchObject({
      task_id: fresh.id,
      from_status: "draft",
      to_status: "in_progress",
    });
    const row = await harness.db.query<{ status: string }>(
      "select status from tasks where id = $1",
      [fresh.id],
    );
    expect(row.rows[0]?.status).toBe("draft");

    await expectStoreError(
      store.transitionTask(UNKNOWN_UUID, { status: "ready" }, context()),
      "TASK_NOT_FOUND",
      404,
    );
  });

  it("sets started_at on first in_progress, keeps it across blocked→ready, and allows ready→blocked", async () => {
    const { task } = await seedTask();
    await store.transitionTask(task.id, { status: "ready" }, context());

    const blocked = await store.transitionTask(task.id, { status: "blocked" }, context());
    expect(blocked.data.status).toBe("blocked");
    expect(blocked.event.data).toMatchObject({ from_status: "ready", to_status: "blocked" });

    // blocked→ready with NO pending required dependency is allowed.
    const back = await store.transitionTask(task.id, { status: "ready" }, context());
    expect(back.data.status).toBe("ready");

    const inProgress = await store.transitionTask(task.id, { status: "in_progress" }, context());
    expect(inProgress.data.status).toBe("in_progress");
    const firstRow = await harness.db.query<{
      started_at: string | null;
      completed_at: string | null;
    }>("select started_at, completed_at from tasks where id = $1", [task.id]);
    const startedAt = firstRow.rows[0]?.started_at;
    expect(startedAt).not.toBeNull();
    expect(firstRow.rows[0]?.completed_at).toBeNull();

    // in_progress→blocked→ready→in_progress keeps the ORIGINAL started_at.
    await store.transitionTask(task.id, { status: "blocked" }, context());
    await store.transitionTask(task.id, { status: "ready" }, context());
    await store.transitionTask(task.id, { status: "in_progress" }, context());
    const secondRow = await harness.db.query<{ started_at: string | null }>(
      "select started_at from tasks where id = $1",
      [task.id],
    );
    expect(new Date(secondRow.rows[0]?.started_at ?? "").toISOString()).toBe(
      new Date(startedAt ?? "").toISOString(),
    );

    // Same-state transition is rejected.
    await expectStoreError(
      store.transitionTask(task.id, { status: "in_progress" }, context()),
      "TASK_TRANSITION_INVALID",
      409,
    );

    // in_progress→canceled is an allowed edge.
    const canceled = await store.transitionTask(task.id, { status: "canceled" }, context());
    expect(canceled.data.status).toBe("canceled");
    expect(canceled.event.data).toMatchObject({ from_status: "in_progress", to_status: "canceled" });
  });

  it("refuses blocked→ready while a required dependency is pending, then allows it once satisfied", async () => {
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const ddSpace = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const secSpace = (
      await store.createSourceSpace(goal.id, SECOND_SPACE_INPUT, context())
    ).data;
    const task = (
      await store.createTask(goal.id, ddSpace.id, { title: "Task waiting on evidence" }, context())
    ).data;
    const request = (
      await store.createCoordinationRequest(
        {
          goal_id: goal.id,
          requester_space_id: secSpace.id,
          target_space_id: ddSpace.id,
          type: "input_required",
          title: "Provide retention terms",
          description: "Retention period is not stated in the packet.",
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

    // createDependency blocked the task (task.blocked): blocked→ready is refused while pending.
    const blockedRow = await harness.db.query<{ status: string }>(
      "select status from tasks where id = $1",
      [task.id],
    );
    expect(blockedRow.rows[0]?.status).toBe("blocked");
    const refused = await expectStoreError(
      store.transitionTask(task.id, { status: "ready" }, context()),
      "TASK_STILL_BLOCKED",
      409,
    );
    expect(refused.details).toMatchObject({
      task_id: task.id,
      pending_required_dependencies: 1,
    });

    // The coordination-response resolve path moves the task to ready itself; to prove the
    // blocked→ready guard reads the dependencies table, satisfy the row directly (what a
    // prerequisite-completion hook would record) and retry the transition.
    await harness.db.query(
      "update dependencies set state = 'satisfied', resolved_at = now() where id = $1",
      [dependency.data.id],
    );
    const moved = await store.transitionTask(task.id, { status: "ready" }, context());
    expect(moved.data.status).toBe("ready");
    expect(moved.event.data).toMatchObject({
      task_id: task.id,
      from_status: "blocked",
      to_status: "ready",
    });
  });

  it("refuses submitted→completed without an accepted version, then completes after acceptance (replay + key reuse)", async () => {
    const narrowed = narrow(store);
    const goal = (await store.createGoal(GOAL_INPUT, context())).data;
    const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;
    const document = await seedDocument(goal, space);
    const mandate = (
      await store.createMandate(
        goal.id,
        space.id,
        { subject_principal_id: TEST_AGENT_ID },
        context(),
      )
    ).data;
    const task = (
      await store.createTask(
        goal.id,
        space.id,
        { title: "Due diligence findings — vendor packet", mandate_id: mandate.id },
        context(),
      )
    ).data;
    await store.transitionTask(task.id, { status: "ready" }, context());
    await store.transitionTask(task.id, { status: "in_progress" }, context());
    await store.transitionTask(task.id, { status: "submitted" }, context());

    // No accepted artifact version yet: completion is refused and nothing changes.
    const refused = await expectStoreError(
      store.transitionTask(task.id, { status: "completed" }, context()),
      "TASK_NOT_COMPLETABLE",
      409,
    );
    expect(refused.details).toMatchObject({ task_id: task.id });
    const stillSubmitted = await harness.db.query<{
      status: string;
      completed_at: string | null;
    }>("select status, completed_at from tasks where id = $1", [task.id]);
    expect(stillSubmitted.rows[0]?.status).toBe("submitted");
    expect(stillSubmitted.rows[0]?.completed_at).toBeNull();

    // Give the task an accepted artifact version (execution → draft → verify → accept).
    const execution = (
      await narrowed.createExecution(
        {
          task_id: task.id,
          mandate_id: mandate.id,
          agent_principal_id: TEST_AGENT_ID,
          provider: "fireworks",
          model: "auto",
          execution_mode: "inline",
        },
        context(),
      )
    ).data;
    const draft = await completeDraftVersion(
      narrowed,
      execution.id,
      document.id,
      [
        {
          criterion_id: "retention_deletion",
          evidence_type: "document_quote",
          document_id: document.id,
          page_number: 1,
          quote_text: QUOTE_RETENTION,
        },
        {
          criterion_id: "subprocessors",
          evidence_type: "document_quote",
          document_id: document.id,
          page_number: 1,
          quote_text: QUOTE_SUBPROCESSORS,
        },
      ],
      "req-gap-complete-0001",
    );
    await verifyAndAccept(
      narrowed,
      draft.id,
      "accepted",
      "The cited source excerpts were checked against the packet by a human reviewer.",
    );

    const completeCtx = context({ idempotencyKey: "gap-transition-complete-0001" });
    const completed = await store.transitionTask(task.id, { status: "completed" }, completeCtx);
    expect(completed.data.status).toBe("completed");
    expect(completed.event.event_type).toBe("task.transitioned");
    expect(completed.event.data).toMatchObject({
      task_id: task.id,
      goal_id: goal.id,
      source_space_id: space.id,
      from_status: "submitted",
      to_status: "completed",
    });

    const taskRow = (
      await harness.db.query<{
        status: string;
        started_at: string | null;
        completed_at: string | null;
      }>("select status, started_at, completed_at from tasks where id = $1", [task.id])
    ).rows[0];
    expect(taskRow?.status).toBe("completed");
    expect(taskRow?.started_at).not.toBeNull();
    expect(taskRow?.completed_at).not.toBeNull();
    if (taskRow?.completed_at && taskRow.started_at) {
      expect(new Date(taskRow.completed_at).getTime()).toBeGreaterThanOrEqual(
        new Date(taskRow.started_at).getTime(),
      );
    }

    // task.completed is emitted once, with the documented payload.
    const ledger = await store.listEvents(goal.id, 0, 500);
    const completedEvent = ledger.events.find((event) => event.event_type === "task.completed");
    expect(completedEvent).toBeTruthy();
    expect(completedEvent?.aggregate_type).toBe("task");
    expect(completedEvent?.aggregate_id).toBe(task.id);
    expect(completedEvent?.data).toMatchObject({
      task_id: task.id,
      goal_id: goal.id,
      source_space_id: space.id,
    });
    expect(typeof (completedEvent?.data as { completed_at?: unknown }).completed_at).toBe("string");

    // Replay of the same key returns the stored result; no duplicate events.
    const replay = await store.transitionTask(task.id, { status: "completed" }, completeCtx);
    expect(replay.data.status).toBe("completed");
    expect(replay.event.event_id).toBe(completed.event.event_id);
    const completedCount = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from domain_events where event_type = 'task.completed' and aggregate_id = $1",
      [task.id],
    );
    expect(completedCount.rows[0]?.count).toBe(1);

    // Same key with a different body → 409 IDEMPOTENCY_KEY_REUSED.
    await expectStoreError(
      store.transitionTask(task.id, { status: "canceled" }, completeCtx),
      "IDEMPOTENCY_KEY_REUSED",
      409,
    );
  });
});

// ---------------------------------------------------------------------------
// assembleDecisionDossier / getDecisionDossier
// ---------------------------------------------------------------------------

describe("assembleDecisionDossier and getDecisionDossier (live store, P0 gap commands)", () => {
  it("refuses to compose without accepted versions and answers null before assembly", async () => {
    const { goal } = await seedTask(); // draft task only, no artifact versions at all
    await expect(store.getDecisionDossier(goal.id)).resolves.toBeNull();
    await expectStoreError(
      store.assembleDecisionDossier(goal.id, {}, context()),
      "DOSSIER_NOT_COMPOSABLE",
      409,
    );
    await expectStoreError(
      store.assembleDecisionDossier(goal.id, { source_space_id: UNKNOWN_UUID }, context()),
      "DOSSIER_NOT_COMPOSABLE",
      409,
    );
    await expectStoreError(
      store.assembleDecisionDossier(UNKNOWN_UUID, {}, context()),
      "GOAL_NOT_FOUND",
      404,
    );
  });

  it("composes from accepted versions only: anchors, unresolved items, markdown, events, replay", async () => {
    const narrowed = narrow(store);
    const seed = await seedAcceptedChain();
    const { goal, dossierSpace, document, task, acceptedVersion, openRequest, blockedTask } = seed;

    const assembleCtx = context({ idempotencyKey: "gap-dossier-0001" });
    const assembled = await store.assembleDecisionDossier(goal.id, {}, assembleCtx);
    expect(assembled.event.event_type).toBe("dossier.assembled");
    expect(assembled.event.aggregate_type).toBe("goal");
    expect(assembled.event.aggregate_id).toBe(goal.id);
    expect(assembled.event.data).toMatchObject({
      goal_id: goal.id,
      accepted_version_count: 1,
      criteria_supported: 2,
      criteria_required: 2,
      unresolved_count: 2, // 1 open request + 1 blocked task
    });

    const { artifact, artifact_version: artifactVersion, content } = assembled.data;
    expect(artifact.organization_id).toBe(TEST_ORG_ID);
    expect(artifact.goal_id).toBe(goal.id);
    expect(artifact.source_space_id).toBe(dossierSpace.id);
    expect(artifact.task_id).toBeNull();
    expect(artifact.artifact_type).toBe("decision_dossier");
    expect(artifact.name).toBe(`Decision dossier — ${goal.title}`);
    expect(artifact.current_version_number).toBe(1);
    expect(artifactVersion.artifact_id).toBe(artifact.id);
    expect(artifactVersion.version_number).toBe(1);
    expect(artifactVersion.status).toBe("submitted");
    expect(artifactVersion.submitted_at).not.toBeNull();
    expect(artifactVersion.execution_id).toBeNull();
    expect(artifactVersion.content_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(
      artifactVersion.storage_key.endsWith(`goals/${goal.id}/artifacts/${artifact.id}/v1.json`),
    ).toBe(true);
    expect(artifactVersion.storage_key).toMatch(/^(supabase:|local-disk:|mock-memory:)/);

    expect(content.schema_version).toBe("spacecoord.dossier.v1");
    expect(content.basis).toBe("accepted_versions_only");
    expect(content.goal).toMatchObject({
      id: goal.id,
      title: goal.title,
      criteria_revision: goal.criteria_revision,
    });
    expect(content.assembled_by_principal_id).toBe(TEST_OWNER_ID);
    expect(content.accepted_versions).toHaveLength(1);
    expect(content.accepted_versions[0]).toMatchObject({
      artifact_version_id: acceptedVersion.id,
      artifact_name: "Due diligence findings — vendor packet",
      artifact_type: "due_diligence_findings",
      version_number: 1,
      accepted_by_principal_id: TEST_OWNER_ID,
    });

    // Criteria mirror the frozen rubric, all supported by valid page-anchored evidence.
    expect(content.criteria.map((criterion) => criterion.criterion_id)).toEqual(
      RUBRIC.map((criterion) => criterion.id),
    );
    expect(content.criteria.every((criterion) => criterion.state === "supported")).toBe(true);
    expect(content.criteria.every((criterion) => criterion.required)).toBe(true);
    for (const criterion of content.criteria) {
      expect(criterion.accepted_versions.map((version) => version.artifact_version_id)).toEqual([
        acceptedVersion.id,
      ]);
      for (const anchor of criterion.evidence) {
        expect(anchor).toMatchObject({
          criterion_id: criterion.criterion_id,
          artifact_version_id: acceptedVersion.id,
          document_id: document.id,
          document_filename: "northstar-dpa-excerpt.pdf",
          page_number: 1,
        });
      }
    }
    const retention = content.criteria.find(
      (criterion) => criterion.criterion_id === "retention_deletion",
    );
    expect(retention?.evidence[0]?.quote_text).toBe(QUOTE_RETENTION);

    // Unresolved items are explicit, never averaged as zero.
    expect(content.unresolved.uncovered_criteria).toEqual([]);
    expect(content.unresolved.unverified_anchor_count).toBe(0);
    expect(content.unresolved.open_requests).toHaveLength(1);
    expect(content.unresolved.open_requests[0]).toMatchObject({
      id: openRequest.id,
      title: openRequest.title,
      state: "open",
    });
    expect(content.unresolved.blocked_tasks).toHaveLength(1);
    expect(content.unresolved.blocked_tasks[0]).toMatchObject({
      id: blockedTask.id,
      status: "blocked",
    });
    expect(content.unresolved.pending_decisions).toHaveLength(0);

    // Deterministic markdown with the exact section headings.
    for (const heading of [
      `# Decision dossier — ${goal.title}`,
      "## Executive summary",
      "## Criteria",
      "## Unresolved items",
      "## Verification results",
      "## Human decisions",
      "## Limitations",
    ]) {
      expect(content.markdown).toContain(heading);
    }
    expect(content.limitations).toHaveLength(4);
    // A document with no recorded date is disclosed as an evidence warning, never hidden.
    expect(content.evidence_warnings.some((warning) => warning.kind === "undated_document")).toBe(
      true,
    );
    expect(content.markdown).toContain("## Evidence warnings");
    expect(content.markdown).toContain(content.disclaimer);
    expect(content.markdown).toContain(
      `- "${QUOTE_RETENTION}" — northstar-dpa-excerpt.pdf p.1 (version ${acceptedVersion.id})`,
    );

    // The three events land in the ledger in order.
    const ledger = await store.listEvents(goal.id, 0, 500);
    const types = ledger.events.map((event) => event.event_type);
    const indexOf = (type: string) => types.indexOf(type);
    expect(indexOf("artifact.created")).toBeGreaterThan(-1);
    expect(indexOf("artifact_version.created")).toBeGreaterThan(-1);
    expect(indexOf("dossier.assembled")).toBeGreaterThan(-1);
    expect(indexOf("artifact.created")).toBeLessThan(indexOf("artifact_version.created"));
    expect(indexOf("artifact_version.created")).toBeLessThan(indexOf("dossier.assembled"));
    const dossierEvents = ledger.events.filter((event) => event.event_type === "dossier.assembled");
    expect(dossierEvents).toHaveLength(1);

    // getDecisionDossier returns the same stored dossier.
    const fetched = await store.getDecisionDossier(goal.id);
    expect(fetched).not.toBeNull();
    expect(fetched?.artifact.id).toBe(artifact.id);
    expect(fetched?.artifact_version.id).toBe(artifactVersion.id);
    expect(fetched?.content.criteria.map((criterion) => criterion.criterion_id)).toEqual(
      content.criteria.map((criterion) => criterion.criterion_id),
    );
    expect(fetched?.content.accepted_versions).toHaveLength(1);
    expect(fetched?.content.markdown).toBe(content.markdown);

    // Replay of the same key returns the SAME artifact version.
    const replay = await store.assembleDecisionDossier(goal.id, {}, assembleCtx);
    expect(replay.data.artifact_version.id).toBe(artifactVersion.id);
    expect(replay.event.event_id).toBe(assembled.event.event_id);
    const dossierCount = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from artifacts where goal_id = $1 and artifact_type = 'decision_dossier'",
      [goal.id],
    );
    expect(dossierCount.rows[0]?.count).toBe(1);

    // An explicit source_space_id outside this goal is rejected with 422.
    await expectStoreError(
      store.assembleDecisionDossier(goal.id, { source_space_id: UNKNOWN_UUID }, context()),
      "DOSSIER_SPACE_NOT_FOUND",
      422,
    );

    // A draft (non-accepted) version is NEVER composable: its evidence stays out.
    const secondExecution = (
      await narrowed.createExecution(
        {
          task_id: task.id,
          mandate_id: seed.mandate.id,
          agent_principal_id: TEST_AGENT_ID,
          provider: "fireworks",
          model: "auto",
          execution_mode: "inline",
        },
        context(),
      )
    ).data;
    const draft = await completeDraftVersion(
      narrowed,
      secondExecution.id,
      document.id,
      [
        {
          criterion_id: "subprocessors",
          evidence_type: "document_quote",
          document_id: document.id,
          page_number: 1,
          quote_text: QUOTE_DRAFT_ONLY,
          locator: "Draft-only note",
        },
      ],
      "req-gap-draft-0002",
    );

    const secondCtx = context({ idempotencyKey: "gap-dossier-0002" });
    const second = await store.assembleDecisionDossier(goal.id, {}, secondCtx);
    expect(second.data.artifact.id).not.toBe(artifact.id);
    expect(second.data.content.accepted_versions).toHaveLength(1);
    const subprocessors = second.data.content.criteria.find(
      (criterion) => criterion.criterion_id === "subprocessors",
    );
    expect(subprocessors?.evidence.map((anchor) => anchor.quote_text)).not.toContain(
      QUOTE_DRAFT_ONLY,
    );
    expect(second.data.content.unresolved.unverified_anchor_count).toBe(0);

    // revision_requested evidence is NOT in anchors, but the decision IS unresolved.
    await verifyAndAccept(
      narrowed,
      draft.id,
      "revision_requested",
      "The draft-only note needs a primary source before acceptance.",
    );
    const third = await store.assembleDecisionDossier(goal.id, {}, context({ idempotencyKey: "gap-dossier-0003" }));
    expect(third.data.content.accepted_versions).toHaveLength(1);
    for (const criterion of third.data.content.criteria) {
      expect(criterion.evidence.map((anchor) => anchor.quote_text)).not.toContain(QUOTE_DRAFT_ONLY);
    }
    const pending = third.data.content.unresolved.pending_decisions;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      acceptance_decision_id: expect.any(String),
      artifact_version_id: draft.id,
      decision: "revision_requested",
      reason: "The draft-only note needs a primary source before acceptance.",
    });
    expect(third.data.content.unresolved.unverified_anchor_count).toBe(0);

    // An explicit source_space_id inside this goal resolves the same dossier space.
    const explicit = await store.assembleDecisionDossier(
      goal.id,
      { source_space_id: dossierSpace.id },
      context({ idempotencyKey: "gap-dossier-0004" }),
    );
    expect(explicit.data.artifact.source_space_id).toBe(dossierSpace.id);
    expect(explicit.data.content.criteria.map((criterion) => criterion.criterion_id)).toEqual(
      RUBRIC.map((criterion) => criterion.id),
    );
  });
});
