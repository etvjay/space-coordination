/**
 * Verification integrity/freshness and the advisory support assessment.
 *
 * Pinned here:
 *   - verification findings carry an EVIDENCE_INTEGRITY block: page text hashes verified at
 *     extraction, document bytes unavailable without storage (neutral), freshness current for a
 *     dated document;
 *   - editing the stored page text after extraction makes the next verification FAIL with
 *     integrity_failed=true (PAGE_TEXT_MODIFIED) — evidence that changed is not evidence;
 *   - an old document_date is reported stale, an absent one undated, without failing the run;
 *   - runSupportAssessment records an advisory assessment (advisory_assessments row +
 *     support_assessment.recorded event), never a verification_run, and never changes the
 *     deterministic verification result;
 *   - an assessment with no evidence rows records summary "no_evidence" without a model call;
 *   - a model answer that omits an evidence index is rejected (SUPPORT_ASSESSMENT_OUTPUT_INVALID).
 */

import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFireworksClient } from "../lib/fireworks/client";
import {
  runDeterministicVerification,
  runDueDiligenceExecution,
} from "../lib/execution/orchestrator";
import {
  parseSupportAssessmentOutput,
  runSupportAssessment,
  SupportAssessmentOutputError,
} from "../lib/execution/support-assessment";
import { createLiveStore } from "../lib/store/live-store";
import {
  asExecutionStore,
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
    idempotencyKey: `adv-${randomUUID()}`,
    traceId: randomUUID(),
    ...overrides,
  };
}

