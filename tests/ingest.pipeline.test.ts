import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractPdfPages } from "../lib/ingest/pdf";
import { ingestDocument } from "../lib/ingest/pipeline";
import { createLiveStore } from "../lib/store/live-store";
import type { CommandContext, DocumentExtractionUpdate, SpaceCoordStore } from "../lib/store/types";
import { resolveDocumentStorage, resetMockDocumentStorage, type DocumentStorage } from "../lib/storage";
import { buildDocumentStorageKey } from "../lib/storage/keys";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";

const ROOT = process.cwd();
const SERVICE_TERMS_PATH = "demo-fixtures/pdf/northstar-service-terms.pdf";

function fixtureBytes(relativePath: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(ROOT, relativePath)));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function ctx(key: string): CommandContext {
  return {
    principalId: TEST_OWNER_ID,
    organizationId: TEST_ORG_ID,
    simulated: false,
    idempotencyKey: key,
    traceId: crypto.randomUUID(),
  };
}

function withExtractionLog(inner: SpaceCoordStore): {
  store: SpaceCoordStore;
  statuses: string[];
} {
  const statuses: string[] = [];
  const store: SpaceCoordStore = {
    ...inner,
    async updateDocumentExtraction(documentId: string, update: DocumentExtractionUpdate) {
      statuses.push(update.status);
      return inner.updateDocumentExtraction(documentId, update);
    },
  };
  return { store, statuses };
}

let harness: PgliteHarness;
let baseStore: SpaceCoordStore;
let storage: DocumentStorage;

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  baseStore = createLiveStore(harness.db);
  resetMockDocumentStorage();
  const resolved = resolveDocumentStorage({});
  if (!resolved) throw new Error("mock storage must resolve in mock mode");
  storage = resolved;
});

afterEach(async () => {
  await harness.close();
});

async function createGoalWithDocument(
  store: SpaceCoordStore,
  title: string,
  filename: string,
  bytes: Uint8Array,
  options: { recordSha?: string; storedBytes?: Uint8Array } = {},
) {
  const goal = await store.createGoal(
    {
      title,
      objective: "Objective for ingestion integration test.",
      constraints: [],
      definition_of_done: [{ id: "criterion", title: "Criterion", mandatory: true }],
    },
    ctx(`goal-${crypto.randomUUID()}`),
  );
  const recordedSha = options.recordSha ?? sha256(bytes);
  const storageKey = buildDocumentStorageKey("mock_memory", {
    organizationId: TEST_ORG_ID,
    goalId: goal.data.id,
    sha256: recordedSha,
  });
  await storage.put(storageKey, options.storedBytes ?? bytes, "application/pdf");
  const document = await store.createDocument(
    goal.data.id,
    {
      original_filename: filename,
      content_type: "application/pdf",
      byte_size: (options.storedBytes ?? bytes).byteLength,
      storage_key: storageKey,
      content_sha256: recordedSha,
    },
    ctx(`doc-${crypto.randomUUID()}`),
  );
  return { goal, document };
}

