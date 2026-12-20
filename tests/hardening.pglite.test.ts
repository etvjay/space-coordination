/**
 * Contract-hardening regressions for the public demo-run route and the shared store seams.
 *
 * Real live store (PGlite, real migrations) + the mock Fireworks transport injected through
 * the handler's deps: no network, no real Fireworks call, but every record is a real
 * Postgres row produced by the real orchestrator.
 *
 * Covered:
 *   (a) demo-run budget exhausted → 429 DEMO_RUN_BUDGET_EXCEEDED with {limit, used,
 *       window_hours} details and the uniform error envelope;
 *   (b) running-execution guard → 409 DEMO_RUN_ALREADY_RUNNING (details.task_id);
 *   (c) replay of a completed demo-run key returns the ORIGINAL envelope with
 *       `idempotent-replayed: true` and NO second execution billed — even after the budget
 *       is spent, because the idempotency record is consulted before the preconditions;
 *   plus: same key on a different goal → 409 IDEMPOTENCY_KEY_REUSED; a provider failure
 *   answers 502 EXECUTION_FAILED with the uniform envelope (events inside
 *   error.details.events, no top-level `events` key); respond with an unknown
 *   artifact_version_id → 404 ARTIFACT_VERSION_NOT_FOUND (not 409 constraint violation);
 *   task due_at + rubric description round-trip through the strict create schema.
 */

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { demoRunHandler } from "../lib/api/demo-handlers";
import { DEMO_ORGANIZATION_ID, DEMO_OWNER_PRINCIPAL_ID } from "../lib/auth";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { createFireworksClient, type FireworksTransport } from "../lib/fireworks/client";
import { createLiveStore } from "../lib/store/live-store";
import { DEMO_RUN_TASK_TITLE, StoreError } from "../lib/store/types";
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
  DATABASE_URL: "postgres://user:***@127.0.0.1:5432/spacecoord_test",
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
  storageDir = mkdtempSync(path.join(os.tmpdir(), "spacecoord-hardening-"));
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
function nextKey(prefix = "hardening-key"): string {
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
        id: "chatcmpl-hardening-0001",
        model: SERVED_MODEL,
        cost: RECORDED_COST_USD,
      }),
    ),
  );
  return { transport: handle.transport, calls: handle.calls };
}

