/**
 * Handler-level tests for the PUBLIC demo-run command:
 *   POST /api/v1/goals/{goalId}/demo-run  →  lib/api/demo-handlers.ts demoRunHandler
 *
 * Real live store (PGlite, real migrations) + the mock Fireworks transport injected through
 * the handler's deps: no network, no real Fireworks call, but every record is a real
 * Postgres row (simulated: false) produced by the real orchestrator:
 *   execute → draft artifact version + candidate evidence → submit → deterministic
 *   verification. NEVER an acceptance decision.
 *
 * Covered: 400 Idempotency-Key missing, 422 unknown body field, 404 unknown goal,
 * 404 DEMO_RUN_TASK_NOT_FOUND, 409 DEMO_RUN_TASK_NOT_READY, 409 DEMO_RUN_ALREADY_RUNNING,
 * 429 DEMO_RUN_BUDGET_EXCEEDED (limit=1), 201 happy path with store-row agreement, replay
 * of the same key (same execution + version id), and a second click with a new key (new
 * execution, both rows visible in listGoalExecutionSummaries).
 */

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { demoRunHandler, DEMO_RUN_MOCK_MESSAGE } from "../lib/api/demo-handlers";
import { DEMO_ORGANIZATION_ID, DEMO_OWNER_PRINCIPAL_ID } from "../lib/auth";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { createFireworksClient, type FireworksTransport } from "../lib/fireworks/client";
import { createLiveStore } from "../lib/store/live-store";
import { DEMO_RUN_TASK_TITLE } from "../lib/store/types";
import type { SpaceCoordStore, TaskRecord } from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_ORG_ID,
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
// Live-mode env (the handler answers 501 in mock mode). Saved/restored so the shared
// pglite fork is not left in live mode for other test files.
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
  storageDir = mkdtempSync(path.join(os.tmpdir(), "spacecoord-demo-run-"));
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
// Fixtures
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
/** Agent principal of the seeded demo org (same ids as scripts/seed-demo-live.ts). */
const DEMO_AGENT_ID = "10000000-0000-4000-8000-000000000012";

let keyCounter = 0;
function nextKey(prefix = "demo-key"): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}-${crypto.randomUUID().slice(0, 8)}`;
}

function ownerCtx(key = nextKey()) {
  return {
    principalId: DEMO_OWNER_PRINCIPAL_ID,
    organizationId: DEMO_ORGANIZATION_ID,
    simulated: false,
    idempotencyKey: key,
    traceId: crypto.randomUUID(),
  };
}

function postDemo(
  goalId: string,
  body: unknown = {},
  key: string | null = nextKey(),
): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== null) headers["idempotency-key"] = key;
  return new Request(`http://localhost/api/v1/goals/${goalId}/demo-run`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function successTransport(content: unknown): { transport: FireworksTransport; calls: unknown[] } {
  const handle = createMockTransport(() =>
    jsonHttpResponse(
      completionEnvelope(typeof content === "string" ? content : JSON.stringify(content), {
        id: "chatcmpl-demo-0001",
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

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function readErrorCode(response: Response): Promise<string> {
  const body = await readJson<{ error: { code: string } }>(response);
  return body.error.code;
}

let harness: PgliteHarness;
let store: SpaceCoordStore;

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  // The public demo action attributes every run to the seeded demo owner, so the goal must
  // live in the demo organization for the audit FKs (organization_id, actor principal) to
  // hold — exactly like the live seed (scripts/seed-demo-live.ts).
  await harness.db.query(
    "insert into organizations (id, name, slug) values ($1, $2, $3)",
    [DEMO_ORGANIZATION_ID, "SpaceCoord Demo Org", "spacecoord-demo"],
  );
  await harness.db.query(
    `insert into principals (id, organization_id, principal_type, display_name, auth_user_id)
     values ($1, $2, 'human', 'Demo Owner', $3)`,
    [DEMO_OWNER_PRINCIPAL_ID, DEMO_ORGANIZATION_ID, "10000000-0000-4000-8000-000000000099"],
  );
  await harness.db.query(
    `insert into principals (id, organization_id, principal_type, display_name)
     values ($1, $2, 'agent', 'Due Diligence Agent')`,
    [DEMO_AGENT_ID, DEMO_ORGANIZATION_ID],
  );
  store = createLiveStore(harness.db);
  resetIdempotencyStore();
});

afterEach(async () => {
  await harness.close();
});

// ---------------------------------------------------------------------------
// World builder
// ---------------------------------------------------------------------------

interface DemoWorld {
  goalId: string;
  spaceId: string;
  mandateId: string;
  sampleResponse: typeof SAMPLE_AGENT_RESPONSE;
  demoTask: TaskRecord | null;
}

interface SeedOptions {
  /** "none" seeds a goal with no demo task; "draft" leaves the demo task in draft. */
  demoTaskStatus?: "none" | "draft" | "ready";
}

async function seedWorld(options: SeedOptions = {}): Promise<DemoWorld> {
  const demoTaskStatus = options.demoTaskStatus ?? "ready";
  const goal = (await store.createGoal(GOAL_INPUT, ownerCtx())).data;
  const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, ownerCtx())).data;

  // Fictional vendor packet as documents with extracted pages.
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
        ownerCtx(),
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
        subject_principal_id: DEMO_AGENT_ID,
        allowed_operations: ["task.read", "task.execute", "artifact.create", "artifact.submit"],
        allowed_models: ["auto"],
      },
      ownerCtx(),
    )
  ).data;

  let demoTask: TaskRecord | null = null;
  if (demoTaskStatus !== "none") {
    demoTask = (
      await store.createTask(
        goal.id,
        space.id,
        {
          title: DEMO_RUN_TASK_TITLE,
          description:
            "Public demo action: a real Fireworks Nexus Auto execution with deterministic verification; never auto-accepted.",
          mandate_id: mandate.id,
          acceptance_criteria: [],
          priority: "normal",
        },
        ownerCtx(),
      )
    ).data;
    if (demoTaskStatus === "ready") {
      await store.transitionTask(demoTask.id, { status: "ready" }, ownerCtx());
    }
  }

  const sample = structuredClone(SAMPLE_AGENT_RESPONSE);
  const remap = (fixtureId: string): string => {
    for (const [key, createdId] of documentIdByFixtureKey) {
      if (fixtureId === FIXTURE_DOCUMENT_IDS[key]) return createdId;
    }
    return fixtureId;
  };
  for (const result of sample.criteria_results) {
    for (const reference of result.evidence) {
      reference.document_id = remap(reference.document_id);
    }
  }

  return {
    goalId: goal.id,
    spaceId: space.id,
    mandateId: mandate.id,
    sampleResponse: sample,
    demoTask,
  };
}

