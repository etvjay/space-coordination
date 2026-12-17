import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  extractDocumentHandler,
  getDocumentHandler,
  listDocumentsHandler,
  uploadDocumentHandler,
} from "../lib/api/document-handlers";
import { createGoalHandler, createSourceSpaceHandler } from "../lib/api/handlers";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { getStore } from "../lib/store";
import { resetMockStore } from "../lib/store/mock-store";
import type { DocumentRecord } from "../lib/store/types";
import {
  resetMockDocumentStorage,
  resolveDocumentStorage,
  type DocumentStorage,
} from "../lib/storage";
import { buildDocumentStorageKey } from "../lib/storage/keys";
import { MAX_DOCUMENT_BYTES } from "../lib/validation/documents";

const ROOT = process.cwd();
const SERVICE_TERMS_PATH = "demo-fixtures/pdf/northstar-service-terms.pdf";
const COMPANY_OVERVIEW_PATH = "demo-fixtures/pdf/northstar-company-overview.pdf";

function fixtureBytes(relativePath: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(ROOT, relativePath)));
}

const GOAL_BODY = {
  title: "Document upload goal",
  objective: "Evaluate vendor documents for the stated business use.",
  definition_of_done: [{ id: "criterion", title: "Criterion", mandatory: true }],
};

const SPACE_BODY = {
  name: "Due Diligence",
  purpose: "Extract vendor facts and source evidence.",
  responsibility_statement: "Identify supported, missing and conflicting evidence.",
};

let keyCounter = 0;
function nextKey(prefix = "doc-key"): string {
  keyCounter += 1;
  return `${prefix}-${keyCounter}-${crypto.randomUUID().slice(0, 8)}`;
}

function postJson(pathname: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": nextKey(), ...headers },
    body: JSON.stringify(body),
  });
}

function uploadRequest(options: {
  goalId: string;
  bytes: Uint8Array;
  filename?: string;
  type?: string;
  key?: string | null;
  sourceSpaceId?: string;
}): Request {
  const form = new FormData();
  const filename = options.filename ?? "northstar-service-terms.pdf";
  const type = options.type ?? "application/pdf";
  const arrayBuffer = options.bytes.buffer.slice(
    options.bytes.byteOffset,
    options.bytes.byteOffset + options.bytes.byteLength,
  ) as ArrayBuffer;
  form.set("file", new File([arrayBuffer], filename, { type }));
  if (options.sourceSpaceId) form.set("source_space_id", options.sourceSpaceId);
  const headers: Record<string, string> = {};
  if (options.key !== null) headers["idempotency-key"] = options.key ?? nextKey();
  return new Request(`http://localhost/api/v1/goals/${options.goalId}/documents`, {
    method: "POST",
    headers,
    body: form,
  });
}

