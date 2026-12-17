/**
 * Integration tests for the Phase-2 execution, verification and acceptance routes
 * (lib/api/execution-handlers.ts + lib/execution/orchestrator.ts).
 *
 * Zero real API calls: every Fireworks call goes through the injected mock transport
 * (tests/helpers/mock-transport.ts). The store is the in-memory ExecutionTestStore
 * (tests/helpers/execution-store.ts) layered on the reference mock store.
 *
 * Coverage per the Phase-2 brief:
 *   - full happy path: task → execution → draft version → evidence → verification → submit →
 *     acceptance (with verification_run reference and resulting version status);
 *   - failure paths: agent principal rejected from acceptance (403, before the store);
 *     verification on a wrong page fails with PAGE_OUT_OF_RANGE; Fireworks 500 → execution
 *     persisted failed with FIREWORKS_HTTP_RETRYABLE and no artifact version;
 *   - plus the mandate/state/404/422 guard rails and idempotent replay.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { createFireworksClient } from "../lib/fireworks/client";
import type { FireworksTransport } from "../lib/fireworks/client";
import {
  recordAcceptanceHandler,
  runVerificationHandler,
  startExecutionHandler,
} from "../lib/api/execution-handlers";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { MOCK_ORGANIZATION_ID, MOCK_OWNER_PRINCIPAL_ID, type SessionPrincipal } from "../lib/auth";
import { CHECK_SET_ID } from "../lib/execution/orchestrator";
import { resetMockStore } from "../lib/store/mock-store";
import type { ArtifactVersionRecord, CommandContext, DomainEventRecord } from "../lib/store/types";
import {
  FIXTURE_DOCUMENT_IDS,
  FIXTURE_FILES,
  INITIAL_PACKET_KEYS,
  SAMPLE_AGENT_RESPONSE,
  loadFixturePack,
  type FixtureKey,
} from "./helpers/fixtures";
import { completionEnvelope, createMockTransport, jsonHttpResponse } from "./helpers/mock-transport";
import { createExecutionTestStore, type ExecutionTestStore } from "./helpers/execution-store";

const TEST_AGENT_PRINCIPAL_ID = "00000000-0000-4000-8000-0000000000aa";

const GOAL_BODY = {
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

const TASK_RUBRIC = [
  { id: "retention_deletion", title: "Retention period and post-termination deletion", description: "Exact contractual or vendor document section describing retention and deletion.", mandatory: true },
  { id: "subprocessors", title: "Subprocessor disclosure and change notification", description: "List and relevant notice terms.", mandatory: true },
  { id: "data_residency", title: "Documented storage/processing region", description: "Explicit statement in the supplied packet.", mandatory: true },
  { id: "incident_notice", title: "Incident notification commitment", description: "Exact notice period or contract clause.", mandatory: true },
  { id: "security_assurance", title: "Available independent security assurance", description: "Actual report or attestation scope and date.", mandatory: true },
];

interface DemoWorld {
  store: ExecutionTestStore;
  ctx: CommandContext;
  goalId: string;
  spaceId: string;
  taskId: string;
  versionIds: string[];
  /**
   * SAMPLE_AGENT_RESPONSE remapped to the document ids the store actually assigned.
   * The canned fixture response cites the packet's well-known FIXTURE_DOCUMENT_IDS, but
   * createDocument (reference mock-store semantics) mints fresh UUIDs — a real prompt
   * carries the real ids, so the mock response must be remapped the same way or every
   * candidate would correctly fail DOCUMENT_UNAUTHORIZED / PAGE_OUT_OF_RANGE.
   */
  sampleResponse: typeof SAMPLE_AGENT_RESPONSE;
}

let keyCounter = 0;
function nextKey(prefix = "exec-test"): string {
  keyCounter += 1;
  return `${prefix}-key-${keyCounter}`;
}

function seedContext(): CommandContext {
  return {
    principalId: MOCK_OWNER_PRINCIPAL_ID,
    organizationId: MOCK_ORGANIZATION_ID,
    simulated: true,
    idempotencyKey: nextKey("seed"),
    traceId: crypto.randomUUID(),
  };
}

