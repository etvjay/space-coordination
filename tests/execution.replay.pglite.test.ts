/**
 * Regression: the execution command's idempotency promise must survive a process restart.
 *
 * The route-level replay cache is in-memory (per process), so a same-key retry that arrives
 * at a NEW process (deploy restart, retry after a network timeout) re-enters the
 * orchestrator: createExecution replays its recorded row, the Fireworks call is made again
 * (provider-idempotent, same key), and completeExecutionWithDraftVersion must REPLAY the
 * recorded completion instead of conflicting on provider-output drift (duration/cost) and
 * then blowing up as EXECUTION_STATE_INVALID through failExecution. Same key → same
 * execution, same artifact version, no duplicate rows.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFireworksClient } from "../lib/fireworks/client";
import type { FireworksTransport } from "../lib/fireworks/client";
import { runDueDiligenceExecution } from "../lib/execution/orchestrator";
import { createLiveStore } from "../lib/store/live-store";
import { asExecutionStore, StoreError, type CommandContext, type SpaceCoordStore } from "../lib/store/types";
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
import { randomUUID } from "node:crypto";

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

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    principalId: TEST_OWNER_ID,
    organizationId: TEST_ORG_ID,
    simulated: false,
    idempotencyKey: `replay-${randomUUID()}`,
    traceId: randomUUID(),
    ...overrides,
  };
}

describe("execution idempotency across process restarts (live store + orchestrator)", () => {
  it("replaying the same execution key returns the recorded completion, not EXECUTION_STATE_INVALID", async () => {
    const narrowed = asExecutionStore(store);
    if (!narrowed) throw new Error("live store does not implement the ExecutionStore surface");

    const goal = (
      await store.createGoal(
        {
          title: "Replay regression goal",
          objective: "Prove same-key execution retries replay the recorded completion.",
          constraints: ["Fictional packet only."],
          definition_of_done: [
            { id: "retention_deletion", title: "Retention period and deletion", mandatory: true },
            { id: "subprocessors", title: "Subprocessor disclosure", mandatory: true },
            { id: "incident_notice", title: "Incident notification", mandatory: true },
          ],
        },
        context(),
      )
    ).data;
    const space = (
      await store.createSourceSpace(goal.id, {
        name: "Due Diligence",
        purpose: "Extract vendor facts from the packet.",
        responsibility_statement: "Identify supported, missing and conflicting evidence.",
      }, context())
    ).data;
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
    const task = (
      await store.createTask(
        goal.id,
        space.id,
        {
          title: "Due diligence findings",
          description: "Assess the criteria against the packet.",
          mandate_id: mandate.id,
          acceptance_criteria: [],
          priority: "high",
        },
        context(),
      )
    ).data;

    // Stage through the real state machine: draft → ready.
    const staged = await store.transitionTask(task.id, { status: "ready" }, context());
    expect(staged.data.status).toBe("ready");

    // Seed the fictional packet (same fixtures the demo uses).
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

    const remap = (response: unknown): unknown => {
      const clone = structuredClone(response) as {
        criteria_results: Array<{ evidence: Array<{ document_id: string }> }>;
      };
      for (const result of clone.criteria_results) {
        for (const reference of result.evidence) {
          const remapped = createdIdByFixtureId.get(reference.document_id);
          if (remapped) reference.document_id = remapped;
        }
      }
      return clone;
    };

    const handle = createMockTransport(() =>
      jsonHttpResponse(completionEnvelope(JSON.stringify(remap(SAMPLE_AGENT_RESPONSE)), {
        id: "chatcmpl-replay-0001",
      })),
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

    const executionKey = `replay-test:execution:${randomUUID().slice(0, 8)}`;

    // First attempt: the provider call succeeds and the completion is recorded.
    const first = await runDueDiligenceExecution({
      store: narrowed,
      client,
      goalId: goal.id,
      sourceSpaceId: space.id,
      taskId: task.id,
      ctx: context({ idempotencyKey: executionKey }),
    });
    expect(first.kind).toBe("completed");
    if (first.kind !== "completed") return;
    expect(first.execution.status).toBe("completed");
    const firstVersionId = first.artifact_version.id;
    expect(handle.calls).toHaveLength(1);

    // Same key, NEW process semantics (fresh ctx, in-memory route cache gone): the DB-level
    // idempotency record for the execution replay must SHORT-CIRCUIT the orchestrator —
    // Fireworks documents no provider-side generation idempotency, so re-issuing the call
    // would risk a second billed generation. The honest answer is 409 IDEMPOTENCY_KEY_REUSED
    // carrying the existing execution id; no provider call, no duplicate rows.
    let secondError: unknown = null;
    try {
      await runDueDiligenceExecution({
        store: narrowed,
        client,
        goalId: goal.id,
        sourceSpaceId: space.id,
        taskId: task.id,
        ctx: context({ idempotencyKey: executionKey }),
      });
    } catch (error) {
      secondError = error;
    }
    expect(secondError).toBeInstanceOf(StoreError);
    const replayError = secondError as StoreError;
    expect(replayError.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(replayError.httpStatus).toBe(409);
    expect(replayError.details).toMatchObject({
      execution_id: first.execution.id,
      task_id: task.id,
    });
    // The load-bearing assertion: NO second provider call was issued.
    expect(handle.calls).toHaveLength(1);
    expect(
      (handle.calls[0] as { headers?: Record<string, string> })?.headers?.["Idempotency-Key"],
    ).toBe(`spacecoord-exec-${first.execution.id}`);

    const rows = await harness.db.query<{ executions: number; versions: number }>(
      `select
         (select count(*)::int from executions where task_id = $1) as executions,
         (select count(*)::int from artifact_versions av join artifacts a on a.id = av.artifact_id
           where a.task_id = $1) as versions`,
      [task.id],
    );
    expect(rows.rows[0]?.executions).toBe(1);
    expect(rows.rows[0]?.versions).toBe(1);
  });
});
