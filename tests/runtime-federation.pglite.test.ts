/**
 * Cross-runtime federation and the goal performance view.
 *
 * Pinned here:
 *   - an execution records the runtime that served it (executions.runtime_id, executions.provider)
 *     and a goal can hold executions from more than one runtime;
 *   - a mandate that pins scope_json.allowed_runtimes refuses an execution on any other runtime
 *     (422 MANDATE_SCOPE_DENIED) before any provider call or execution row;
 *   - GET-equivalent getGoalPerformance reports, per agent: scope (mandates' Source Spaces),
 *     executions, success_rate (null until something finished), models/runtimes served, versions
 *     produced, acceptance_rate (null until a human decides), evidence anchors;
 *   - per human: roles with scope, commands from the event ledger, acceptance decisions,
 *     verifications run, documents uploaded;
 *   - a goal id that does not exist answers null (never an empty object).
 */

import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFireworksClient } from "../lib/fireworks/client";
import { runDueDiligenceExecution } from "../lib/execution/orchestrator";
import { recordAcceptanceDecision } from "../lib/execution/orchestrator";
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
import {
  FIXTURE_DOCUMENT_IDS,
  FIXTURE_FILES,
  INITIAL_PACKET_KEYS,
  SAMPLE_AGENT_RESPONSE,
  loadFixturePack,
  type FixtureKey,
} from "./helpers/fixtures";
import { completionEnvelope, createMockTransport, jsonHttpResponse } from "./helpers/mock-transport";

let harness: PgliteHarness;
let store: SpaceCoordStore;
let executionStore: ExecutionStore;

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  store = createLiveStore(harness.db);
  const narrowed = asExecutionStore(store);
  if (!narrowed) throw new Error("live store does not implement the ExecutionStore surface");
  executionStore = narrowed;
});

afterEach(async () => {
  await harness.close();
});

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    principalId: TEST_OWNER_ID,
    organizationId: TEST_ORG_ID,
    simulated: false,
    idempotencyKey: `fed-${randomUUID()}`,
    traceId: randomUUID(),
    ...overrides,
  };
}

async function seedGoalWithPacket() {
  const goal = (
    await store.createGoal(
      {
        title: "Federation goal",
        objective: "Run two runtimes on one goal and report who did what.",
        constraints: ["Fictional packet only."],
        definition_of_done: [
          { id: "retention_deletion", title: "Retention period and deletion", mandatory: true },
          { id: "subprocessors", title: "Subprocessor disclosure", mandatory: true },
        ],
      },
      context(),
    )
  ).data;
  const space = (
    await store.createSourceSpace(
      goal.id,
      {
        name: "Due Diligence",
        purpose: "Extract vendor facts from the packet.",
        responsibility_statement: "Identify supported and missing evidence.",
      },
      context(),
    )
  ).data;
  const fixturePages = loadFixturePack(INITIAL_PACKET_KEYS);
  const createdIdByFixtureId = new Map<string, string>();
  let docIndex = 0;
  for (const key of INITIAL_PACKET_KEYS as FixtureKey[]) {
    docIndex += 1;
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
          document_date: "2026-11-01",
        },
        context(),
      )
    ).data;
    createdIdByFixtureId.set(FIXTURE_DOCUMENT_IDS[key], document.id);
    await store.updateDocumentExtraction(document.id, {
      status: "completed",
      pages: fixturePages
        .filter((page) => page.document_id === FIXTURE_DOCUMENT_IDS[key])
        .map((page) => ({ page_number: page.page_number, extracted_text: page.text })),
    });
  }
  return { goal, space, createdIdByFixtureId };
}

function makeClient(createdIdByFixtureId: Map<string, string>) {
  const remap = (response: unknown): unknown => {
    const clone = structuredClone(response) as {
      criteria_results: Array<{ evidence: Array<{ document_id: string }> }>;
    };
    for (const result of clone.criteria_results) {
      for (const reference of result.evidence) {
        const mapped = createdIdByFixtureId.get(reference.document_id);
        if (mapped) reference.document_id = mapped;
      }
    }
    return clone;
  };
  const handle = createMockTransport(() =>
    jsonHttpResponse(
      completionEnvelope(JSON.stringify(remap(SAMPLE_AGENT_RESPONSE)), {
        id: `chatcmpl-${randomUUID()}`,
      }),
    ),
  );
  const client = createFireworksClient({
    apiKey: "test-key",
    baseUrl: "https://fireworks.test/inference/v1",
    model: "auto",
    transport: handle.transport,
    sleep: async () => {},
    random: () => 0,
    now: () => 0,
  });
  return { client, handle };
}

async function seedTask(goalId: string, spaceId: string, mandateId: string, title: string) {
  const task = (
    await store.createTask(
      goalId,
      spaceId,
      {
        title,
        description: "Assess the criteria against the packet.",
        mandate_id: mandateId,
        acceptance_criteria: [],
        priority: "high",
      },
      context(),
    )
  ).data;
  await store.transitionTask(task.id, { status: "ready" }, context());
  return task;
}