function extractRequest(documentId: string, key: string | null = nextKey("extract-key")): Request {
  const headers: Record<string, string> = {};
  if (key !== null) headers["idempotency-key"] = key;
  return new Request(`http://localhost/api/v1/documents/${documentId}/extract`, {
    method: "POST",
    headers,
  });
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function createGoal(title = GOAL_BODY.title): Promise<{ id: string }> {
  const response = await createGoalHandler(
    postJson("/api/v1/goals", { ...GOAL_BODY, title }),
  );
  expect(response.status).toBe(201);
  const body = await readJson<{ data: { id: string } }>(response);
  return body.data;
}

async function createSpace(goalId: string, name = SPACE_BODY.name): Promise<{ id: string }> {
  const response = await createSourceSpaceHandler(
    postJson(`/api/v1/goals/${goalId}/source-spaces`, { ...SPACE_BODY, name }),
    goalId,
  );
  expect(response.status).toBe(201);
  const body = await readJson<{ data: { id: string } }>(response);
  return body.data;
}

const originalMode = process.env.SPACECOORD_MODE;

beforeEach(() => {
  process.env.SPACECOORD_MODE = "mock";
  resetMockStore();
  resetIdempotencyStore();
  resetMockDocumentStorage();
});

afterEach(() => {
  if (originalMode === undefined) delete process.env.SPACECOORD_MODE;
  else process.env.SPACECOORD_MODE = originalMode;
});

describe("POST /api/v1/goals/{goalId}/documents (multipart upload)", () => {
  it("uploads a fixture PDF, hashes it, stores bytes and extracts one-based pages inline", async () => {
    const goal = await createGoal();
    const space = await createSpace(goal.id);
    const bytes = fixtureBytes(SERVICE_TERMS_PATH);
    const sha = createHash("sha256").update(bytes).digest("hex");

    const response = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes, sourceSpaceId: space.id }),
      goal.id,
    );
    expect(response.status).toBe(201);
    const body = await readJson<{
      data: DocumentRecord;
      event: { event_id: string; event_seq: number };
      extraction: { mode: string; status: string; page_count: number; idempotent: boolean };
      request_id: string;
    }>(response);
    expect(body.data.simulated).toBe(true);
    expect(body.data.original_filename).toBe("northstar-service-terms.pdf");
    expect(body.data.content_type).toBe("application/pdf");
    expect(body.data.byte_size).toBe(bytes.byteLength);
    expect(body.data.content_sha256).toBe(sha);
    expect(body.data.storage_backend).toBe("mock_memory");
    expect(body.data.storage_key).toBe(
      buildDocumentStorageKey("mock_memory", {
        organizationId: body.data.organization_id,
        goalId: goal.id,
        sha256: sha,
      }),
    );
    expect(body.data.source_space_id).toBe(space.id);
    expect(body.data.extraction_status).toBe("completed");
    expect(body.data.page_count).toBe(3);
    expect(body.extraction).toMatchObject({
      mode: "inline",
      status: "completed",
      page_count: 3,
      idempotent: false,
    });
    expect(body.event.event_id).toBeTruthy();
    expect(body.request_id).toBe(response.headers.get("x-request-id"));

    const list = await listDocumentsHandler(
      new Request(`http://localhost/api/v1/goals/${goal.id}/documents`),
      goal.id,
    );
    expect(list.status).toBe(200);
    const listBody = await readJson<{ goal_id: string; documents: DocumentRecord[] }>(list);
    expect(listBody.goal_id).toBe(goal.id);
    expect(listBody.documents.map((doc) => doc.id)).toEqual([body.data.id]);

    const detail = await getDocumentHandler(
      new Request(`http://localhost/api/v1/documents/${body.data.id}`),
      body.data.id,
    );
    expect(detail.status).toBe(200);
    const detailBody = await readJson<{
      id: string;
      extraction_status: string;
      page_count: number;
      pages: Array<{ page_number: number; extracted_text: string }>;
    }>(detail);
    expect(detailBody.id).toBe(body.data.id);
    expect(detailBody.pages.map((page) => page.page_number)).toEqual([1, 2, 3]);
    expect(detailBody.pages[1]?.extracted_text).toContain("seventy-two (72) hours");

    // Same bytes uploaded again to the same goal resolve to the same document (sha256 dedupe).
    const duplicate = await uploadDocumentHandler(
      uploadRequest({
        goalId: goal.id,
        bytes,
        filename: "service-terms-copy.pdf",
        sourceSpaceId: space.id,
      }),
      goal.id,
    );
    expect(duplicate.status).toBe(201);
    const duplicateBody = await readJson<{ data: DocumentRecord; extraction: { idempotent: boolean } }>(
      duplicate,
    );
    expect(duplicateBody.data.id).toBe(body.data.id);
    expect(duplicateBody.extraction.idempotent).toBe(true);
    const listAgain = await listDocumentsHandler(
      new Request(`http://localhost/api/v1/goals/${goal.id}/documents`),
      goal.id,
    );
    const listAgainBody = await readJson<{ documents: DocumentRecord[] }>(listAgain);
    expect(listAgainBody.documents).toHaveLength(1);
  });

  it("replays the original response for the same Idempotency-Key and body, conflicts on a different body", async () => {
    const goal = await createGoal();
    const bytes = fixtureBytes(COMPANY_OVERVIEW_PATH);
    const key = nextKey("replay-upload");

    const first = await uploadDocumentHandler(uploadRequest({ goalId: goal.id, bytes, key }), goal.id);
    expect(first.status).toBe(201);
    const firstBody = await readJson<{ data: DocumentRecord }>(first);

    const replay = await uploadDocumentHandler(uploadRequest({ goalId: goal.id, bytes, key }), goal.id);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    const replayBody = await readJson<{ data: DocumentRecord }>(replay);
    expect(replayBody.data.id).toBe(firstBody.data.id);

    const otherBytes = fixtureBytes(SERVICE_TERMS_PATH);
    const conflict = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes: otherBytes, filename: "other.pdf", key }),
      goal.id,
    );
    expect(conflict.status).toBe(409);
    const conflictBody = await readJson<{ error: { code: string } }>(conflict);
    expect(conflictBody.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("validates the idempotency key, file type, size, PDF header, goal and source space", async () => {
    const goal = await createGoal();
    const otherGoal = await createGoal("Other goal");
    const otherSpace = await createSpace(otherGoal.id, "Other space");
    const bytes = fixtureBytes(SERVICE_TERMS_PATH);

    const missingKey = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes, key: null }),
      goal.id,
    );
    expect(missingKey.status).toBe(400);
    expect((await readJson<{ error: { code: string } }>(missingKey)).error.code).toBe(
      "IDEMPOTENCY_KEY_REQUIRED",
    );

    const wrongType = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes, filename: "notes.txt", type: "text/plain" }),
      goal.id,
    );
    expect(wrongType.status).toBe(422);
    expect((await readJson<{ error: { code: string } }>(wrongType)).error.code).toBe(
      "UNSUPPORTED_FILE_TYPE",
    );

    const fakePdf = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes: new TextEncoder().encode("not a pdf") }),
      goal.id,
    );
    expect(fakePdf.status).toBe(422);
    expect((await readJson<{ error: { code: string } }>(fakePdf)).error.code).toBe("INVALID_PDF");

    const empty = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes: new Uint8Array(0) }),
      goal.id,
    );
    expect(empty.status).toBe(422);
    expect((await readJson<{ error: { code: string } }>(empty)).error.code).toBe("EMPTY_FILE");

    const oversized = new Uint8Array(MAX_DOCUMENT_BYTES + 1);
    oversized.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const tooLarge = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes: oversized }),
      goal.id,
    );
    expect(tooLarge.status).toBe(413);
    expect((await readJson<{ error: { code: string } }>(tooLarge)).error.code).toBe(
      "FILE_TOO_LARGE",
    );

    const unknownGoal = await uploadDocumentHandler(
      uploadRequest({ goalId: "99999999-9999-4999-8999-999999999999", bytes }),
      "99999999-9999-4999-8999-999999999999",
    );
    expect(unknownGoal.status).toBe(404);
    expect((await readJson<{ error: { code: string } }>(unknownGoal)).error.code).toBe(
      "GOAL_NOT_FOUND",
    );

    const badGoalId = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes }),
      "not-a-uuid",
    );
    expect(badGoalId.status).toBe(400);

    const wrongSpace = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes, sourceSpaceId: otherSpace.id }),
      goal.id,
    );
    expect(wrongSpace.status).toBe(422);
    expect((await readJson<{ error: { code: string } }>(wrongSpace)).error.code).toBe(
      "SOURCE_SPACE_GOAL_MISMATCH",
    );

    const invalidSpaceField = await uploadDocumentHandler(
      uploadRequest({ goalId: goal.id, bytes, sourceSpaceId: "not-a-uuid" }),
      goal.id,
    );
    expect(invalidSpaceField.status).toBe(422);
    expect((await readJson<{ error: { code: string } }>(invalidSpaceField)).error.code).toBe(
      "VALIDATION_FAILED",
    );
  });
});

