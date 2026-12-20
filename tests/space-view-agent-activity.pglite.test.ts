/**
 * Public agent-activity projection tests for the LIVE store (PGlite harness, real
 * migrations). Proves the Fireworks Nexus execution is VISIBLE on the public Space View:
 *
 *   - getSpaceView().agent_activity lists the recorded execution (task title, served model,
 *     requested model "auto", cost from the recorded execution.completed event, duration,
 *     draft artifact version, evidence count, latest deterministic verification result);
 *   - total_cost_usd sums the fetched rows; served_models is the distinct served models;
 *   - listGoalExecutionSummaries returns the same rows most recent first and throws
 *     404 GOAL_NOT_FOUND for an unknown goal;
 *   - demo_run_available / demo_run_note follow the gate: not staged → not ready → available,
 *     and getDemoRunTask / countRecentDemoRuns agree with the rows.
 *
 * The Fireworks call is the test double from tests/helpers/mock-transport; every record comes
 * from real Postgres rows (simulated: false). All demo data is fictional.
 */

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFireworksClient, type FireworksTransport } from "../lib/fireworks/client";
import {
  runDeterministicVerification,
  runDueDiligenceExecution,
} from "../lib/execution/orchestrator";
import { createLiveStore } from "../lib/store/live-store";
import { asExecutionStore, DEMO_RUN_TASK_TITLE, StoreError } from "../lib/store/types";
import type {
  CommandContext,
  ExecutionStore,
  SpaceCoordStore,
  TaskRecord,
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

// ---------------------------------------------------------------------------
// Live-mode env (the demo-run gate is only computed when config.isMock is false).
// Saved and restored so the shared pglite fork is not left in live mode for other files.
// ---------------------------------------------------------------------------

const LIVE_ENV: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://supabase.test",
  SUPABASE_STORAGE_BUCKET: "",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
  FIREWORKS_API_KEY: "fireworks-test-key",
  DATABASE_URL: "postgres://user:pass@127.0.0.1:5432/spacecoord_test",
};
const ENV_KEYS = [
  ...Object.keys(LIVE_ENV),
  "SPACECOORD_MODE",
  "SPACECOORD_DOCUMENT_DIR",
  "SPACECOORD_DEMO_RUN_DAILY_LIMIT",
] as const;

let savedEnv: Record<string, string | undefined> = {};
let storageDir = "";