async function setupDemoWorld(): Promise<DemoWorld> {
  const store = createExecutionTestStore();
  const ctx = seedContext();
  const goal = (await store.createGoal(GOAL_BODY, ctx)).data;
  const space = (
    await store.createSourceSpace(
      goal.id,
      {
        name: "Due Diligence",
        purpose: "Extract vendor facts and source evidence from the supplied packet.",
        responsibility_statement: "Identify supported, missing and conflicting evidence.",
      },
      ctx,
    )
  ).data;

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
          source_space_id: space.id,
          original_filename: FIXTURE_FILES[key],
          content_type: "application/pdf",
          byte_size: 10_000 + docIndex,
          storage_key: `mock-memory:${documentId}`,
          content_sha256: `${String(docIndex).padStart(2, "0")}`.padEnd(64, "0"),
        },
        ctx,
      )
    ).data;
    createdDocumentIdByKey.set(key, document.id);
    await store.updateDocumentExtraction(document.id, {
      status: "completed",
      pages: pages.map((page) => ({ page_number: page.page_number, extracted_text: page.text })),
    });
  }

  // Remap the canned response's evidence document ids from the fixture packet's well-known
  // ids to the ids the store assigned (see DemoWorld.sampleResponse).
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

  const mandate = store.seedMandate({
    goal_id: goal.id,
    source_space_id: space.id,
    subject_principal_id: TEST_AGENT_PRINCIPAL_ID,
    allowed_operations: ["task.read", "task.execute", "artifact.create", "artifact.submit"],
    scope_json: {},
  });
  const task = store.seedTask({
    goal_id: goal.id,
    source_space_id: space.id,
    title: "Due diligence findings — vendor packet",
    description: "Assess the assigned criteria against the supplied packet and cite page-anchored evidence.",
    mandate_id: mandate.id,
    acceptance_criteria: TASK_RUBRIC,
  });

  return {
    store,
    ctx,
    goalId: goal.id,
    spaceId: space.id,
    taskId: task.id,
    versionIds: [],
    sampleResponse,
  };
}

function postExecution(world: { goalId: string; spaceId: string; taskId: string }, key = nextKey()): Request {
  return new Request(
    `http://localhost/api/v1/goals/${world.goalId}/source-spaces/${world.spaceId}/tasks/${world.taskId}/executions`,
    {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify({}),
    },
  );
}

function postCommand(path: string, body: unknown, key = nextKey()): Request {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify(body),
  });
}