describe("GET document routes and POST /api/v1/documents/{documentId}/extract", () => {
  it("returns 404 for unknown documents and 400 for malformed ids", async () => {
    const missing = await getDocumentHandler(
      new Request("http://localhost/api/v1/documents/99999999-9999-4999-8999-999999999999"),
      "99999999-9999-4999-8999-999999999999",
    );
    expect(missing.status).toBe(404);
    expect((await readJson<{ error: { code: string } }>(missing)).error.code).toBe(
      "DOCUMENT_NOT_FOUND",
    );
    const bad = await listDocumentsHandler(
      new Request("http://localhost/api/v1/goals/nope/documents"),
      "nope",
    );
    expect(bad.status).toBe(400);
    const badDetail = await getDocumentHandler(
      new Request("http://localhost/api/v1/documents/nope"),
      "nope",
    );
    expect(badDetail.status).toBe(400);
  });

  it("extracts a pending document, replays the same key and reports planted corruption as failed", async () => {
    const goal = await createGoal();
    const store = getStore();
    const storage = resolveDocumentStorage({}) as DocumentStorage;
    const bytes = fixtureBytes(COMPANY_OVERVIEW_PATH);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const storageKey = buildDocumentStorageKey("mock_memory", {
      organizationId: "00000000-0000-4000-8000-000000000001",
      goalId: goal.id,
      sha256: sha,
    });
    await storage.put(storageKey, bytes, "application/pdf");
    const created = await store.createDocument(
      goal.id,
      {
        original_filename: "northstar-company-overview.pdf",
        content_type: "application/pdf",
        byte_size: bytes.byteLength,
        storage_key: storageKey,
        content_sha256: sha,
      },
      {
        principalId: "00000000-0000-4000-8000-000000000002",
        organizationId: "00000000-0000-4000-8000-000000000001",
        simulated: true,
        idempotencyKey: nextKey("seed-doc"),
        traceId: crypto.randomUUID(),
      },
    );
    expect(created.data.extraction_status).toBe("pending");

    const key = nextKey("extract-route");
    const first = await extractDocumentHandler(extractRequest(created.data.id, key), created.data.id);
    expect(first.status).toBe(200);
    const firstBody = await readJson<{
      data: DocumentRecord;
      extraction: { status: string; page_count: number; idempotent: boolean; mode: string };
    }>(first);
    expect(firstBody.extraction).toMatchObject({
      mode: "inline",
      status: "completed",
      page_count: 2,
      idempotent: false,
    });
    expect(firstBody.data.extraction_status).toBe("completed");
    expect(firstBody.data.page_count).toBe(2);

    const replay = await extractDocumentHandler(
      extractRequest(created.data.id, key),
      created.data.id,
    );
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");

    const second = await extractDocumentHandler(
      extractRequest(created.data.id, nextKey("extract-route")),
      created.data.id,
    );
    const secondBody = await readJson<{ extraction: { idempotent: boolean; page_count: number } }>(
      second,
    );
    expect(secondBody.extraction.idempotent).toBe(true);
    expect(secondBody.extraction.page_count).toBe(2);

    // Planted corruption: a pending document whose stored bytes no longer match its sha256.
    const goodBytes = fixtureBytes(SERVICE_TERMS_PATH);
    const goodSha = createHash("sha256").update(goodBytes).digest("hex");
    const corruptKey = buildDocumentStorageKey("mock_memory", {
      organizationId: "00000000-0000-4000-8000-000000000001",
      goalId: goal.id,
      sha256: goodSha,
    });
    await storage.put(corruptKey, goodBytes.slice(0, 200), "application/pdf");
    const corruptDoc = await store.createDocument(
      goal.id,
      {
        original_filename: "corrupted-service-terms.pdf",
        content_type: "application/pdf",
        byte_size: goodBytes.byteLength,
        storage_key: corruptKey,
        content_sha256: goodSha,
      },
      {
        principalId: "00000000-0000-4000-8000-000000000002",
        organizationId: "00000000-0000-4000-8000-000000000001",
        simulated: true,
        idempotencyKey: nextKey("seed-corrupt-doc"),
        traceId: crypto.randomUUID(),
      },
    );
    const corrupt = await extractDocumentHandler(
      extractRequest(corruptDoc.data.id),
      corruptDoc.data.id,
    );
    expect(corrupt.status).toBe(200);
    const corruptBody = await readJson<{
      data: DocumentRecord;
      extraction: { status: string; error: string };
    }>(corrupt);
    expect(corruptBody.extraction.status).toBe("failed");
    expect(corruptBody.extraction.error).toContain("content_sha256");
    expect(corruptBody.data.extraction_status).toBe("failed");
    expect(corruptBody.data.extraction_error).toContain("content_sha256");
    expect(corruptBody.data.page_count).toBe(0);

    const noKey = await extractDocumentHandler(extractRequest(created.data.id, null), created.data.id);
    expect(noKey.status).toBe(400);
    const unknown = await extractDocumentHandler(
      extractRequest("99999999-9999-4999-8999-999999999999"),
      "99999999-9999-4999-8999-999999999999",
    );
    expect(unknown.status).toBe(404);
  });
});
