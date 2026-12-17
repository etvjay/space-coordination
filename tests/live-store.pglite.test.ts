import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLiveStore } from "../lib/store/live-store";
import { StoreError } from "../lib/store/types";
import type { CommandContext, SpaceCoordStore } from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_AGENT_ID,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";

const GOAL_INPUT = {
  title: "Evaluate Northstar Data Systems",
  objective: "Prepare an evidence-backed vendor assessment for the stated business use.",
  constraints: ["Use only the supplied fictional vendor packet."],
  definition_of_done: [
    { id: "retention_deletion", title: "Data retention and deletion", mandatory: true },
    { id: "subprocessors", title: "Subprocessor disclosure", mandatory: true },
    { id: "incident_notice", title: "Incident notification terms", mandatory: true },
  ],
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

let keyCounter = 0;
function nextKey(prefix = "live-key"): string {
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

describe("live store against the real migration (PGlite)", () => {
  it("runs the full happy path: goal, spaces, coordination request, events, space view", async () => {
    const goalResult = await store.createGoal(GOAL_INPUT, context());
    expect(goalResult.data.simulated).toBe(false);
    expect(goalResult.data.status).toBe("draft");
    expect(goalResult.data.criteria_revision).toBe("v1");
    expect(goalResult.data.constraints).toEqual(GOAL_INPUT.constraints);
    expect(goalResult.data.definition_of_done).toHaveLength(3);
    expect(goalResult.event.event_seq).toBe(1);
    expect(goalResult.event.event_type).toBe("goal.created");
    expect(goalResult.event.simulated).toBe(false);
    expect(goalResult.event.data).toMatchObject({
      goal_id: goalResult.data.id,
      status: "draft",
      mandatory_criteria_count: 3,
      simulated: false,
    });

    const fetched = await store.getGoal(goalResult.data.id);
    expect(fetched?.id).toBe(goalResult.data.id);
    expect(fetched?.title).toBe(GOAL_INPUT.title);
    expect(await store.getGoal("99999999-9999-4999-8999-999999999999")).toBeNull();

    const dueDiligence = await store.createSourceSpace(
      goalResult.data.id,
      SPACE_INPUT,
      context(),
    );
    expect(dueDiligence.data.simulated).toBe(false);
    expect(dueDiligence.data.lifecycle_status).toBe("draft");
    expect(dueDiligence.data.parent_space_id).toBeNull();
    expect(dueDiligence.event.event_type).toBe("source_space.created");

    const child = await store.createSourceSpace(
      goalResult.data.id,
      { ...SPACE_INPUT, name: "Packet extraction", parent_space_id: dueDiligence.data.id },
      context(),
    );
    expect(child.data.parent_space_id).toBe(dueDiligence.data.id);

    const security = await store.createSourceSpace(
      goalResult.data.id,
      SECOND_SPACE_INPUT,
      context(),
    );

    const request = await store.createCoordinationRequest(
      {
        goal_id: goalResult.data.id,
        requester_space_id: security.data.id,
        target_space_id: dueDiligence.data.id,
        type: "input_required",
        title: "Provide retention and deletion terms",
        description: "The supplied packet does not identify a retention period.",
        required_output: { kind: "source_document_or_explicit_gap" },
        linked_objects: { criterion_ids: ["retention_deletion"] },
      },
      context(),
    );
    expect(request.data.state).toBe("open");
    expect(request.data.requester_principal_id).toBe(TEST_OWNER_ID);
    expect(request.data.simulated).toBe(false);
    expect(request.event.event_type).toBe("coordination_request.created");
    expect(request.event.source_space_id).toBe(security.data.id);
    expect(request.event.target_space_id).toBe(dueDiligence.data.id);
    expect(request.event.event_seq).toBe(5);

    const firstPage = await store.listEvents(goalResult.data.id, 0, 2);
    expect(firstPage.events.map((event) => event.event_seq)).toEqual([1, 2]);
    expect(firstPage.next_cursor).toBe(2);
    const secondPage = await store.listEvents(goalResult.data.id, 2, 2);
    expect(secondPage.events.map((event) => event.event_seq)).toEqual([3, 4]);
    expect(secondPage.next_cursor).toBe(4);
    const lastPage = await store.listEvents(goalResult.data.id, 4, 2);
    expect(lastPage.events.map((event) => event.event_seq)).toEqual([5]);
    expect(lastPage.next_cursor).toBeNull();

    const projection = await store.getSpaceView(goalResult.data.id);
    expect(projection).not.toBeNull();
    if (!projection) return;
    expect(projection.backend).toBe("supabase");
    expect(projection.simulated).toBe(false);
    expect(projection.topology.source_spaces).toHaveLength(3);
    expect(projection.coordination.requests).toHaveLength(1);
    expect(projection.event_cursor).toBe(5);
    for (const metric of Object.values(projection.metrics)) {
      expect(metric.state).toBe("no_data");
      expect(metric.value_seconds).toBeNull();
      expect(metric.sample_size).toBe(0);
      expect(metric.denominator).toBe(0);
      expect(metric.freshness).toBeNull();
    }
    expect(await store.getSpaceView("99999999-9999-4999-8999-999999999999")).toBeNull();

    await expectStoreError(
      store.listEvents("99999999-9999-4999-8999-999999999999", 0, 10),
      "GOAL_NOT_FOUND",
      404,
    );
  });

  it("enforces domain checks and rolls back the transaction when the event insert fails", async () => {
    const goalA = await store.createGoal(GOAL_INPUT, context());
    const goalB = await store.createGoal({ ...GOAL_INPUT, title: "Other Goal" }, context());
    const spaceA = await store.createSourceSpace(goalA.data.id, SPACE_INPUT, context());
    const spaceB = await store.createSourceSpace(goalB.data.id, SPACE_INPUT, context());

    await expectStoreError(
      store.createSourceSpace(
        goalB.data.id,
        { ...SPACE_INPUT, name: "Wrong parent", parent_space_id: spaceA.data.id },
        context(),
      ),
      "PARENT_SPACE_INVALID",
      422,
    );

    const child = await store.createSourceSpace(
      goalA.data.id,
      { ...SPACE_INPUT, name: "Child", parent_space_id: spaceA.data.id },
      context(),
    );
    await expectStoreError(
      store.createSourceSpace(
        goalA.data.id,
        { ...SPACE_INPUT, name: "Grandchild", parent_space_id: child.data.id },
        context(),
      ),
      "PARENT_SPACE_DEPTH_EXCEEDED",
      422,
    );

    await expectStoreError(
      store.createCoordinationRequest(
        {
          goal_id: goalA.data.id,
          requester_space_id: spaceA.data.id,
          target_space_id: spaceB.data.id,
          type: "input_required",
          title: "Cross-goal request",
          description: "Target space belongs to another goal.",
          required_output: { kind: "source_document_or_explicit_gap" },
        },
        context(),
      ),
      "SPACE_NOT_IN_GOAL",
      422,
    );

    await expectStoreError(
      store.createSourceSpace("99999999-9999-4999-8999-999999999999", SPACE_INPUT, context()),
      "GOAL_NOT_FOUND",
      404,
    );

    // Atomicity: an invalid trace_id makes the event insert fail AFTER the goal row insert;
    // the whole transaction (goal + idempotency key) must roll back.
    const rollbackKey = nextKey("rollback-key");
    const rollbackCtx = context({ idempotencyKey: rollbackKey, traceId: "not-a-uuid" });
    await expectStoreError(
      store.createGoal({ ...GOAL_INPUT, title: "Rollback Goal" }, rollbackCtx),
      "DATABASE_CONSTRAINT_VIOLATION",
      409,
    );
    const goals = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from goal_spaces where title = $1",
      ["Rollback Goal"],
    );
    expect(goals.rows[0]?.count).toBe(0);
    const keys = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from idempotency_keys where idempotency_key = $1",
      [rollbackKey],
    );
    expect(keys.rows[0]?.count).toBe(0);
  });

  it("keeps the DB-enforced rejections in force: cross-goal FK, immutability triggers, agent acceptance", async () => {
    const goalA = await store.createGoal(GOAL_INPUT, context());
    const goalB = await store.createGoal({ ...GOAL_INPUT, title: "Other Goal" }, context());
    const spaceA = await store.createSourceSpace(goalA.data.id, SPACE_INPUT, context());
    const spaceB = await store.createSourceSpace(goalB.data.id, SPACE_INPUT, context());

    // 1. Cross-goal parent is rejected by the trigger even when written directly.
    await expect(
      harness.db.query(
        `insert into source_spaces (
           organization_id, goal_id, parent_space_id, name, purpose,
           responsibility_statement, created_by_principal_id
         ) values ($1, $2, $3, 'Cross-goal child', 'P', 'R', $4)`,
        [TEST_ORG_ID, goalB.data.id, spaceA.data.id, TEST_OWNER_ID],
      ),
    ).rejects.toThrow(/SPACE_PARENT_SCOPE/);

    // Cross-goal coordination request is rejected by the composite FK.
    await expect(
      harness.db.query(
        `insert into coordination_requests (
           organization_id, goal_id, requester_space_id, target_space_id,
           requester_principal_id, request_type, title, trace_id
         ) values ($1, $2, $3, $4, $5, 'input_required', 'Cross goal', $6)`,
        [
          TEST_ORG_ID,
          goalA.data.id,
          spaceA.data.id,
          spaceB.data.id,
          TEST_OWNER_ID,
          crypto.randomUUID(),
        ],
      ),
    ).rejects.toThrow(/foreign key|23503/i);

    // 2. Immutability triggers: domain events are append-only.
    const eventRow = await harness.db.query<{ event_id: string }>(
      "select event_id from domain_events where goal_id = $1 order by event_seq asc limit 1",
      [goalA.data.id],
    );
    const eventId = eventRow.rows[0]?.event_id;
    expect(eventId).toBeTruthy();
    await expect(
      harness.db.query("update domain_events set event_type = 'tampered' where event_id = $1", [
        eventId,
      ]),
    ).rejects.toThrow(/IMMUTABLE_RECORD/);
    await expect(
      harness.db.query("delete from domain_events where event_id = $1", [eventId]),
    ).rejects.toThrow(/IMMUTABLE_RECORD/);

    // Submitted artifact versions cannot change content/provenance or be deleted.
    const artifactId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    await harness.db.query(
      `insert into artifacts (
         id, organization_id, goal_id, source_space_id, name, artifact_type, created_by_principal_id
       ) values ($1, $2, $3, $4, 'Vendor findings', 'vendor_findings', $5)`,
      [artifactId, TEST_ORG_ID, goalA.data.id, spaceA.data.id, TEST_OWNER_ID],
    );
    await harness.db.query(
      `insert into artifact_versions (
         id, artifact_id, version_number, content_type, storage_key, content_sha256,
         created_by_principal_id, status, submitted_at
       ) values ($1, $2, 1, 'application/json', 'demo/artifact-1', $3, $4, 'submitted', now())`,
      [versionId, artifactId, "d".repeat(64), TEST_OWNER_ID],
    );
    await expect(
      harness.db.query("update artifact_versions set storage_key = 'demo/tampered' where id = $1", [
        versionId,
      ]),
    ).rejects.toThrow(/IMMUTABLE_ARTIFACT_VERSION/);
    await expect(
      harness.db.query("delete from artifact_versions where id = $1", [versionId]),
    ).rejects.toThrow(/IMMUTABLE_ARTIFACT_VERSION/);

    // 3. Agent acceptance is rejected by the DB trigger; human acceptance succeeds.
    await expect(
      harness.db.query(
        `insert into acceptance_decisions (
           artifact_version_id, decision, reviewer_principal_id, criteria_revision, reason
         ) values ($1, 'accepted', $2, 'v1', 'Agent attempted acceptance.')`,
        [versionId, TEST_AGENT_ID],
      ),
    ).rejects.toThrow(/ACCEPTANCE_REVIEWER_NOT_HUMAN/);
    await harness.db.query(
      `insert into acceptance_decisions (
         artifact_version_id, decision, reviewer_principal_id, criteria_revision, reason
       ) values ($1, 'accepted', $2, 'v1', 'Human reviewed the cited source excerpts.')`,
      [versionId, TEST_OWNER_ID],
    );
    const accepted = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from acceptance_decisions where artifact_version_id = $1",
      [versionId],
    );
    expect(accepted.rows[0]?.count).toBe(1);
  });

  it("persists idempotency keys in Postgres and replays across store instances", async () => {
    const storeA = createLiveStore(harness.db);
    const storeB = createLiveStore(harness.db);
    const ctx = context({ idempotencyKey: "idem-goal-key-0001" });

    const first = await storeA.createGoal(GOAL_INPUT, ctx);
    const replay = await storeB.createGoal(GOAL_INPUT, ctx);
    expect(replay.data.id).toBe(first.data.id);
    expect(replay.event.event_id).toBe(first.event.event_id);
    expect(replay.event.event_seq).toBe(first.event.event_seq);

    const goals = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from goal_spaces where title = $1",
      [GOAL_INPUT.title],
    );
    expect(goals.rows[0]?.count).toBe(1);

    await expectStoreError(
      storeB.createGoal({ ...GOAL_INPUT, title: "Different body same key" }, ctx),
      "IDEMPOTENCY_KEY_REUSED",
      409,
    );

    const keys = await harness.db.query<{
      count: number;
      response_status: number;
      operation: string;
    }>(
      `select count(*)::int as count, min(response_status) as response_status, min(operation) as operation
         from idempotency_keys where idempotency_key = $1`,
      [ctx.idempotencyKey],
    );
    expect(keys.rows[0]?.count).toBe(1);
    expect(keys.rows[0]?.response_status).toBe(201);
    expect(keys.rows[0]?.operation).toBe("goal.create");
  });

  it("persists documents, one-based pages and the extraction lifecycle with sha256 dedupe", async () => {
    const goal = await store.createGoal(GOAL_INPUT, context());
    const otherGoal = await store.createGoal({ ...GOAL_INPUT, title: "Other" }, context());
    const space = await store.createSourceSpace(goal.data.id, SPACE_INPUT, context());
    const otherSpace = await store.createSourceSpace(otherGoal.data.id, SPACE_INPUT, context());

    const sha = "a".repeat(64);
    const created = await store.createDocument(
      goal.data.id,
      {
        source_space_id: space.data.id,
        original_filename: "northstar-service-terms.pdf",
        content_type: "application/pdf",
        byte_size: 4492,
        storage_key: `local-disk:${TEST_ORG_ID}/goals/${goal.data.id}/documents/${sha}.pdf`,
        content_sha256: sha,
      },
      context(),
    );
    expect(created.data.simulated).toBe(false);
    expect(created.data.extraction_status).toBe("pending");
    expect(created.data.extraction_error).toBeNull();
    expect(created.data.page_count).toBe(0);
    expect(created.data.storage_backend).toBe("local_disk");
    expect(created.event.event_type).toBe("document.uploaded");

    const fetched = await store.getDocument(created.data.id);
    expect(fetched?.id).toBe(created.data.id);
    expect(await store.getDocument("99999999-9999-4999-8999-999999999999")).toBeNull();
    expect(await store.getDocumentPages(created.data.id)).toEqual([]);
    expect((await store.listDocuments(goal.data.id)).map((doc) => doc.id)).toEqual([
      created.data.id,
    ]);
    await expectStoreError(
      store.listDocuments("99999999-9999-4999-8999-999999999999"),
      "GOAL_NOT_FOUND",
      404,
    );

    // Duplicate upload of the same bytes to the same goal resolves to the same document.
    const duplicate = await store.createDocument(
      goal.data.id,
      {
        source_space_id: space.data.id,
        original_filename: "copy-of-service-terms.pdf",
        content_type: "application/pdf",
        byte_size: 4492,
        storage_key: `local-disk:${TEST_ORG_ID}/goals/${goal.data.id}/documents/${sha}.pdf`,
        content_sha256: sha,
      },
      context(),
    );
    expect(duplicate.data.id).toBe(created.data.id);
    expect(duplicate.event.event_id).toBe(created.event.event_id);
    expect(await store.listDocuments(goal.data.id)).toHaveLength(1);

    await expectStoreError(
      store.createDocument(
        goal.data.id,
        {
          source_space_id: otherSpace.data.id,
          original_filename: "wrong-space.pdf",
          content_type: "application/pdf",
          byte_size: 10,
          storage_key: "local-disk:wrong-space-key",
          content_sha256: "e".repeat(64),
        },
        context(),
      ),
      "SOURCE_SPACE_GOAL_MISMATCH",
      422,
    );

    const processing = await store.updateDocumentExtraction(created.data.id, {
      status: "processing",
    });
    expect(processing?.extraction_status).toBe("processing");

    const completed = await store.updateDocumentExtraction(created.data.id, {
      status: "completed",
      pages: [
        { page_number: 1, extracted_text: "Page one text." },
        { page_number: 2, extracted_text: "Page two text." },
      ],
    });
    expect(completed?.extraction_status).toBe("completed");
    expect(completed?.page_count).toBe(2);
    const pages = await store.getDocumentPages(created.data.id);
    expect(pages.map((page) => page.page_number)).toEqual([1, 2]);
    expect(pages.map((page) => page.extracted_text)).toEqual(["Page one text.", "Page two text."]);

    // Re-completing with the same pages is idempotent: no duplicate rows or events.
    const completedAgain = await store.updateDocumentExtraction(created.data.id, {
      status: "completed",
      pages: [
        { page_number: 1, extracted_text: "Page one text." },
        { page_number: 2, extracted_text: "Page two text." },
      ],
    });
    expect(completedAgain?.page_count).toBe(2);
    const pageCount = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from document_pages where document_id = $1",
      [created.data.id],
    );
    expect(pageCount.rows[0]?.count).toBe(2);
    const completedEvents = await harness.db.query<{ count: number }>(
      `select count(*)::int as count from domain_events
        where aggregate_id = $1 and event_type = 'document.extraction_completed'`,
      [created.data.id],
    );
    expect(completedEvents.rows[0]?.count).toBe(1);

    // Failure path stores extraction_error and emits document.extraction_failed.
    const failedDoc = await store.createDocument(
      goal.data.id,
      {
        original_filename: "corrupt.pdf",
        content_type: "application/pdf",
        byte_size: 123,
        storage_key: `local-disk:${TEST_ORG_ID}/goals/${goal.data.id}/documents/${"b".repeat(64)}.pdf`,
        content_sha256: "b".repeat(64),
      },
      context(),
    );
    const failed = await store.updateDocumentExtraction(failedDoc.data.id, {
      status: "failed",
      error: "Planted corruption: PDF structure invalid.",
    });
    expect(failed?.extraction_status).toBe("failed");
    expect(failed?.extraction_error).toBe("Planted corruption: PDF structure invalid.");
    const failedEvents = await harness.db.query<{ count: number }>(
      `select count(*)::int as count from domain_events
        where aggregate_id = $1 and event_type = 'document.extraction_failed'`,
      [failedDoc.data.id],
    );
    expect(failedEvents.rows[0]?.count).toBe(1);

    // DB check: failed extraction requires extraction_error.
    await expect(
      harness.db.query(
        "update documents set extraction_status = 'failed', extraction_error = null where id = $1",
        [failedDoc.data.id],
      ),
    ).rejects.toThrow(/check constraint|23514/i);
  });
});