/** Non-retryable provider rejection (HTTP 400) → the execution persists status=failed. */
function failingTransport(): { transport: FireworksTransport; calls: unknown[] } {
  const handle = createMockTransport(() =>
    jsonHttpResponse({ error: { message: "upstream rejected the request" } }, { status: 400 }),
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

/** Every error body must be exactly { error: {code, message, details?}, request_id }. */
async function expectUniformErrorEnvelope(
  response: Response,
): Promise<{ code: string; message: string; details?: Record<string, unknown> }> {
  const body = await readJson<{
    error: { code: string; message: string; details?: Record<string, unknown> };
    request_id: string;
  }>(response);
  expect(Object.keys(body).sort()).toEqual(["error", "request_id"]);
  expect(typeof body.request_id).toBe("string");
  expect(Object.keys(body.error).every((k) => ["code", "message", "details"].includes(k))).toBe(
    true,
  );
  expect(typeof body.error.code).toBe("string");
  expect(typeof body.error.message).toBe("string");
  return body.error;
}

let harness: PgliteHarness;
let store: SpaceCoordStore;

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  await harness.db.query(
    "insert into organizations (id, name, slug) values ($1, $2, $3)",
    [DEMO_ORGANIZATION_ID, "SpaceCoord Demo Org", "spacecoord-demo"],
  );
  await harness.db.query(
    `insert into principals (id, organization_id, principal_type, display_name, auth_user_id, email, email_verified_at)
     values ($1, $2, 'human', 'Demo Owner', $3, 'spacecoord-demo-owner@example.test', now())`,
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

async function seedWorld(): Promise<DemoWorld> {
  const goal = (await store.createGoal(GOAL_INPUT, ownerCtx())).data;
  const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, ownerCtx())).data;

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

  const demoTask = (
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
  await store.transitionTask(demoTask.id, { status: "ready" }, ownerCtx());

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

async function countRows(table: "executions" | "artifact_versions" | "verification_runs" | "acceptance_decisions"): Promise<number> {
  const result = await harness.db.query<{ count: number }>(
    `select count(*)::int as count from ${table}`,
  );
  return result.rows[0]?.count ?? 0;
}

// ---------------------------------------------------------------------------
// (a) Budget exhaustion — 429 with {limit, used} details, uniform envelope
// ---------------------------------------------------------------------------

describe("hardening: demo-run budget", () => {
  it("(a) answers 429 DEMO_RUN_BUDGET_EXCEEDED with {limit, used, window_hours} and no provider call", async () => {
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
      const error = await expectUniformErrorEnvelope(second);
      expect(error.code).toBe("DEMO_RUN_BUDGET_EXCEEDED");
      expect(error.message).toBe("Daily demo budget reached; try again later.");
      expect(error.details).toEqual({ limit: 1, used: 1, window_hours: 24 });
      // details carries limit + used as numbers, not strings
      expect(typeof (error.details as { limit: unknown }).limit).toBe("number");
      expect(typeof (error.details as { used: unknown }).used).toBe("number");
      // The refused click never reached Fireworks and never created an execution row.
      expect(calls).toHaveLength(1);
      expect(await countRows("executions")).toBe(1);
    } finally {
      delete process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT;
    }
  });
});

// ---------------------------------------------------------------------------
// (b) Running-execution guard — 409
// ---------------------------------------------------------------------------

describe("hardening: demo-run running-execution guard", () => {
  it("(b) answers 409 DEMO_RUN_ALREADY_RUNNING while an execution on the demo task is running", async () => {
    const world = await seedWorld();
    const demoTaskId = world.demoTask?.id as string;
    await harness.db.query(
      `insert into executions (
         organization_id, goal_id, source_space_id, task_id, principal_id, mandate_id,
         provider, model, status, trace_id, started_at
       ) values ($1, $2, $3, $4, $5, $6, 'fireworks', 'auto', 'running', $7, now())`,
      [
        DEMO_ORGANIZATION_ID,
        world.goalId,
        world.spaceId,
        demoTaskId,
        DEMO_AGENT_ID,
        world.mandateId,
        crypto.randomUUID(),
      ],
    );

    const { transport, calls } = successTransport(world.sampleResponse);
    const response = await demoRunHandler(postDemo(world.goalId, {}, nextKey()), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(409);
    const error = await expectUniformErrorEnvelope(response);
    expect(error.code).toBe("DEMO_RUN_ALREADY_RUNNING");
    expect(error.details).toEqual({ task_id: demoTaskId });
    expect(calls).toHaveLength(0);
    expect(await countRows("executions")).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// (c) Replay of a completed key — original envelope, no second execution billed
// ---------------------------------------------------------------------------

describe("hardening: demo-run idempotent replay", () => {
  it("(c) replays the original 201 envelope with idempotent-replayed header and bills no second execution", async () => {
    const world = await seedWorld();
    const { transport, calls } = successTransport(world.sampleResponse);
    const key = "hardening-click-replay-0001";

    const first = await demoRunHandler(postDemo(world.goalId, {}, key), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(first.status).toBe(201);
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    const firstBody = await readJson<{
      data: { execution: { id: string; cost_usd: number | null }; artifact_version: { id: string } };
      events: Array<{ event_id: string; event_seq: number; event_type: string }>;
      request_id: string;
    }>(first);
    expect(calls).toHaveLength(1);
    expect(await countRows("executions")).toBe(1);
    expect(await countRows("verification_runs")).toBe(1);
    expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(1);

    const replay = await demoRunHandler(postDemo(world.goalId, {}, key), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    const replayBody = await readJson<typeof firstBody>(replay);
    // Byte-for-byte the original envelope: same execution, same version, same request_id.
    expect(replayBody).toEqual(firstBody);
    expect(replayBody.data.execution.id).toBe(firstBody.data.execution.id);
    expect(replayBody.data.artifact_version.id).toBe(firstBody.data.artifact_version.id);
    expect(replayBody.request_id).toBe(firstBody.request_id);
    // NO second execution billed: one provider call, one execution row, one budget unit.
    expect(calls).toHaveLength(1);
    expect(await countRows("executions")).toBe(1);
    expect(await countRows("artifact_versions")).toBe(1);
    expect(await countRows("verification_runs")).toBe(1);
    expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(1);
    // The replay is still marked as never-accepting.
    expect(await countRows("acceptance_decisions")).toBe(0);
  });

  it("(c2) replays the original 201 even after the budget is spent and another run is in flight", async () => {
    const world = await seedWorld();
    const { transport, calls } = successTransport(world.sampleResponse);
    const key = "hardening-click-budget-0002";
    process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT = "1";
    try {
      const first = await demoRunHandler(postDemo(world.goalId, {}, key), world.goalId, {
        store,
        client: testClient(transport),
      });
      expect(first.status).toBe(201);
      const firstBody = await readJson<{ data: { execution: { id: string } } }>(first);

      // A fresh key is refused by the budget (the state the first click created).
      const blocked = await demoRunHandler(postDemo(world.goalId, {}, nextKey()), world.goalId, {
        store,
        client: testClient(transport),
      });
      expect(blocked.status).toBe(429);

      // A second execution is running: a fresh key would get the guard.
      await harness.db.query(
        `insert into executions (
           organization_id, goal_id, source_space_id, task_id, principal_id, mandate_id,
           provider, model, status, trace_id, started_at
         ) values ($1, $2, $3, $4, $5, $6, 'fireworks', 'auto', 'running', $7, now())`,
        [
          DEMO_ORGANIZATION_ID,
          world.goalId,
          world.spaceId,
          world.demoTask?.id,
          DEMO_AGENT_ID,
          world.mandateId,
          crypto.randomUUID(),
        ],
      );
      const guarded = await demoRunHandler(postDemo(world.goalId, {}, nextKey()), world.goalId, {
        store,
        client: testClient(transport),
      });
      expect(guarded.status).toBe(409);
      expect((await readJson<{ error: { code: string } }>(guarded)).error.code).toBe(
        "DEMO_RUN_ALREADY_RUNNING",
      );

      // Two rows now count against the window: the completed run + the in-flight one.
      const budgetUsedBeforeReplay = await store.countRecentDemoRuns(world.goalId, 24);
      expect(budgetUsedBeforeReplay).toBe(2);

      // The completed key still replays its original 201 — idempotency is consulted BEFORE
      // the budget and running-execution preconditions.
      const replay = await demoRunHandler(postDemo(world.goalId, {}, key), world.goalId, {
        store,
        client: testClient(transport),
      });
      expect(replay.status).toBe(201);
      expect(replay.headers.get("idempotent-replayed")).toBe("true");
      const replayBody = await readJson<{ data: { execution: { id: string } } }>(replay);
      expect(replayBody.data.execution.id).toBe(firstBody.data.execution.id);
      expect(calls).toHaveLength(1);
      // The replay added no execution row of its own.
      expect(await store.countRecentDemoRuns(world.goalId, 24)).toBe(budgetUsedBeforeReplay);
      expect(await countRows("executions")).toBe(2);
    } finally {
      delete process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT;
    }
  });

  it("(c3) answers 409 IDEMPOTENCY_KEY_REUSED when the same key is sent for a different goal", async () => {
    const worldA = await seedWorld();
    const worldB = await seedWorld();
    const { transport, calls } = successTransport(worldA.sampleResponse);
    const key = "hardening-click-crossgoal-0003";

    const first = await demoRunHandler(postDemo(worldA.goalId, {}, key), worldA.goalId, {
      store,
      client: testClient(transport),
    });
    expect(first.status).toBe(201);
    expect(calls).toHaveLength(1);

    const conflict = await demoRunHandler(postDemo(worldB.goalId, {}, key), worldB.goalId, {
      store,
      client: testClient(transport),
    });
    expect(conflict.status).toBe(409);
    const error = await expectUniformErrorEnvelope(conflict);
    expect(error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(calls).toHaveLength(1);
    expect(await countRows("executions")).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Error envelope uniformity on the 502 failure path
// ---------------------------------------------------------------------------

describe("hardening: demo-run failure envelope", () => {
  it("answers 502 EXECUTION_FAILED with the uniform error envelope and events inside error.details", async () => {
    const world = await seedWorld();
    const { transport, calls } = failingTransport();

    const response = await demoRunHandler(postDemo(world.goalId, {}, nextKey()), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(response.status).toBe(502);
    expect(calls).toHaveLength(1);
    const error = await expectUniformErrorEnvelope(response);
    expect(error.code).toBe("EXECUTION_FAILED");
    const details = error.details as {
      code: string;
      message: string;
      execution_id: string;
      status: string;
      events: Array<{ event_id: string; event_seq: number; event_type: string }>;
    };
    expect(details.status).toBe("failed");
    expect(details.code).toBe("FIREWORKS_HTTP_ERROR");
    expect(typeof details.execution_id).toBe("string");
    expect(Array.isArray(details.events)).toBe(true);
    expect(details.events.map((e) => e.event_type)).toContain("execution.failed");
    for (const event of details.events) {
      expect(Object.keys(event).sort()).toEqual(["event_id", "event_seq", "event_type"]);
    }

    // The failed execution row is persisted; nothing was submitted or accepted.
    expect(await countRows("executions")).toBe(1);
    expect(await countRows("artifact_versions")).toBe(0);
    expect(await countRows("acceptance_decisions")).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Store seam: respond with an unknown artifact version → 404, not 409
// ---------------------------------------------------------------------------

describe("hardening: coordination respond artifact-version existence", () => {
  it("answers 404 ARTIFACT_VERSION_NOT_FOUND for an unknown artifact_version_id", async () => {
    const world = await seedWorld();
    const targetSpace = (
      await store.createSourceSpace(
        world.goalId,
        {
          name: "Legal Review",
          purpose: "Review vendor terms.",
          responsibility_statement: "Confirm contractual commitments.",
        },
        ownerCtx(),
      )
    ).data;
    const request = (
      await store.createCoordinationRequest(
        {
          goal_id: world.goalId,
          requester_space_id: world.spaceId,
          target_space_id: targetSpace.id,
          type: "artifact_request",
          title: "Need the latest assessment",
          description: "Please share the current assessment version.",
          required_output: { kind: "artifact_version" },
        },
        ownerCtx(),
      )
    ).data;

    await expect(
      store.respondToCoordinationRequest(
        request.id,
        { artifact_version_id: UNKNOWN_UUID },
        ownerCtx(),
      ),
    ).rejects.toMatchObject({
      name: "StoreError",
      code: "ARTIFACT_VERSION_NOT_FOUND",
      httpStatus: 404,
    });

    // The request is untouched: still open, no response row recorded.
    const row = await harness.db.query<{ state: string }>(
      "select state from coordination_requests where id = $1",
      [request.id],
    );
    expect(row.rows[0]?.state).toBe("open");
    const responses = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from coordination_responses",
    );
    expect(responses.rows[0]?.count).toBe(0);

    // Sanity: a StoreError instance carries the documented code and status.
    try {
      await store.respondToCoordinationRequest(
        request.id,
        { artifact_version_id: UNKNOWN_UUID },
        ownerCtx(),
      );
      expect.unreachable("respond should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(StoreError);
      expect((error as StoreError).httpStatus).toBe(404);
    }
  });
});

// ---------------------------------------------------------------------------
// Store seam: task due_at + rubric description round-trip
// ---------------------------------------------------------------------------

describe("hardening: task create schema and record parity", () => {
  it("persists due_at and rubric description supplied on task.create", async () => {
    const world = await seedWorld();
    const dueAt = "2026-12-31T00:00:00.000Z";
    const created = (
      await store.createTask(
        world.goalId,
        world.spaceId,
        {
          title: "Confirm subprocessor list",
          description: "Check the subprocessor table against the DPA.",
          mandate_id: world.mandateId,
          acceptance_criteria: [
            {
              id: "subprocessor_table",
              title: "Subprocessor table present",
              description: "The table must name every subprocessor and its purpose.",
              mandatory: true,
            },
          ],
          priority: "high",
          due_at: dueAt,
        },
        ownerCtx(),
      )
    ).data;

    expect(created.due_at).toBe(dueAt);
    expect(created.acceptance_criteria).toEqual([
      {
        id: "subprocessor_table",
        title: "Subprocessor table present",
        description: "The table must name every subprocessor and its purpose.",
        mandatory: true,
      },
    ]);

    // Re-read from the database: the column really holds the due date and the rubric note.
    const reloaded = await harness.db.query<{
      due_at: Date | string | null;
      acceptance_criteria: Array<{ description?: string }>;
    }>("select due_at, acceptance_criteria from tasks where id = $1", [created.id]);
    const row = reloaded.rows[0];
    expect(row?.due_at).not.toBeNull();
    expect(new Date(row?.due_at as string).toISOString()).toBe(dueAt);
    expect(row?.acceptance_criteria[0]?.description).toBe(
      "The table must name every subprocessor and its purpose.",
    );

    // A task created without due_at reports null (not undefined).
    expect(world.demoTask?.due_at).toBeNull();
  });
});
