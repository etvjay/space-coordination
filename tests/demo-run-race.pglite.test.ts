/**
 * Concurrency regressions for the public demo-run route (security audit F1/F2/F3).
 *
 * The sequential invariants (budget, one-in-flight guard, replay) are covered in
 * tests/hardening.pglite.test.ts. These tests pin the RACE-SAFE behavior:
 *
 *   (F1) a concurrent burst with distinct keys cannot spend past the daily limit — the
 *        budget is re-checked inside createExecution's transaction under the task row lock;
 *   (F2) two simultaneous clicks cannot both start an execution — the second request gets
 *        409 DEMO_RUN_ALREADY_RUNNING once the first's running row is committed;
 *   (F3) a same-key retry landing on a fresh process (in-memory idempotency map empty) must
 *        NOT re-issue the provider call: the DB-level replay is flagged and the orchestrator
 *        answers 409 IDEMPOTENCY_KEY_REUSED instead of billing a second generation.
 *
 * Real live store (PGlite, real migrations) + injected mock Fireworks transport: no network,
 * no real spend, but every row is real Postgres written by the real orchestrator.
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
import { DEMO_RUN_TASK_TITLE } from "../lib/store/types";
import type { SpaceCoordStore } from "../lib/store/types";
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
// Live-mode env (the handler answers 501 in mock mode). Saved/restored.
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
  storageDir = mkdtempSync(path.join(os.tmpdir(), "spacecoord-race-"));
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
// Fixtures + helpers (same shapes as tests/hardening.pglite.test.ts)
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

const SERVED_MODEL = "deepseek-v4p1-flash-1214-ultrafast";
const RECORDED_COST_USD = 0.0042;
const DEMO_AGENT_ID = "10000000-0000-4000-8000-000000000012";

let keyCounter = 0;
function nextKey(prefix = "race-key"): string {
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

function postDemo(goalId: string, key: string): Request {
  return new Request(`http://localhost/api/v1/goals/${goalId}/demo-run`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: "{}",
  });
}

function successTransport(
  content: unknown,
  delayMs = 0,
): { transport: FireworksTransport; calls: unknown[] } {
  const handle = createMockTransport(async () => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return jsonHttpResponse(
      completionEnvelope(typeof content === "string" ? content : JSON.stringify(content), {
        id: "chatcmpl-race-0001",
        model: SERVED_MODEL,
        cost: RECORDED_COST_USD,
      }),
    );
  });
  return { transport: handle.transport, calls: handle.calls };
}

function testClient(transport: FireworksTransport) {
  return createFireworksClient({
    apiKey: "fireworks-test-key",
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
  await harness.db.query("insert into organizations (id, name, slug) values ($1, $2, $3)", [
    DEMO_ORGANIZATION_ID,
    "SpaceCoord Demo Org",
    "spacecoord-demo",
  ]);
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

interface DemoWorld {
  goalId: string;
  spaceId: string;
  mandateId: string;
  sampleResponse: typeof SAMPLE_AGENT_RESPONSE;
  demoTaskId: string;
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
    demoTaskId: demoTask.id,
  };
}

async function countRows(table: "executions" | "artifact_versions" | "verification_runs"): Promise<number> {
  const result = await harness.db.query<{ count: number }>(
    `select count(*)::int as count from ${table}`,
  );
  return result.rows[0]?.count ?? 0;
}

// ---------------------------------------------------------------------------
// F1 — concurrent burst cannot spend past the daily limit
// ---------------------------------------------------------------------------

describe("demo-run race: budget under concurrency (F1)", () => {
  it("a 6-request burst against limit=2 admits at most 2 runs and bills at most 2 provider calls", async () => {
    const world = await seedWorld();
    const { transport, calls } = successTransport(world.sampleResponse, 25);
    process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT = "2";
    try {
      const requests = Array.from({ length: 6 }, () => postDemo(world.goalId, nextKey("burst")));
      const responses = await Promise.all(
        requests.map((request) =>
          demoRunHandler(request, world.goalId, { store, client: testClient(transport) }),
        ),
      );
      const statuses = responses.map((response) => response.status);
      const created = statuses.filter((status) => status === 201).length;
      expect(created).toBeLessThanOrEqual(2);
      expect(created).toBeGreaterThanOrEqual(1);
      for (const status of statuses) {
        expect([201, 409, 429]).toContain(status);
      }
      // The invariant: no matter the interleaving, the cap holds on spend and on rows.
      expect(calls.length).toBeLessThanOrEqual(2);
      expect(await countRows("executions")).toBeLessThanOrEqual(2);
      // Every refused request carries the uniform error envelope.
      for (const response of responses) {
        if (response.status === 201) continue;
        const body = (await response.json()) as { error: { code: string } };
        expect(["DEMO_RUN_BUDGET_EXCEEDED", "DEMO_RUN_ALREADY_RUNNING"]).toContain(
          body.error.code,
        );
      }
    } finally {
      delete process.env.SPACECOORD_DEMO_RUN_DAILY_LIMIT;
    }
  });
});

// ---------------------------------------------------------------------------
// F2 — two simultaneous clicks: one run only
// ---------------------------------------------------------------------------

describe("demo-run race: single in-flight guard under concurrency (F2)", () => {
  it("two simultaneous POSTs with distinct keys produce exactly one execution and one provider call", async () => {
    const world = await seedWorld();
    const { transport, calls } = successTransport(world.sampleResponse, 120);
    const responses = await Promise.all([
      demoRunHandler(postDemo(world.goalId, nextKey("pair")), world.goalId, {
        store,
        client: testClient(transport),
      }),
      demoRunHandler(postDemo(world.goalId, nextKey("pair")), world.goalId, {
        store,
        client: testClient(transport),
      }),
    ]);
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409]);
    const refused = responses.find((response) => response.status === 409);
    const refusedBody = (await (refused as Response).json()) as {
      error: { code: string; details?: { task_id?: string } };
    };
    expect(refusedBody.error.code).toBe("DEMO_RUN_ALREADY_RUNNING");
    expect(refusedBody.error.details?.task_id).toBe(world.demoTaskId);
    expect(calls.length).toBe(1);
    expect(await countRows("executions")).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// F3 — cold-instance replay must not re-bill the provider
// ---------------------------------------------------------------------------

describe("demo-run race: cold-instance replay (F3)", () => {
  it("same key after the in-memory map is gone answers 409 and issues NO second provider call", async () => {
    const world = await seedWorld();
    const { transport, calls } = successTransport(world.sampleResponse);
    const key = "race-cold-replay-0001";

    const first = await demoRunHandler(postDemo(world.goalId, key), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(first.status).toBe(201);
    expect(calls.length).toBe(1);
    expect(await countRows("executions")).toBe(1);

    // Simulate a fresh serverless instance: the handler-level idempotency map is empty.
    resetIdempotencyStore();

    const replay = await demoRunHandler(postDemo(world.goalId, key), world.goalId, {
      store,
      client: testClient(transport),
    });
    expect(replay.status).toBe(409);
    const body = (await replay.json()) as {
      error: { code: string; details?: { execution_id?: string } };
    };
    expect(body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(typeof body.error.details?.execution_id).toBe("string");
    // The load-bearing assertion: the paid call was NOT re-issued, no second row.
    expect(calls.length).toBe(1);
    expect(await countRows("executions")).toBe(1);
    expect(await countRows("artifact_versions")).toBe(1);
  });
});