describe("runtime federation and performance", () => {
  it("records the runtime per execution, lets a goal mix runtimes, and reports per-agent performance", async () => {
    const { goal, space, createdIdByFixtureId } = await seedGoalWithPacket();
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

    // Run 1 on the default Fireworks Nexus runtime.
    const taskOne = await seedTask(goal.id, space.id, mandate.id, "Due diligence findings one");
    const fireworks = makeClient(createdIdByFixtureId);
    const first = await runDueDiligenceExecution({
      store: executionStore,
      client: fireworks.client,
      goalId: goal.id,
      sourceSpaceId: space.id,
      taskId: taskOne.id,
      ctx: context(),
    });
    expect(first.kind).toBe("completed");
    if (first.kind !== "completed") return;
    expect(first.execution.runtime_id).toBe("fireworks-nexus");
    expect(first.execution.provider).toBe("fireworks");

    // Run 2 on a second runtime adapter (the same protocol client behind a different identity).
    const taskTwo = await seedTask(goal.id, space.id, mandate.id, "Due diligence findings two");
    const local = makeClient(createdIdByFixtureId);
    const second = await runDueDiligenceExecution({
      store: executionStore,
      client: local.client,
      runtime: {
        id: "openai-compatible",
        provider: "vllm-local",
        label: "Local vLLM",
        model: "local-model",
        baseUrl: "http://127.0.0.1:8000/v1",
        chat: local.client.chat,
      },
      goalId: goal.id,
      sourceSpaceId: space.id,
      taskId: taskTwo.id,
      ctx: context(),
    });
    expect(second.kind).toBe("completed");
    if (second.kind !== "completed") return;
    expect(second.execution.runtime_id).toBe("openai-compatible");
    expect(second.execution.provider).toBe("vllm-local");

    // A human accepts one of the produced versions so acceptance has a denominator.
    const versionId = first.artifact_version.id;
    await store.submitArtifactVersion(versionId, context());
    const accepted = await recordAcceptanceDecision({
      store: executionStore,
      artifactVersionId: versionId,
      decision: "accepted",
      reason: "Meets the criteria on review.",
      ctx: context(),
    });
    expect(accepted.acceptance.decision).toBe("accepted");

    const performance = await store.getGoalPerformance(goal.id);
    expect(performance).not.toBeNull();
    if (!performance) return;
    expect(performance.totals.executions).toBe(2);
    expect(performance.totals.artifact_versions).toBe(2);
    expect(performance.totals.accepted_versions).toBe(1);

    const agent = performance.agents.find((a) => a.principal_id === TEST_AGENT_ID);
    expect(agent).toBeDefined();
    if (!agent) return;
    expect(agent.scope.source_space_ids).toEqual([space.id]);
    expect(agent.scope.source_space_names).toEqual(["Due Diligence"]);
    expect(agent.scope.mandates_active).toBe(1);
    expect(agent.executions.total).toBe(2);
    expect(agent.executions.completed).toBe(2);
    expect(agent.executions.success_rate).toBe(1);
    expect(agent.executions.models_served).toEqual(["deepseek-v4p1-flash-1214-ultrafast"]);
    expect(agent.executions.runtimes_served).toEqual(["fireworks-nexus", "openai-compatible"]);
    expect(agent.artifacts.versions_produced).toBe(2);
    expect(agent.artifacts.accepted).toBe(1);
    expect(agent.artifacts.pending_review).toBe(1);
    expect(agent.artifacts.acceptance_rate).toBe(1);
    expect(agent.evidence_anchors_recorded).toBeGreaterThan(0);
    expect(agent.last_active_at).not.toBeNull();

    const human = performance.humans.find((h) => h.principal_id === TEST_OWNER_ID);
    expect(human).toBeDefined();
    if (!human) return;
    expect(human.acceptance_decisions.accepted).toBe(1);
    expect(human.acceptance_decisions.total).toBe(1);
    expect(human.commands.total).toBeGreaterThan(0);
    expect(human.roles.some((role) => role.role === "owner")).toBe(true);
    expect(human.last_active_at).not.toBeNull();
  });

  it("refuses a runtime the mandate does not allow, before any execution row or provider call", async () => {
    const { goal, space, createdIdByFixtureId } = await seedGoalWithPacket();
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
    // Pin the mandate to the Fireworks runtime only.
    await harness.db.query(
      `update mandates set scope_json = scope_json || '{"allowed_runtimes":["fireworks-nexus"]}'::jsonb where id = $1`,
      [mandate.id],
    );
    const task = await seedTask(goal.id, space.id, mandate.id, "Pinned runtime task");
    const local = makeClient(createdIdByFixtureId);

    let error: unknown = null;
    try {
      await runDueDiligenceExecution({
        store: executionStore,
        client: local.client,
        runtime: {
          id: "openai-compatible",
          provider: "vllm-local",
          label: "Local vLLM",
          model: "local-model",
          baseUrl: "http://127.0.0.1:8000/v1",
          chat: local.client.chat,
        },
        goalId: goal.id,
        sourceSpaceId: space.id,
        taskId: task.id,
        ctx: context(),
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(StoreError);
    const denied = error as StoreError;
    expect(denied.code).toBe("MANDATE_SCOPE_DENIED");
    expect(denied.httpStatus).toBe(422);
    expect(denied.details?.allowed_runtimes).toEqual(["fireworks-nexus"]);
    expect(local.handle.calls).toHaveLength(0);

    const performance = await store.getGoalPerformance(goal.id);
    expect(performance?.totals.executions).toBe(0);
  });

  it("returns null for a goal that does not exist", async () => {
    const missing = await store.getGoalPerformance(randomUUID());
    expect(missing).toBeNull();
  });
});