function successTransport(
  content: unknown,
  options: { id?: string; status?: number } = {},
): { transport: FireworksTransport; calls: unknown[] } {
  const handle = createMockTransport(() =>
    jsonHttpResponse(completionEnvelope(typeof content === "string" ? content : JSON.stringify(content), {
      id: options.id ?? "chatcmpl-exec-0001",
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

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function runExecution(world: DemoWorld, transport: FireworksTransport, key = nextKey()): Promise<Response> {
  return startExecutionHandler(postExecution(world, key), world.goalId, world.spaceId, world.taskId, {
    store: world.store,
    client: testClient(transport),
  });
}

beforeEach(() => {
  resetMockStore();
  resetIdempotencyStore();
});

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe("POST executions → verification → acceptance (happy path)", () => {
  it("runs the full path: task → execution → draft version → evidence → verification → submit → acceptance", async () => {
    const world = await setupDemoWorld();
    const { transport, calls } = successTransport(world.sampleResponse);
    const response = await runExecution(world, transport, "happy-execution-key-01");
    expect(response.status).toBe(201);
    const body = await readJson<{
      data: {
        execution: {
          id: string;
          status: string;
          provider: string;
          model: string;
          provider_request_id: string | null;
          input_tokens: number | null;
          output_tokens: number | null;
          cost_usd: number | null;
          duration_ms: number | null;
          execution_mode: string;
          simulated: boolean;
        };
        artifact_version: { id: string; status: string; content_sha256: string; version_number: number } | null;
        evidence_ids: string[];
      };
      events: Array<{ event_type: string }>;
    }>(response);

    // Execution record: provider request id, served model, tokens, cost, latency, status.
    expect(body.data.execution.status).toBe("completed");
    expect(body.data.execution.provider).toBe("fireworks");
    expect(body.data.execution.model).toBe("deepseek-v4p1-flash-1214-ultrafast");
    expect(body.data.execution.provider_request_id).toBe("chatcmpl-exec-0001");
    expect(body.data.execution.input_tokens).toBe(1200);
    expect(body.data.execution.output_tokens).toBe(420);
    expect(body.data.execution.cost_usd).toBe(0.00004);
    expect(body.data.execution.duration_ms).not.toBeNull();
    expect((body.data.execution.duration_ms as number) >= 0).toBe(true);
    expect(body.data.execution.execution_mode).toBe("inline");
    expect(body.data.execution.simulated).toBe(true);

    // Draft artifact version + evidence rows.
    expect(body.data.artifact_version).not.toBeNull();
    expect(body.data.artifact_version?.status).toBe("draft");
    expect(body.data.artifact_version?.version_number).toBe(1);
    expect(body.data.artifact_version?.content_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(body.data.evidence_ids).toHaveLength(3);

    // Domain events emitted by the command.
    const eventTypes = body.events.map((event) => event.event_type);
    expect(eventTypes).toEqual(
      expect.arrayContaining([
        "execution.created",
        "execution.started",
        "artifact_version.created",
        "evidence.recorded",
        "execution.completed",
      ]),
    );

    // Exactly one Fireworks call, idempotency-keyed per execution row.
    expect(calls).toHaveLength(1);
    const call = (calls[0] as { headers: Record<string, string> }).headers;
    expect(call["Idempotency-Key"]).toMatch(/^spacecoord-exec-/);

    // The stored draft content keeps provenance (served model, cost, attempts).
    const stored = world.store.getStoredVersionContent(body.data.artifact_version?.id ?? "");
    expect(stored).not.toBeNull();
    expect((stored as { status?: string }).status).toBe("draft");
    expect((stored as { is_acceptance?: boolean }).is_acceptance).toBe(false);

    // Deterministic verification: 3 valid evidence candidates, completeness 3/5.
    const versionId = body.data.artifact_version?.id as string;
    const verifyResponse = await runVerificationHandler(
      postCommand(`/api/v1/artifact-versions/${versionId}/verification-runs`, {}, "verify-key-0001"),
      versionId,
      { store: world.store },
    );
    expect(verifyResponse.status).toBe(201);
    const verifyBody = await readJson<{
      data: {
        verification_run: { id: string; result: string; check_set_id: string; check_set_revision: string };
        result: string;
        completeness: { numerator: number; denominator: number; value: number; covered_criterion_ids: string[]; uncovered_criterion_ids: string[] };
        sets_acceptance: boolean;
        note: string;
      };
    }>(verifyResponse);
    expect(verifyBody.data.result).toBe("passed");
    expect(verifyBody.data.verification_run.check_set_id).toBe(CHECK_SET_ID);
    expect(verifyBody.data.verification_run.check_set_revision).toBe("v1");
    expect(verifyBody.data.completeness.numerator).toBe(3);
    expect(verifyBody.data.completeness.denominator).toBe(5);
    expect(verifyBody.data.completeness.value).toBe(0.6);
    expect(verifyBody.data.completeness.covered_criterion_ids).toEqual(
      expect.arrayContaining(["subprocessors", "data_residency", "incident_notice"]),
    );
    // The coverage-vs-validation-vs-acceptance distinction is stated in the response shape.
    expect(verifyBody.data.sets_acceptance).toBe(false);
    expect(verifyBody.data.note).toMatch(/never sets/i);

    // Submit (the future artifact.submit route; harness stands in for it), then accept.
    await world.store.submitArtifactVersion(versionId, world.ctx);
    const acceptResponse = await recordAcceptanceHandler(
      postCommand(
        `/api/v1/artifact-versions/${versionId}/acceptance`,
        {
          decision: "accepted",
          reason: "Required source references and excerpts were checked against the stated criteria.",
          verification_run_id: verifyBody.data.verification_run.id,
        },
        "accept-key-0001",
      ),
      versionId,
      { store: world.store },
    );
    expect(acceptResponse.status).toBe(201);
    const acceptBody = await readJson<{
      data: {
        acceptance_decision: {
          decision: string;
          reviewer_principal_id: string;
          criteria_revision: string;
          verification_run_id: string | null;
        };
        artifact_version: { id: string; status: string };
      };
      events: Array<{ event_type: string }>;
    }>(acceptResponse);
    expect(acceptBody.data.acceptance_decision.decision).toBe("accepted");
    expect(acceptBody.data.acceptance_decision.reviewer_principal_id).toBe(MOCK_OWNER_PRINCIPAL_ID);
    expect(acceptBody.data.acceptance_decision.criteria_revision).toBe("v1");
    expect(acceptBody.data.acceptance_decision.verification_run_id).toBe(
      verifyBody.data.verification_run.id,
    );
    expect(acceptBody.data.artifact_version.status).toBe("accepted");
    expect(acceptBody.events.map((event) => event.event_type)).toContain(
      "acceptance.decision.recorded",
    );

    // The goal's event ledger reconstructs the whole journey in order.
    const ledger = await world.store.listEvents(world.goalId, 0, 500);
    const ledgerTypes = ledger.events.map((event) => event.event_type);
    const indexOf = (type: string) => ledgerTypes.indexOf(type);
    expect(indexOf("goal.created")).toBeLessThan(indexOf("execution.created"));
    expect(indexOf("execution.created")).toBeLessThan(indexOf("artifact_version.created"));
    expect(indexOf("artifact_version.created")).toBeLessThan(indexOf("verification_run.recorded"));
    expect(indexOf("verification_run.recorded")).toBeLessThan(indexOf("artifact_version.submitted"));
    expect(indexOf("artifact_version.submitted")).toBeLessThan(indexOf("acceptance.decision.recorded"));
  });

  it("replays the stored execution for a repeated idempotency key without a second Fireworks call", async () => {
    const world = await setupDemoWorld();
    const { transport, calls } = successTransport(world.sampleResponse);
    const key = "replay-execution-key-01";
    const first = await runExecution(world, transport, key);
    const firstBody = await readJson<{ data: { execution: { id: string } } }>(first);
    const second = await runExecution(world, transport, key);
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    const secondBody = await readJson<{ data: { execution: { id: string } } }>(second);
    expect(secondBody.data.execution.id).toBe(firstBody.data.execution.id);
    expect(calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Failure paths
// ---------------------------------------------------------------------------

describe("failure paths", () => {
  it("rejects an agent principal from acceptance with 403 before the store is called", async () => {
    const world = await setupDemoWorld();
    const { transport } = successTransport(world.sampleResponse);
    const execution = await runExecution(world, transport, "agent-reject-exec-key-01");
    const executionBody = await readJson<{ data: { artifact_version: { id: string } | null } }>(execution);
    const versionId = executionBody.data.artifact_version?.id as string;
    await world.store.submitArtifactVersion(versionId, world.ctx);

    // Spy: the route must enforce the principal type BEFORE any store/DB write.
    let recordAcceptanceCalls = 0;
    const original = world.store.recordAcceptance.bind(world.store);
    world.store.recordAcceptance = async (...args: Parameters<typeof original>) => {
      recordAcceptanceCalls += 1;
      return original(...args);
    };

    const agentPrincipal: SessionPrincipal = {
      principalId: TEST_AGENT_PRINCIPAL_ID,
      organizationId: MOCK_ORGANIZATION_ID,
      principalType: "agent",
      displayName: "Due Diligence Agent",
      simulated: true,
      authenticated: false,
      capabilities: ["*"],
    };
    const response = await recordAcceptanceHandler(
      postCommand(
        `/api/v1/artifact-versions/${versionId}/acceptance`,
        {
          decision: "accepted",
          reason: "The agent reviewed its own findings and considers them sufficient.",
        },
        "agent-accept-key-0001",
      ),
      versionId,
      { store: world.store, principal: agentPrincipal },
    );
    expect(response.status).toBe(403);
    const body = await readJson<{
      error: { code: string; message: string; details?: { principal_type?: string } };
    }>(response);
    expect(body.error.code).toBe("ACCEPTANCE_REVIEWER_NOT_HUMAN");
    expect(body.error.message).toMatch(/human/i);
    expect(body.error.details?.principal_type).toBe("agent");
    expect(recordAcceptanceCalls).toBe(0);
    // The version was not touched.
    const context = await world.store.getArtifactVersionContext(versionId);
    expect(context?.version.status).toBe("submitted");
  });

  it("fails verification with PAGE_OUT_OF_RANGE when the stored evidence cites a page the document does not have", async () => {
    const world = await setupDemoWorld();
    // Simulated hallucination: the incident-notice quote is real (service terms page 2) but the
    // model cited page 4; the fixture has pages 1-3 only.
    const doctored = structuredClone(world.sampleResponse);
    const incident = (
      doctored.criteria_results as Array<{ criterion_id: string; evidence: Array<{ page_number: number }> }>
    ).find((result) => result.criterion_id === "incident_notice");
    (incident?.evidence[0] as { page_number: number }).page_number = 4;

    const { transport } = successTransport(doctored);
    const execution = await runExecution(world, transport, "wrong-page-exec-key-01");
    expect(execution.status).toBe(201);
    const executionBody = await readJson<{ data: { artifact_version: { id: string } | null } }>(execution);
    const versionId = executionBody.data.artifact_version?.id as string;

    const verifyResponse = await runVerificationHandler(
      postCommand(`/api/v1/artifact-versions/${versionId}/verification-runs`, {}, "wrong-page-verify-01"),
      versionId,
      { store: world.store },
    );
    expect(verifyResponse.status).toBe(201);
    const verifyBody = await readJson<{
      data: {
        result: string;
        verification_run: { result: string };
        completeness: { numerator: number; denominator: number; value: number };
        findings: Array<{ criterion_id?: string; valid?: boolean; failed_checks?: string[]; checks?: Array<{ code: string; passed: boolean }> }>;
      };
    }>(verifyResponse);
    expect(verifyBody.data.result).toBe("failed");
    expect(verifyBody.data.verification_run.result).toBe("failed");
    const failing = verifyBody.data.findings.find((finding) => finding.criterion_id === "incident_notice");
    expect(failing?.valid).toBe(false);
    expect(failing?.failed_checks).toContain("PAGE_OUT_OF_RANGE");
    expect(failing?.checks?.some((check) => check.code === "PAGE_OUT_OF_RANGE" && !check.passed)).toBe(true);
    expect(verifyBody.data.completeness.numerator).toBe(2);
    expect(verifyBody.data.completeness.denominator).toBe(5);
    expect(verifyBody.data.completeness.value).toBe(0.4);
  });

  it("records a failed execution (FIREWORKS_HTTP_RETRYABLE) when Fireworks answers 500 on every attempt, and creates no artifact version", async () => {
    const world = await setupDemoWorld();
    const handle = createMockTransport(() =>
      jsonHttpResponse({ error: "internal" }, { status: 500 }),
    );
    const response = await runExecution(world, handle.transport, "fireworks-500-key-0001");
    // The command succeeded at recording a failed execution — 200, not a 5xx, so the
    // idempotency key is consumed and a same-key retry cannot double-call Fireworks.
    expect(response.status).toBe(200);
    const body = await readJson<{
      data: {
        execution: {
          id: string;
          status: string;
          error_code: string | null;
          error_message_safe: string | null;
          finished_at: string | null;
        };
        artifact_version: unknown;
        evidence_ids: string[];
        error: { code: string; message: string };
      };
      events: Array<{ event_type: string }>;
    }>(response);
    expect(body.data.execution.status).toBe("failed");
    expect(body.data.execution.error_code).toBe("FIREWORKS_HTTP_RETRYABLE");
    expect(body.data.execution.error_message_safe).toMatch(/HTTP 500/);
    expect(body.data.execution.finished_at).not.toBeNull();
    expect(body.data.artifact_version).toBeNull();
    expect(body.data.evidence_ids).toHaveLength(0);
    expect(body.data.error.code).toBe("FIREWORKS_HTTP_RETRYABLE");
    const eventTypes = body.events.map((event) => event.event_type);
    expect(eventTypes).toContain("execution.created");
    expect(eventTypes).toContain("execution.started");
    expect(eventTypes).toContain("execution.failed");
    expect(eventTypes).not.toContain("artifact_version.created");

    // Three transport attempts, all with the same Idempotency-Key.
    expect(handle.calls).toHaveLength(3);
    const keys = new Set(
      handle.calls.map((call) => (call as { headers: Record<string, string> }).headers["Idempotency-Key"]),
    );
    expect(keys.size).toBe(1);

    // No artifact version was persisted for this goal.
    const ledger = await world.store.listEvents(world.goalId, 0, 500);
    expect(ledger.events.some((event) => event.event_type === "artifact_version.created")).toBe(false);

    // A same-key retry replays the failed execution — still exactly three transport calls.
    const replay = await runExecution(world, handle.transport, "fireworks-500-key-0001");
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(handle.calls).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// Guard rails
// ---------------------------------------------------------------------------

describe("guard rails", () => {
  it("answers 404 TASK_NOT_FOUND for an unknown task", async () => {
    const world = await setupDemoWorld();
    const { transport } = successTransport(world.sampleResponse);
    const response = await startExecutionHandler(
      postExecution(world),
      world.goalId,
      world.spaceId,
      "00000000-0000-4000-8000-0000000000ff",
      { store: world.store, client: testClient(transport) },
    );
    expect(response.status).toBe(404);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("TASK_NOT_FOUND");
  });

  it("answers 422 TASK_HAS_NO_MANDATE when the task carries no mandate", async () => {
    const world = await setupDemoWorld();
    const task = world.store.seedTask({
      goal_id: world.goalId,
      source_space_id: world.spaceId,
      title: "Unmandated task",
      acceptance_criteria: TASK_RUBRIC,
    });
    const { transport } = successTransport(world.sampleResponse);
    const response = await startExecutionHandler(
      postExecution({ ...world, taskId: task.id }),
      world.goalId,
      world.spaceId,
      task.id,
      { store: world.store, client: testClient(transport) },
    );
    expect(response.status).toBe(422);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("TASK_HAS_NO_MANDATE");
  });

  it("answers 422 MANDATE_SCOPE_DENIED when the mandate does not allow task.execute", async () => {
    const world = await setupDemoWorld();
    const mandate = world.store.seedMandate({
      goal_id: world.goalId,
      source_space_id: world.spaceId,
      subject_principal_id: TEST_AGENT_PRINCIPAL_ID,
      allowed_operations: ["task.read"],
    });
    const task = world.store.seedTask({
      goal_id: world.goalId,
      source_space_id: world.spaceId,
      title: "Restricted task",
      mandate_id: mandate.id,
      acceptance_criteria: TASK_RUBRIC,
    });
    const { transport } = successTransport(world.sampleResponse);
    const response = await startExecutionHandler(
      postExecution({ ...world, taskId: task.id }),
      world.goalId,
      world.spaceId,
      task.id,
      { store: world.store, client: testClient(transport) },
    );
    expect(response.status).toBe(422);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("MANDATE_SCOPE_DENIED");
  });

  it("answers 404 ARTIFACT_VERSION_NOT_FOUND when verifying an unknown version", async () => {
    const world = await setupDemoWorld();
    const response = await runVerificationHandler(
      postCommand(
        "/api/v1/artifact-versions/00000000-0000-4000-8000-0000000000ff/verification-runs",
        {},
      ),
      "00000000-0000-4000-8000-0000000000ff",
      { store: world.store },
    );
    expect(response.status).toBe(404);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("ARTIFACT_VERSION_NOT_FOUND");
  });

  it("answers 409 ARTIFACT_VERSION_STATE_INVALID when accepting a draft version", async () => {
    const world = await setupDemoWorld();
    const { transport } = successTransport(world.sampleResponse);
    const execution = await runExecution(world, transport, "draft-accept-key-0001");
    const executionBody = await readJson<{ data: { artifact_version: { id: string } | null } }>(execution);
    const versionId = executionBody.data.artifact_version?.id as string;
    const response = await recordAcceptanceHandler(
      postCommand(`/api/v1/artifact-versions/${versionId}/acceptance`, {
        decision: "accepted",
        reason: "Attempt to accept a still-draft version.",
      }),
      versionId,
      { store: world.store },
    );
    expect(response.status).toBe(409);
    const body = await readJson<{ error: { code: string; details?: { current_status?: string } } }>(response);
    expect(body.error.code).toBe("ARTIFACT_VERSION_STATE_INVALID");
    expect(body.error.details?.current_status).toBe("draft");
  });

  it("answers 422 ACCEPTANCE_VERIFICATION_MISMATCH when the verification run belongs to another version", async () => {
    const world = await setupDemoWorld();
    const { transport } = successTransport(world.sampleResponse);
    // Two executions → two versions of the same artifact.
    const first = await runExecution(world, transport, "mismatch-exec-key-0001");
    const second = await runExecution(world, transport, "mismatch-exec-key-0002");
    const firstBody = await readJson<{ data: { artifact_version: { id: string } | null } }>(first);
    const secondBody = await readJson<{ data: { artifact_version: { id: string } | null } }>(second);
    const versionA = firstBody.data.artifact_version?.id as string;
    const versionB = secondBody.data.artifact_version?.id as string;

    const verifyA = await runVerificationHandler(
      postCommand(`/api/v1/artifact-versions/${versionA}/verification-runs`, {}, "mismatch-verify-0001"),
      versionA,
      { store: world.store },
    );
    const verifyABody = await readJson<{ data: { verification_run: { id: string } } }>(verifyA);

    await world.store.submitArtifactVersion(versionB, world.ctx);
    const response = await recordAcceptanceHandler(
      postCommand(
        `/api/v1/artifact-versions/${versionB}/acceptance`,
        {
          decision: "accepted",
          reason: "References a verification run of a different version.",
          verification_run_id: verifyABody.data.verification_run.id,
        },
        "mismatch-accept-0001",
      ),
      versionB,
      { store: world.store },
    );
    expect(response.status).toBe(422);
    const body = await readJson<{ error: { code: string } }>(response);
    expect(body.error.code).toBe("ACCEPTANCE_VERIFICATION_MISMATCH");
  });

  it("answers 501 EXECUTION_STORE_NOT_IMPLEMENTED when the configured store lacks the execution surface", async () => {
    const world = await setupDemoWorld();
    // No deps.store: the handler falls back to getStore(), which in mock mode is the scaffold
    // mock store (goals/spaces/documents only).
    const response = await startExecutionHandler(
      postExecution(world),
      world.goalId,
      world.spaceId,
      world.taskId,
    );
    expect(response.status).toBe(501);
    const body = await readJson<{ error: { code: string; details?: { store_kind?: string } } }>(response);
    expect(body.error.code).toBe("EXECUTION_STORE_NOT_IMPLEMENTED");
    expect(body.error.details?.store_kind).toBe("mock");
  });

  it("answers 400 for a missing Idempotency-Key and 422 for an unknown acceptance field", async () => {
    const world = await setupDemoWorld();
    const { transport } = successTransport(world.sampleResponse);
    const execution = await runExecution(world, transport, "validation-exec-key-01");
    const executionBody = await readJson<{ data: { artifact_version: { id: string } | null } }>(execution);
    const versionId = executionBody.data.artifact_version?.id as string;
    await world.store.submitArtifactVersion(versionId, world.ctx);

    const missingKey = new Request(
      `http://localhost/api/v1/artifact-versions/${versionId}/acceptance`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "accepted", reason: "No idempotency key supplied." }),
      },
    );
    const missingKeyResponse = await recordAcceptanceHandler(missingKey, versionId, {
      store: world.store,
    });
    expect(missingKeyResponse.status).toBe(400);
    const missingKeyBody = await readJson<{ error: { code: string } }>(missingKeyResponse);
    expect(missingKeyBody.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");

    const smuggled = await recordAcceptanceHandler(
      postCommand(`/api/v1/artifact-versions/${versionId}/acceptance`, {
        decision: "accepted",
        reason: "Attempts to smuggle a reviewer identity.",
        reviewer_principal_id: "00000000-0000-4000-8000-0000000000bb",
      }),
      versionId,
      { store: world.store },
    );
    expect(smuggled.status).toBe(422);
    const smuggledBody = await readJson<{
      error: { code: string; details?: { issues: Array<{ path: string; message: string; code: string }> } };
    }>(smuggled);
    expect(smuggledBody.error.code).toBe("VALIDATION_FAILED");
    // Shared zod error contract (lib/api/http.ts formatZodIssues, pinned by tests/api.http.test.ts):
    // zod 3 emits ONE root-level issue for a .strict() unknown key — code "unrecognized_keys",
    // path "(root)" — and names the offending key in the message. The handler already matches
    // that contract, so the test is the side corrected here: assert the contract shape (the
    // smuggled field is named and rejected with 422) instead of a per-key path.
    expect(
      smuggledBody.error.details?.issues.some(
        (issue) =>
          issue.code === "unrecognized_keys" &&
          issue.path === "(root)" &&
          issue.message.includes("reviewer_principal_id"),
      ),
    ).toBe(true);
  });
});