async function seedExecutedVersion(documentDate: string | null) {
  const goal = (
    await store.createGoal(
      {
        title: "Advisory goal",
        objective: "Assess support and integrity of evidence.",
        constraints: ["Fictional packet only."],
        definition_of_done: [
          { id: "retention_deletion", title: "Retention period and deletion", mandatory: true },
          { id: "subprocessors", title: "Subprocessor disclosure", mandatory: true },
          { id: "data_residency", title: "Data residency", mandatory: true },
          { id: "incident_notice", title: "Incident notification", mandatory: true },
          { id: "security_assurance", title: "Security assurance", mandatory: true },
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
          document_date: documentDate,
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
  await store.transitionTask(task.id, { status: "ready" }, context());
  const executed = await runDueDiligenceExecution({
    store: executionStore,
    client,
    goalId: goal.id,
    sourceSpaceId: space.id,
    taskId: task.id,
    ctx: context(),
  });
  if (executed.kind !== "completed") throw new Error("execution did not complete");
  return { goal, space, version: executed.artifact_version };
}

type Finding = Record<string, unknown>;

function integrityFinding(findings: unknown[]): Finding {
  const found = findings.find(
    (f) => typeof f === "object" && f !== null && (f as Finding).code === "EVIDENCE_INTEGRITY",
  );
  if (!found) throw new Error("EVIDENCE_INTEGRITY finding missing");
  return found as Finding;
}

describe("verification integrity and freshness findings", () => {
  it("reports verified page hashes and current freshness for an untouched, dated document", async () => {
    const { version } = await seedExecutedVersion("2026-11-01");
    const outcome = await runDeterministicVerification({
      store: executionStore,
      artifactVersionId: version.id,
      ctx: context(),
      now: () => "2026-12-20T12:00:00.000Z",
    });
    expect(outcome.result).toBe("passed");
    const integrity = integrityFinding(outcome.verification_run.findings);
    expect(integrity.integrity_failed).toBe(false);
    const pageText = integrity.page_text as Array<{ status: string }>;
    expect(pageText.length).toBeGreaterThan(0);
    expect(pageText.every((page) => page.status === "verified")).toBe(true);
    const bytes = integrity.document_bytes as Array<{ status: string }>;
    expect(bytes.every((row) => row.status === "unavailable")).toBe(true);
    const freshness = integrity.freshness as Array<{ status: string; age_days: number }>;
    expect(freshness.length).toBeGreaterThan(0);
    expect(freshness.every((row) => row.status === "current")).toBe(true);
    expect(freshness[0]!.age_days).toBe(49);
  });

  it("fails the run when the stored page text was edited after extraction", async () => {
    const { version } = await seedExecutedVersion("2026-11-01");
    const contextBefore = await executionStore.getArtifactVersionContext(version.id);
    const cited = contextBefore?.evidence.find(
      (row) => row.document_id !== null && row.page_number !== null,
    );
    if (!cited || cited.document_id === null || cited.page_number === null) {
      throw new Error("no cited evidence row to tamper with");
    }
    // Tamper with the exact page the version cites.
    await harness.db.query(
      `update document_pages
          set extracted_text = extracted_text || ' (edited after extraction)'
        where document_id = $1 and page_number = $2`,
      [cited.document_id, cited.page_number],
    );
    const outcome = await runDeterministicVerification({
      store: executionStore,
      artifactVersionId: version.id,
      ctx: context(),
      now: () => "2026-12-20T12:00:00.000Z",
    });
    expect(outcome.result).toBe("failed");
    const integrity = integrityFinding(outcome.verification_run.findings);
    expect(integrity.integrity_failed).toBe(true);
    const pageText = integrity.page_text as Array<{ status: string }>;
    expect(pageText.some((page) => page.status === "mismatch")).toBe(true);
  });

  it("reports a stale document as stale without failing the structural result", async () => {
    const { version } = await seedExecutedVersion("2020-01-01");
    const outcome = await runDeterministicVerification({
      store: executionStore,
      artifactVersionId: version.id,
      ctx: context(),
      now: () => "2026-12-20T12:00:00.000Z",
    });
    expect(outcome.result).toBe("passed");
    const integrity = integrityFinding(outcome.verification_run.findings);
    const freshness = integrity.freshness as Array<{ status: string }>;
    expect(freshness.every((row) => row.status === "stale")).toBe(true);
  });

  it("reports an undated document as undated", async () => {
    const { version } = await seedExecutedVersion(null);
    const outcome = await runDeterministicVerificationSafe(version.id);
    const integrity = integrityFinding(outcome.verification_run.findings);
    const freshness = integrity.freshness as Array<{ status: string }>;
    expect(freshness.every((row) => row.status === "undated")).toBe(true);
  });
});

async function runDeterministicVerificationSafe(versionId: string) {
  return runDeterministicVerification({
    store: executionStore,
    artifactVersionId: versionId,
    ctx: context(),
    now: () => "2026-12-20T12:00:00.000Z",
  });
}

describe("advisory support assessment", () => {
  it("records an advisory assessment separately from verification and leaves verification alone", async () => {
    const { version } = await seedExecutedVersion("2026-11-01");
    const versionContext = await executionStore.getArtifactVersionContext(version.id);
    if (!versionContext) throw new Error("version context missing");
    const evidenceCount = versionContext.evidence.length;
    expect(evidenceCount).toBeGreaterThan(0);

    const verdicts = ["supports", "partial", "unclear", "contradicts"] as const;
    const handle = createMockTransport(() =>
      jsonHttpResponse(
        completionEnvelope(
          JSON.stringify({
            findings: Array.from({ length: evidenceCount }, (_, index) => ({
              evidence_index: index,
              verdict: verdicts[index % verdicts.length],
              rationale: `Assessment rationale for evidence ${index}.`,
            })),
          }),
          { id: `chatcmpl-adv-${randomUUID()}` },
        ),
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

    const verificationBefore = await runDeterministicVerification({
      store: executionStore,
      artifactVersionId: version.id,
      ctx: context(),
    });

    const outcome = await runSupportAssessment({
      store: executionStore,
      client,
      runtime: { id: "fireworks-nexus", provider: "fireworks", label: "Fireworks Nexus", model: "auto" },
      artifactVersionId: version.id,
      ctx: context(),
    });
    expect(handle.calls).toHaveLength(1);
    const body = handle.calls[0]!.body as { response_format?: { type?: string } };
    expect(body.response_format?.type).toBe("json_schema");
    expect(outcome.assessment.findings).toHaveLength(evidenceCount);
    expect(outcome.assessment.findings[0]!.verdict).toBe("supports");
    expect(outcome.assessment.summary).toBe("mixed");
    expect(outcome.note).toContain("Advisory only");

    const listed = await store.listAdvisoryAssessments(version.id);
    expect(listed).toHaveLength(1);
    expect(listed?.[0]!.id).toBe(outcome.assessment.id);

    // Verification runs and the verification result are untouched by the assessment.
    const runCount = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from verification_runs where artifact_version_id = $1",
      [version.id],
    );
    expect(runCount.rows[0]!.count).toBe(1);
    const verificationAfter = await runDeterministicVerification({
      store: executionStore,
      artifactVersionId: version.id,
      ctx: context(),
    });
    expect(verificationAfter.result).toBe(verificationBefore.result);
    expect(verificationAfter.result).toBe("passed");
  });

  it("records summary no_evidence without calling the model when there are no evidence rows", async () => {
    const { version } = await seedExecutedVersion("2026-11-01");
    await harness.db.query("delete from evidence where artifact_version_id = $1", [version.id]);
    const handle = createMockTransport(() => {
      throw new Error("model must not be called when there is no evidence");
    });
    const client = createFireworksClient({
      apiKey: "test-key",
      baseUrl: "https://fireworks.test/inference/v1",
      model: "auto",
      transport: handle.transport,
      sleep: async () => {},
      random: () => 0,
      now: () => 0,
    });
    const outcome = await runSupportAssessment({
      store: executionStore,
      client,
      runtime: { id: "fireworks-nexus", provider: "fireworks", label: "Fireworks Nexus", model: "auto" },
      artifactVersionId: version.id,
      ctx: context(),
    });
    expect(handle.calls).toHaveLength(0);
    expect(outcome.assessment.summary).toBe("no_evidence");
    expect(outcome.assessment.findings).toEqual([]);
  });

  it("rejects a model answer that omits an evidence index", () => {
    const items = [
      {
        evidence_index: 0,
        criterion_id: "c1",
        criterion_title: "Criterion",
        quote_text: "quote text here",
        document_id: "doc",
        page_number: 1,
        page_text: "page text",
      },
      {
        evidence_index: 1,
        criterion_id: "c1",
        criterion_title: "Criterion",
        quote_text: "second quote",
        document_id: "doc",
        page_number: 2,
        page_text: "page text",
      },
    ];
    expect(() =>
      parseSupportAssessmentOutput(
        JSON.stringify({ findings: [{ evidence_index: 0, verdict: "supports", rationale: "ok" }] }),
        items,
      ),
    ).toThrow(SupportAssessmentOutputError);
  });
});