beforeAll(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  for (const [key, value] of Object.entries(LIVE_ENV)) process.env[key] = value;
  delete process.env.SPACECOORD_MODE;
  delete process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT;
  storageDir = mkdtempSync(path.join(os.tmpdir(), "spacecoord-agent-activity-"));
  process.env.SPACECOORD_DOCUMENT_DIR = storageDir;
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    const original = savedEnv[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
  if (storageDir !== "") rmSync(storageDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Fixtures (same rubric + fictional packet as tests/p0-commands.pglite.test.ts)
// ---------------------------------------------------------------------------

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

const UNKNOWN_UUID = "99999999-9999-4999-8999-999999999999";
const SERVED_MODEL = "deepseek-v4p1-flash-1214-ultrafast";
const RECORDED_COST_USD = 0.0042;

let keyCounter = 0;
function nextKey(prefix = "activity-key"): string {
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

function narrow(store: SpaceCoordStore): ExecutionStore {
  const narrowed = asExecutionStore(store);
  if (!narrowed) throw new Error("live store does not implement the ExecutionStore surface");
  return narrowed;
}

function successTransport(content: unknown): { transport: FireworksTransport; calls: unknown[] } {
  const handle = createMockTransport(() =>
    jsonHttpResponse(
      completionEnvelope(typeof content === "string" ? content : JSON.stringify(content), {
        id: "chatcmpl-activity-0001",
        model: SERVED_MODEL,
        cost: RECORDED_COST_USD,
      }),
    ),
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
// World builder: goal + space + fixture packet + mandate + task (+ optional run)
// ---------------------------------------------------------------------------

interface World {
  goalId: string;
  spaceId: string;
  mandateId: string;
  documentIdByFixtureKey: Map<FixtureKey, string>;
}

async function seedWorld(): Promise<World> {
  const goal = (await store.createGoal(GOAL_INPUT, context())).data;
  const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, context())).data;

  // Fictional vendor packet as documents with extracted pages (same as p0-commands).
  const fixturePages = loadFixturePack(INITIAL_PACKET_KEYS);
  const documentIdByFixtureKey = new Map<FixtureKey, string>();
  let docIndex = 0;
  for (const key of INITIAL_PACKET_KEYS as FixtureKey[]) {
    docIndex += 1;
    const fixtureDocumentId = FIXTURE_DOCUMENT_IDS[key];
    const pages = fixturePages.filter((page) => page.document_id === fixtureDocumentId);
    const document = (
      await store.createDocument(
        goal.id,
        {
          source_space_id: space.id,
          original_filename: FIXTURE_FILES[key],
          content_type: "application/pdf",
          byte_size: 10_000 + docIndex,
          storage_key: `mock-memory:${TEST_ORG_ID}/goals/${goal.id}/documents/${docIndex}`,
          content_sha256: `${String(docIndex).padStart(2, "0")}`.padEnd(64, "0"),
        },
        context(),
      )
    ).data;
    documentIdByFixtureKey.set(key, document.id);
    await store.updateDocumentExtraction(document.id, {
      status: "completed",
      pages: pages.map((page) => ({ page_number: page.page_number, extracted_text: page.text })),
    });
  }

  const mandate = (
    await store.createMandate(
      goal.id,
      space.id,
      {
        subject_principal_id: TEST_AGENT_ID,
        allowed_operations: ["task.read", "task.execute", "artifact.create", "artifact.submit"],
        allowed_models: ["auto"],
      },
      context(),
    )
  ).data;

  return { goalId: goal.id, spaceId: space.id, mandateId: mandate.id, documentIdByFixtureKey };
}

function remapSampleResponse(world: World): typeof SAMPLE_AGENT_RESPONSE {
  const sample = structuredClone(SAMPLE_AGENT_RESPONSE);
  const remap = (fixtureId: string): string => {
    for (const [key, createdId] of world.documentIdByFixtureKey) {
      if (fixtureId === FIXTURE_DOCUMENT_IDS[key]) return createdId;
    }
    return fixtureId;
  };
  for (const result of sample.criteria_results) {
    for (const reference of result.evidence) {
      reference.document_id = remap(reference.document_id);
    }
  }
  return sample;
}

interface ExecutedRun {
  task: TaskRecord;
  executionId: string;
  versionId: string;
  verificationResult: string;
}

/** Creates a ready task in the Due Diligence space and runs one real inline execution. */
async function seedReadyTask(world: World, title: string): Promise<TaskRecord> {
  const task = (
    await store.createTask(
      world.goalId,
      world.spaceId,
      {
        title,
        description: "Draft findings for every mandatory criterion from the supplied packet.",
        mandate_id: world.mandateId,
        priority: "normal",
      },
      context(),
    )
  ).data;
  await store.transitionTask(task.id, { status: "ready" }, context());
  return task;
}

async function runAndVerify(world: World, task: TaskRecord): Promise<ExecutedRun> {
  const narrowed = narrow(store);
  const { transport, calls } = successTransport(remapSampleResponse(world));
  const outcome = await runDueDiligenceExecution({
    store: narrowed,
    client: testClient(transport),
    goalId: world.goalId,
    sourceSpaceId: world.spaceId,
    taskId: task.id,
    ctx: context(),
  });
  expect(outcome.kind).toBe("completed");
  if (outcome.kind !== "completed") throw new Error("expected a completed execution");
  expect(calls).toHaveLength(1);

  // Same order as the public demo-run command: submit the draft, then verify it.
  await store.submitArtifactVersion(outcome.artifact_version.id, context());
  const verification = await runDeterministicVerification({
    store: narrowed,
    artifactVersionId: outcome.artifact_version.id,
    ctx: context(),
  });
  return {
    task,
    executionId: outcome.execution.id,
    versionId: outcome.artifact_version.id,
    verificationResult: verification.result,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Space View agent_activity (live store, PGlite)", () => {
  it("surfaces a live Fireworks execution and gates the public demo action", async () => {
    const world = await seedWorld();
    const task = await seedReadyTask(world, "Draft due diligence findings — vendor packet");
    const run = await runAndVerify(world, task);

    // The sample response quotes are verbatim from the fixture packet: 3 valid candidates.
    expect(run.verificationResult).toBe("passed");

    const view = await store.getSpaceView(world.goalId);
    expect(view).not.toBeNull();
    if (!view) return;
    const activity = view.agent_activity;

    expect(activity.executions).toHaveLength(1);
    const row = activity.executions[0];
    expect(row).toBeDefined();
    if (!row) return;

    expect(row.id).toBe(run.executionId);
    expect(row.task_id).toBe(task.id);
    expect(row.task_title).toBe(task.title);
    expect(row.provider).toBe("fireworks");
    expect(row.requested_model).toBe("auto");
    expect(row.model).toBe(SERVED_MODEL);
    expect(row.status).toBe("completed");
    expect(row.execution_mode).toBe("inline");
    expect(row.cost_usd).toBe(RECORDED_COST_USD);
    expect(typeof row.duration_ms).toBe("number");
    expect(row.duration_ms).not.toBeNull();
    expect((row.duration_ms as number) >= 0).toBe(true);
    expect(row.artifact_version_id).toBe(run.versionId);
    expect(row.evidence_count).toBe(3);
    expect(row.verification_result).toBe("passed");
    expect(row.simulated).toBe(false);
    expect(Number.isNaN(Date.parse(row.created_at))).toBe(false);

    // Totals and router story.
    expect(activity.total_cost_usd).toBe(RECORDED_COST_USD);
    expect(activity.served_models).toContain(SERVED_MODEL);
    expect(activity.served_models).not.toContain("auto");

    // Demo gate: no demo task staged yet on this goal.
    expect(activity.demo_run_available).toBe(false);
    expect(activity.demo_run_note).toContain("not staged");
    expect(await store.getDemoRunTask(world.goalId)).toBeNull();
    expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(0);

    // The same rows through the dedicated method; unknown goal → 404 GOAL_NOT_FOUND.
    const listed = await store.listGoalExecutionSummaries(world.goalId);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(run.executionId);
    await expect(store.listGoalExecutionSummaries(UNKNOWN_UUID)).rejects.toBeInstanceOf(
      StoreError,
    );
    try {
      await store.listGoalExecutionSummaries(UNKNOWN_UUID);
    } catch (error) {
      expect((error as StoreError).code).toBe("GOAL_NOT_FOUND");
      expect((error as StoreError).httpStatus).toBe(404);
    }

    // Stage the demo task as a DRAFT: it exists but is not runnable yet.
    const demoTask = (
      await store.createTask(
        world.goalId,
        world.spaceId,
        {
          title: DEMO_RUN_TASK_TITLE,
          description:
            "Public demo action: a real Fireworks Nexus Auto execution with deterministic verification; never auto-accepted.",
          mandate_id: world.mandateId,
          acceptance_criteria: [],
          priority: "normal",
        },
        context(),
      )
    ).data;
    const draftGate = await store.getSpaceView(world.goalId);
    expect(draftGate?.agent_activity.demo_run_available).toBe(false);
    expect(draftGate?.agent_activity.demo_run_note).toBe("Demo task is not ready to run.");

    // Transition it ready through the real state machine: the demo action is offered.
    await store.transitionTask(demoTask.id, { status: "ready" }, context());
    const staged = await store.getDemoRunTask(world.goalId);
    expect(staged?.id).toBe(demoTask.id);
    expect(staged?.status).toBe("ready");

    const readyGate = await store.getSpaceView(world.goalId);
    expect(readyGate?.agent_activity.demo_run_available).toBe(true);
    expect(readyGate?.agent_activity.demo_run_note).toBe(
      "Runs a real Fireworks Nexus Auto call; budget-capped.",
    );

    // A second execution on another task: two rows, most recent first, summed cost.
    const secondTask = await seedReadyTask(world, "Second due diligence pass — vendor packet");
    const secondRun = await runAndVerify(world, secondTask);
    expect(secondRun.verificationResult).toBe("passed");

    const twoRowView = await store.getSpaceView(world.goalId);
    const rows = twoRowView?.agent_activity.executions ?? [];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.id).toBe(secondRun.executionId);
    expect(rows[1]?.id).toBe(run.executionId);
    expect(rows[0]?.artifact_version_id).toBe(secondRun.versionId);
    expect(rows[0]?.evidence_count).toBe(3);
    expect(rows[0]?.verification_result).toBe("passed");
    expect(twoRowView?.agent_activity.total_cost_usd).toBe(0.0084);
    expect(twoRowView?.agent_activity.served_models).toEqual([SERVED_MODEL]);
    // The executed tasks are not the demo task, so the demo budget window stays empty.
    expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(0);
  });

  it("keeps the demo action unavailable when the deployment runs in mock mode", async () => {
    // A live store read while the deployment is configured as mock (the gate is only
    // computed in live mode): the honest mock note, never a fabricated availability.
    const previousMode = process.env.SPACECOORD_MODE;
    process.env.SPACECOORD_MODE = "mock";
    try {
      const goal = (await store.createGoal(GOAL_INPUT, context())).data;
      const view = await store.getSpaceView(goal.id);
      expect(view?.agent_activity.demo_run_available).toBe(false);
      expect(view?.agent_activity.demo_run_note).toContain("Mock mode");
      expect(view?.agent_activity.executions).toHaveLength(0);
      expect(view?.agent_activity.total_cost_usd).toBe(0);
      expect(view?.agent_activity.served_models).toEqual([]);
    } finally {
      if (previousMode === undefined) delete process.env.SPACECOORD_MODE;
      else process.env.SPACECOORD_MODE = previousMode;
    }
  });
});