// ---------------------------------------------------------------------------
// Validation and preconditions
// ---------------------------------------------------------------------------

describe("POST /api/v1/goals/{goalId}/demo-run — request validation", () => {
  it("answers 400 IDEMPOTENCY_KEY_REQUIRED without an Idempotency-Key", async () => {
    const world = await seedWorld();
    const { transport } = successTransport(world.sampleResponse);
    const response = await demoRunHandler(postDemo(world.goalId, {}, null), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(400);
    expect(await readErrorCode(response)).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("answers 422 VALIDATION_FAILED for a body with an unknown field (.strict())", async () => {
    const world = await seedWorld();
    const { transport } = successTransport(world.sampleResponse);
    const response = await demoRunHandler(
      postDemo(world.goalId, { unknown_field: true }),
      world.goalId,
      { store, client: testClient(transport) },
    );
    expect(response.status).toBe(422);
    const body = await readJson<{
      error: { code: string; details: { issues: Array<{ code: string }> } };
    }>(response);
    expect(body.error.code).toBe("VALIDATION_FAILED");
    expect(body.error.details.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(
      true,
    );
  });

  it("answers 400 INVALID_PATH_PARAM for a non-UUID goalId", async () => {
    const response = await demoRunHandler(postDemo("not-a-uuid"), "not-a-uuid", { store });
    expect(response.status).toBe(400);
    expect(await readErrorCode(response)).toBe("INVALID_PATH_PARAM");
  });
});

describe("POST /api/v1/goals/{goalId}/demo-run — preconditions", () => {
  it("answers 404 GOAL_NOT_FOUND for an unknown goal", async () => {
    const { transport } = successTransport(SAMPLE_AGENT_RESPONSE);
    const response = await demoRunHandler(postDemo(UNKNOWN_UUID), UNKNOWN_UUID, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(404);
    expect(await readErrorCode(response)).toBe("GOAL_NOT_FOUND");
  });

  it("answers 404 DEMO_RUN_TASK_NOT_FOUND when the goal has no demo task", async () => {
    const world = await seedWorld({ demoTaskStatus: "none" });
    const { transport } = successTransport(world.sampleResponse);
    const response = await demoRunHandler(postDemo(world.goalId), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(404);
    const body = await readJson<{ error: { code: string; message: string } }>(response);
    expect(body.error.code).toBe("DEMO_RUN_TASK_NOT_FOUND");
    expect(body.error.message).toBe("No live demo task is staged on this goal.");
  });

  it("answers 409 DEMO_RUN_TASK_NOT_READY when the demo task is still draft", async () => {
    const world = await seedWorld({ demoTaskStatus: "draft" });
    const { transport } = successTransport(world.sampleResponse);
    const response = await demoRunHandler(postDemo(world.goalId), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(409);
    const body = await readJson<{
      error: { code: string; details: { task_id: string; status: string } };
    }>(response);
    expect(body.error.code).toBe("DEMO_RUN_TASK_NOT_READY");
    expect(body.error.details.task_id).toBe(world.demoTask?.id);
    expect(body.error.details.status).toBe("draft");
  });

  it("answers 409 DEMO_RUN_ALREADY_RUNNING when an execution on the demo task is running", async () => {
    const world = await seedWorld();
    const demoTaskId = world.demoTask?.id as string;
    // Insert a real running executions row directly: the guard must see it and refuse.
    await harness.db.query(
      `insert into executions (
         organization_id, goal_id, source_space_id, task_id, principal_id, mandate_id,
         provider, model, status, trace_id, started_at
       ) values ($1, $2, $3, $4, $5, $6, 'fireworks', 'auto', 'running', $7, now())`,
      [DEMO_ORGANIZATION_ID, world.goalId, world.spaceId, demoTaskId, DEMO_AGENT_ID, world.mandateId, crypto.randomUUID()],
    );

    const { transport } = successTransport(world.sampleResponse);
    const response = await demoRunHandler(postDemo(world.goalId), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(409);
    const body = await readJson<{ error: { code: string; details: { task_id: string } } }>(response);
    expect(body.error.code).toBe("DEMO_RUN_ALREADY_RUNNING");
    expect(body.error.details.task_id).toBe(demoTaskId);

    // The Space View gate agrees with the handler.
    const view = await store.getSpaceView(world.goalId);
    expect(view?.agent_activity.demo_run_available).toBe(false);
    expect(view?.agent_activity.demo_run_note).toBe("A demo run is already in progress.");
  });
});

// ---------------------------------------------------------------------------
// Happy path, replay, second click, budget
// ---------------------------------------------------------------------------

describe("POST /api/v1/goals/{goalId}/demo-run — live execution", () => {
  it("runs the agent, submits the draft and records verification (201), then replays per key", async () => {
    const world = await seedWorld();
    const { transport, calls } = successTransport(world.sampleResponse);
    const key = "demo-click-happy-0001";

    const response = await demoRunHandler(postDemo(world.goalId, {}, key), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(201);
    const body = await readJson<{
      data: {
        execution: {
          id: string;
          task_id: string;
          status: string;
          provider: string;
          model: string;
          cost_usd: number | null;
          duration_ms: number | null;
          simulated: boolean;
        };
        artifact_version: { id: string; status: string; version_number: number };
        verification_run: { id: string; result: string; artifact_version_id: string };
        verification_result: string;
        sets_acceptance: boolean;
        note: string;
      };
      events: Array<{ event_id: string; event_seq: number; event_type: string }>;
      request_id: string;
    }>(response);

    // Execution: real record, served model from the provider response, recorded cost.
    expect(body.data.execution.task_id).toBe(world.demoTask?.id);
    expect(body.data.execution.status).toBe("completed");
    expect(body.data.execution.provider).toBe("fireworks");
    expect(body.data.execution.model).toBe(SERVED_MODEL);
    expect(body.data.execution.cost_usd).toBe(RECORDED_COST_USD);
    expect(body.data.execution.simulated).toBe(false);
    expect(body.data.execution.duration_ms).not.toBeNull();
    expect(calls).toHaveLength(1);

    // Draft submitted, verification recorded — and acceptance explicitly NOT set.
    expect(body.data.artifact_version.status).toBe("submitted");
    expect(body.data.artifact_version.version_number).toBe(1);
    expect(body.data.verification_run.artifact_version_id).toBe(body.data.artifact_version.id);
    expect(body.data.verification_run.result).toBe("passed");
    expect(body.data.verification_result).toBe("passed");
    expect(body.data.sets_acceptance).toBe(false);
    expect(body.data.note).toMatch(/never sets/i);

    // Events cover the whole chain and the response id matches the header.
    const eventTypes = body.events.map((event) => event.event_type);
    expect(eventTypes).toEqual(
      expect.arrayContaining([
        "execution.created",
        "execution.started",
        "artifact_version.created",
        "evidence.recorded",
        "execution.completed",
        "artifact_version.submitted",
        "verification_run.recorded",
      ]),
    );
    expect(body.request_id).toBe(response.headers.get("x-request-id"));

    // Response ids agree with the store rows.
    const rows = await store.listGoalExecutionSummaries(world.goalId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(body.data.execution.id);
    expect(rows[0]?.artifact_version_id).toBe(body.data.artifact_version.id);
    expect(rows[0]?.verification_result).toBe("passed");
    expect(rows[0]?.evidence_count).toBe(3);
    expect(rows[0]?.model).toBe(SERVED_MODEL);
    expect(rows[0]?.requested_model).toBe("auto");
    expect(rows[0]?.cost_usd).toBe(RECORDED_COST_USD);
    expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(1);

    // No acceptance decision was recorded anywhere.
    const acceptance = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from acceptance_decisions",
    );
    expect(acceptance.rows[0]?.count).toBe(0);

    // Replay with the SAME key: same execution id + version id, no second Fireworks call.
    const replay = await demoRunHandler(postDemo(world.goalId, {}, key), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    const replayBody = await readJson<{
      data: { execution: { id: string }; artifact_version: { id: string } };
    }>(replay);
    expect(replayBody.data.execution.id).toBe(body.data.execution.id);
    expect(replayBody.data.artifact_version.id).toBe(body.data.artifact_version.id);
    expect(calls).toHaveLength(1);
    expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(1);

    // Second click with a NEW key: a NEW execution; both appear in the activity feed.
    const second = await demoRunHandler(postDemo(world.goalId, {}, nextKey()), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(second.status).toBe(201);
    const secondBody = await readJson<{ data: { execution: { id: string }; artifact_version: { id: string } } }>(second);
    expect(secondBody.data.execution.id).not.toBe(body.data.execution.id);
    expect(secondBody.data.artifact_version.id).not.toBe(body.data.artifact_version.id);
    expect(calls).toHaveLength(2);
    expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(2);

    const twoRows = await store.listGoalExecutionSummaries(world.goalId);
    expect(twoRows).toHaveLength(2);
    expect(twoRows.map((row) => row.id)).toEqual(
      expect.arrayContaining([body.data.execution.id, secondBody.data.execution.id]),
    );
    // Most recent first.
    expect(twoRows[0]?.id).toBe(secondBody.data.execution.id);
    // Regression: every execution resolves its own artifact version — including the second
    // execution, whose version is version_number 2 of the SAME artifact (not a new artifact).
    // Joining on version_number = 1 silently dropped it (live incident 2026-12-18).
    for (const row of twoRows) {
      expect(row.artifact_version_id, `version for exec ${row.id}`).toBeTruthy();
      expect(row.evidence_count, `evidence for exec ${row.id}`).toBe(3);
      expect(row.verification_result, `verification for exec ${row.id}`).toBe("passed");
    }
    expect(twoRows[0]?.artifact_version_id).toBe(secondBody.data.artifact_version.id);
    expect(twoRows[1]?.artifact_version_id).toBe(body.data.artifact_version.id);
    const view = await store.getSpaceView(world.goalId);
    expect(view?.agent_activity.executions).toHaveLength(2);
    expect(view?.agent_activity.total_cost_usd).toBe(0.0084);
  });

  it("answers 429 DEMO_RUN_BUDGET_EXCEEDED once the 24h budget is spent", async () => {
    const world = await seedWorld();
    const { transport, calls } = successTransport(world.sampleResponse);
    process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT = "1";
    try {
      const first = await demoRunHandler(postDemo(world.goalId, {}, nextKey()), world.goalId, {
        store,
        client: testClient(transport),
      });
      expect(first.status).toBe(201);
      expect(calls).toHaveLength(1);

      const second = await demoRunHandler(postDemo(world.goalId, {}, nextKey()), world.goalId, {
        store,
        client: testClient(transport),
      });
      expect(second.status).toBe(429);
      const body = await readJson<{
        error: { code: string; message: string; details: { limit: number; used: number; window_hours: number } };
      }>(second);
      expect(body.error.code).toBe("DEMO_RUN_BUDGET_EXCEEDED");
      expect(body.error.message).toBe("Daily demo budget reached; try again later.");
      expect(body.error.details).toEqual({ limit: 1, used: 1, window_hours: 24 });
      // The refused click never reached Fireworks.
      expect(calls).toHaveLength(1);

      // The Space View gate reports the same budget state.
      const view = await store.getSpaceView(world.goalId);
      expect(view?.agent_activity.demo_run_available).toBe(false);
      expect(view?.agent_activity.demo_run_note).toBe("Daily demo budget reached (1 of 1 in 24h).");
    } finally {
      delete process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT;
    }
  });

  it("answers 501 MOCK_UNSUPPORTED when the deployment runs in mock mode", async () => {
    const world = await seedWorld();
    process.env.SPACECOORD_MODE = "mock";
    try {
      const response = await demoRunHandler(postDemo(world.goalId), world.goalId, { store });
      expect(response.status).toBe(501);
      const body = await readJson<{ error: { code: string; message: string } }>(response);
      expect(body.error.code).toBe("MOCK_UNSUPPORTED");
      expect(body.error.message).toBe(DEMO_RUN_MOCK_MESSAGE);
    } finally {
      delete process.env.SPACECOORD_MODE;
    }
  });
});