describe("ingestDocument pipeline against the live store + PGlite", () => {
  it("extracts a fixture PDF to one-based document_pages rows and is idempotent per document", async () => {
    const bytes = fixtureBytes(SERVICE_TERMS_PATH);
    const { goal, document } = await createGoalWithDocument(
      baseStore,
      "Ingest happy path",
      "northstar-service-terms.pdf",
      bytes,
    );
    expect(document.data.extraction_status).toBe("pending");
    expect(document.data.page_count).toBe(0);

    const logged = withExtractionLog(baseStore);
    const first = await ingestDocument({ store: logged.store, storage }, document.data.id);
    console.info(
      `[ingest] northstar-service-terms.pdf -> status=${first.status} page_count=${first.status === "completed" ? first.page_count : 0} pages_written=${first.status === "completed" ? first.pages_written : 0} extraction_status=${first.document.extraction_status}`,
    );
    expect(first.status).toBe("completed");
    if (first.status !== "completed") return;
    expect(first.idempotent).toBe(false);
    expect(first.page_count).toBe(3);
    expect(first.pages_written).toBe(3);
    expect(first.extractor).toBe("unpdf");
    expect(first.document.extraction_status).toBe("completed");
    expect(first.document.extraction_error).toBeNull();
    expect(first.document.page_count).toBe(3);
    expect(logged.statuses).toEqual(["processing", "completed"]);

    const expected = await extractPdfPages(bytes);
    const pages = await baseStore.getDocumentPages(document.data.id);
    expect(pages.map((page) => page.page_number)).toEqual([1, 2, 3]);
    expect(pages.map((page) => page.extracted_text)).toEqual(
      expected.pages.map((page) => page.text),
    );
    expect(pages[1]?.extracted_text).toContain("seventy-two (72) hours");

    // Idempotent re-run: no new rows, no new status writes, no duplicate events.
    const second = await ingestDocument({ store: logged.store, storage }, document.data.id);
    expect(second.status).toBe("completed");
    if (second.status !== "completed") return;
    expect(second.idempotent).toBe(true);
    expect(second.pages_written).toBe(0);
    expect(second.page_count).toBe(3);
    expect(logged.statuses).toEqual(["processing", "completed"]);

    const pageCount = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from document_pages where document_id = $1",
      [document.data.id],
    );
    expect(pageCount.rows[0]?.count).toBe(3);
    const completedEvents = await harness.db.query<{ count: number }>(
      `select count(*)::int as count from domain_events
        where aggregate_id = $1 and event_type = 'document.extraction_completed'`,
      [document.data.id],
    );
    expect(completedEvents.rows[0]?.count).toBe(1);
    expect(goal.data.id).toBeTruthy();
  });

  it("fails with a planted hash mismatch: stored bytes differ from the recorded sha256", async () => {
    const goodBytes = fixtureBytes(SERVICE_TERMS_PATH);
    const corrupted = new Uint8Array(goodBytes);
    // Flip one byte inside the body while keeping the PDF header intact.
    const index = Math.floor(corrupted.length / 2);
    corrupted[index] = (corrupted[index] ?? 0) ^ 0xff;
    const { document } = await createGoalWithDocument(
      baseStore,
      "Ingest hash mismatch",
      "service-terms-planted-corruption.pdf",
      goodBytes,
      { recordSha: sha256(goodBytes), storedBytes: corrupted },
    );

    const outcome = await ingestDocument({ store: baseStore, storage }, document.data.id);
    console.info(
      `[ingest] planted-corruption(hash mismatch) -> status=${outcome.status} error=${outcome.status === "completed" ? "none" : outcome.error}`,
    );
    expect(outcome.status).toBe("failed");
    if (outcome.status === "completed") return;
    expect(outcome.idempotent).toBe(false);
    expect(outcome.error).toContain("content_sha256");
    expect(outcome.document.extraction_status).toBe("failed");
    expect(outcome.document.extraction_error).toContain("content_sha256");

    const pages = await baseStore.getDocumentPages(document.data.id);
    expect(pages).toEqual([]);
    const failedEvents = await harness.db.query<{ count: number }>(
      `select count(*)::int as count from domain_events
        where aggregate_id = $1 and event_type = 'document.extraction_failed'`,
      [document.data.id],
    );
    expect(failedEvents.rows[0]?.count).toBe(1);
  });

  it("fails clearly on a corrupt PDF whose sha256 matches: no empty page rows are written", async () => {
    const goodBytes = fixtureBytes(SERVICE_TERMS_PATH);
    const truncated = goodBytes.slice(0, 200);
    const { document } = await createGoalWithDocument(
      baseStore,
      "Ingest corrupt PDF",
      "truncated-service-terms.pdf",
      truncated,
    );

    const outcome = await ingestDocument({ store: baseStore, storage }, document.data.id);
    expect(outcome.status).toBe("failed");
    if (outcome.status === "completed") return;
    expect(outcome.error).toMatch(/could not be parsed/i);
    expect(outcome.document.extraction_status).toBe("failed");
    expect(outcome.document.extraction_error).toBeTruthy();

    const pageCount = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from document_pages where document_id = $1",
      [document.data.id],
    );
    expect(pageCount.rows[0]?.count).toBe(0);
  });
});
