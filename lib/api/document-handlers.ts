/**
 * Route handler implementations for document upload / read / extraction.
 *
 * Kept separate from lib/api/handlers.ts so document routes do not collide with the
 * execution/verification handlers owned by another seat. Semantics follow
 * docs/implementation/03 (inventory + standard envelopes) and 04 §5 (extraction boundary).
 */

import { createHash } from "node:crypto";
import { getSessionPrincipal, principalCoversScope, principalHasCapability } from "../auth";
import { getConfig } from "../config";
import { dispatchDocumentExtraction } from "../ingest/queue";
import { ingestDocument } from "../ingest/pipeline";
import { getStore } from "../store";
import type { CommandContext, DocumentRecord } from "../store/types";
import { StoreError } from "../store/types";
import {
  resolveDocumentStorage,
  storageNotConfiguredError,
  StorageError,
  type DocumentStorage,
} from "../storage";
import { buildDocumentStorageKey } from "../storage/keys";
import {
  DOCUMENT_CONTENT_TYPE,
  hasPdfMagic,
  isPdfContentType,
  isPdfFilename,
  MAX_DOCUMENT_BYTES,
  sanitizeOriginalFilename,
} from "../validation/documents";
import {
  ERROR_CODES,
  errorResponse,
  getRequestId,
  hashRequest,
  isUuid,
  jsonResponse,
  readIdempotencyKey,
} from "./http";
import type { CommandHttpResult } from "./idempotency";
import { runIdempotent } from "./idempotency";

function mapError(error: unknown, requestId: string): CommandHttpResult {
  if (error instanceof StoreError) {
    return {
      status: error.httpStatus,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        request_id: requestId,
      },
    };
  }
  if (error instanceof StorageError) {
    return {
      status: error.httpStatus,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        request_id: requestId,
      },
    };
  }
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[api] unexpected error request_id=${requestId}: ${message}`);
  return {
    status: 500,
    body: {
      error: { code: ERROR_CODES.INTERNAL_ERROR, message: "Unexpected server error." },
      request_id: requestId,
    },
  };
}

function errorFromStorage(error: StorageError, requestId: string): Response {
  return errorResponse(error.httpStatus, error.code, error.message, requestId, error.details);
}

function isFileLike(value: unknown): value is { name: string; type: string; size: number; arrayBuffer(): Promise<ArrayBuffer> } {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (value as { name?: unknown }).name === "string"
  );
}

function storageForRequest(requestId: string): DocumentStorage | Response {
  const storage = resolveDocumentStorage();
  if (!storage) return errorFromStorage(storageNotConfiguredError(), requestId);
  return storage;
}

// ---------------------------------------------------------------------------
// POST /api/v1/goals/{goalId}/documents — multipart PDF upload
// ---------------------------------------------------------------------------

export async function uploadDocumentHandler(
  request: Request,
  goalId: string,
): Promise<Response> {
  const requestId = getRequestId(request);

  if (!isUuid(goalId)) {
    return errorResponse(400, ERROR_CODES.INVALID_PATH_PARAM, "goalId must be a UUID.", requestId);
  }
  const keyResult = readIdempotencyKey(request);
  if (!keyResult.ok) {
    return errorResponse(400, keyResult.code, keyResult.message, requestId);
  }
  const principal = await getSessionPrincipal(request);
  if (!principal) {
    return errorResponse(
      401,
      ERROR_CODES.UNAUTHENTICATED,
      "A valid session is required.",
      requestId,
    );
  }
  if (!principalHasCapability(principal, "document.upload")) {
    return errorResponse(
      403,
      ERROR_CODES.FORBIDDEN,
      "The caller is not authorized to perform this operation.",
      requestId,
      { operation: "document.upload" },
    );
  }

  const contentTypeHeader = (request.headers.get("content-type") ?? "").toLowerCase();
  if (!contentTypeHeader.includes("multipart/form-data")) {
    return errorResponse(
      400,
      "INVALID_CONTENT_TYPE",
      "Request body must be multipart/form-data with a `file` field.",
      requestId,
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return errorResponse(
      400,
      "INVALID_MULTIPART",
      "Request body could not be parsed as multipart/form-data.",
      requestId,
    );
  }

  const fileEntry = form.get("file");
  if (!isFileLike(fileEntry)) {
    return errorResponse(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      "A PDF file is required in the `file` field.",
      requestId,
      { field: "file" },
    );
  }

  const originalFilename = sanitizeOriginalFilename(fileEntry.name);
  if (!originalFilename) {
    return errorResponse(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      "The uploaded file must have a non-empty filename.",
      requestId,
      { field: "file" },
    );
  }
  if (!isPdfFilename(originalFilename) || !isPdfContentType(fileEntry.type)) {
    return errorResponse(
      422,
      "UNSUPPORTED_FILE_TYPE",
      "Only PDF files with content type application/pdf and a .pdf extension are accepted.",
      requestId,
      {
        original_filename: originalFilename,
        content_type: fileEntry.type || null,
      },
    );
  }
  if (fileEntry.size <= 0) {
    return errorResponse(422, "EMPTY_FILE", "The uploaded file is empty.", requestId);
  }
  if (fileEntry.size > MAX_DOCUMENT_BYTES) {
    return errorResponse(
      413,
      "FILE_TOO_LARGE",
      `The uploaded file exceeds the ${MAX_DOCUMENT_BYTES} byte limit.`,
      requestId,
      { max_bytes: MAX_DOCUMENT_BYTES, byte_size: fileEntry.size },
    );
  }

  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  if (!hasPdfMagic(bytes)) {
    return errorResponse(
      422,
      "INVALID_PDF",
      "The uploaded file does not contain a PDF header (%PDF-).",
      requestId,
    );
  }

  const rawSourceSpaceId = form.get("source_space_id");
  let sourceSpaceId: string | null = null;
  if (rawSourceSpaceId !== null) {
    if (typeof rawSourceSpaceId !== "string") {
      return errorResponse(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "source_space_id must be a UUID string when provided.",
        requestId,
        { field: "source_space_id" },
      );
    }
    const trimmed = rawSourceSpaceId.trim();
    if (trimmed !== "") {
      if (!isUuid(trimmed)) {
        return errorResponse(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          "source_space_id must be a UUID.",
          requestId,
          { field: "source_space_id" },
        );
      }
      sourceSpaceId = trimmed;
    }
  }

  // Optional document date (YYYY-MM-DD) printed on the document. Recorded so verification can
  // report freshness (age at verification time) instead of assuming the document is current.
  const rawDocumentDate = form.get("document_date");
  let documentDate: string | null = null;
  if (rawDocumentDate !== null && rawDocumentDate !== "") {
    if (typeof rawDocumentDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawDocumentDate.trim())) {
      return errorResponse(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "document_date must be a YYYY-MM-DD date string when provided.",
        requestId,
        { field: "document_date" },
      );
    }
    const trimmedDate = rawDocumentDate.trim();
    const parsedDate = new Date(`${trimmedDate}T00:00:00Z`);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== trimmedDate) {
      return errorResponse(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        "document_date is not a real calendar date.",
        requestId,
        { field: "document_date", document_date: trimmedDate },
      );
    }
    documentDate = trimmedDate;
  }

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storage = storageForRequest(requestId);
  if (storage instanceof Response) return storage;

  const config = getConfig();
  const storageKey = buildDocumentStorageKey(storage.backend, {
    organizationId: principal.organizationId,
    goalId,
    sha256,
    bucket: config.supabaseStorageBucket,
  });

  const store = getStore();
  const requestHash = hashRequest("document.create", {
    goal_id: goalId,
    source_space_id: sourceSpaceId,
    original_filename: originalFilename,
    content_type: DOCUMENT_CONTENT_TYPE,
    byte_size: bytes.byteLength,
    content_sha256: sha256,
    document_date: documentDate,
  });
  const ctx: CommandContext = {
    principalId: principal.principalId,
    organizationId: principal.organizationId,
    simulated: principal.simulated,
    idempotencyKey: keyResult.key,
    traceId: crypto.randomUUID(),
  };

  const outcome = await runIdempotent(
    {
      principalId: principal.principalId,
      operation: "document.create",
      key: keyResult.key,
      requestHash,
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const goal = await store.getGoal(goalId, principal.organizationId);
        if (!goal) {
          throw new StoreError("GOAL_NOT_FOUND", "Goal Space not found or not visible.", 404, {
            goal_id: goalId,
          });
        }
        // Per-Space authorization BEFORE the blob is written: a space-scoped member cannot
        // upload into another Source Space, and no orphan object is stored on the way to 403.
        if (!principalCoversScope(principal, "document.create", goalId, sourceSpaceId)) {
          throw new StoreError(
            "FORBIDDEN",
            "Your role does not cover this operation in the target Source Space.",
            403,
            { capability: "document.create", goal_id: goalId, source_space_id: sourceSpaceId },
          );
        }
        await storage.put(storageKey, bytes, DOCUMENT_CONTENT_TYPE);
        const result = await store.createDocument(
          goalId,
          {
            source_space_id: sourceSpaceId,
            original_filename: originalFilename,
            content_type: DOCUMENT_CONTENT_TYPE,
            byte_size: bytes.byteLength,
            storage_key: storageKey,
            content_sha256: sha256,
            document_date: documentDate,
          },
          ctx,
        );
        const dispatched = await dispatchDocumentExtraction({
          store,
          storage,
          documentId: result.data.id,
          bytes,
        });
        let finalDocument: DocumentRecord = result.data;
        let extractionStatus = result.data.extraction_status;
        let pageCount = result.data.page_count;
        let idempotent = false;
        if (dispatched.outcome) {
          finalDocument = dispatched.outcome.document;
          extractionStatus = dispatched.outcome.status;
          pageCount =
            dispatched.outcome.status === "completed"
              ? dispatched.outcome.page_count
              : finalDocument.page_count;
          idempotent = dispatched.outcome.idempotent;
        }
        return {
          status: 201,
          body: {
            data: finalDocument,
            event: { event_id: result.event.event_id, event_seq: result.event.event_seq },
            extraction: {
              mode: dispatched.mode,
              status: extractionStatus,
              page_count: pageCount,
              idempotent,
              ...(dispatched.fallback_from_qstash ? { fallback_from_qstash: true } : {}),
            },
            request_id: requestId,
          },
        };
      } catch (error) {
        return mapError(error, requestId);
      }
    },
  );

  if (outcome.kind === "conflict") {
    return errorResponse(
      409,
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      outcome.message,
      requestId,
    );
  }
  return jsonResponse(
    outcome.body,
    outcome.status,
    requestId,
    outcome.kind === "replay" ? { "idempotent-replayed": "true" } : undefined,
  );
}

// ---------------------------------------------------------------------------
// GET /api/v1/goals/{goalId}/documents — list documents in a Goal Space
// ---------------------------------------------------------------------------

export async function listDocumentsHandler(
  request: Request,
  goalId: string,
): Promise<Response> {
  const requestId = getRequestId(request);
  if (!isUuid(goalId)) {
    return errorResponse(400, ERROR_CODES.INVALID_PATH_PARAM, "goalId must be a UUID.", requestId);
  }
  const principal = await getSessionPrincipal(request);
  if (!principal) {
    return errorResponse(401, ERROR_CODES.UNAUTHENTICATED, "A valid session is required.", requestId);
  }
  if (!principalHasCapability(principal, "document.read")) {
    return errorResponse(
      403,
      ERROR_CODES.FORBIDDEN,
      "The caller is not authorized to perform this operation.",
      requestId,
      { operation: "document.read" },
    );
  }
  try {
    const documents = await getStore().listDocuments(goalId, principal.organizationId);
    return jsonResponse({ goal_id: goalId, documents }, 200, requestId);
  } catch (error) {
    const mapped = mapError(error, requestId);
    return jsonResponse(mapped.body, mapped.status, requestId);
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/documents/{documentId} — read a document with its extracted pages
// ---------------------------------------------------------------------------

export async function getDocumentHandler(
  request: Request,
  documentId: string,
): Promise<Response> {
  const requestId = getRequestId(request);
  if (!isUuid(documentId)) {
    return errorResponse(
      400,
      ERROR_CODES.INVALID_PATH_PARAM,
      "documentId must be a UUID.",
      requestId,
    );
  }
  const principal = await getSessionPrincipal(request);
  if (!principal) {
    return errorResponse(401, ERROR_CODES.UNAUTHENTICATED, "A valid session is required.", requestId);
  }
  if (!principalHasCapability(principal, "document.read")) {
    return errorResponse(
      403,
      ERROR_CODES.FORBIDDEN,
      "The caller is not authorized to perform this operation.",
      requestId,
      { operation: "document.read" },
    );
  }
  try {
    const store = getStore();
    const document = await store.getDocument(documentId, principal.organizationId);
    if (!document) {
      return errorResponse(
        404,
        "DOCUMENT_NOT_FOUND",
        "Resource not found or not visible.",
        requestId,
      );
    }
    const pages = await store.getDocumentPages(documentId);
    return jsonResponse({ ...document, pages }, 200, requestId);
  } catch (error) {
    const mapped = mapError(error, requestId);
    return jsonResponse(mapped.body, mapped.status, requestId);
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/documents/{documentId}/extract — idempotent extraction command
// ---------------------------------------------------------------------------

export async function extractDocumentHandler(
  request: Request,
  documentId: string,
): Promise<Response> {
  const requestId = getRequestId(request);
  if (!isUuid(documentId)) {
    return errorResponse(
      400,
      ERROR_CODES.INVALID_PATH_PARAM,
      "documentId must be a UUID.",
      requestId,
    );
  }
  const keyResult = readIdempotencyKey(request);
  if (!keyResult.ok) {
    return errorResponse(400, keyResult.code, keyResult.message, requestId);
  }
  const principal = await getSessionPrincipal(request);
  if (!principal) {
    return errorResponse(401, ERROR_CODES.UNAUTHENTICATED, "A valid session is required.", requestId);
  }
  if (!principalHasCapability(principal, "document.extract")) {
    return errorResponse(
      403,
      ERROR_CODES.FORBIDDEN,
      "The caller is not authorized to perform this operation.",
      requestId,
      { operation: "document.extract" },
    );
  }
  const storage = storageForRequest(requestId);
  if (storage instanceof Response) return storage;

  const store = getStore();
  const requestHash = hashRequest("document.extract", { document_id: documentId });

  const outcome = await runIdempotent(
    {
      principalId: principal.principalId,
      operation: "document.extract",
      key: keyResult.key,
      requestHash,
    },
    async (): Promise<CommandHttpResult> => {
      try {
        const document = await store.getDocument(documentId, principal.organizationId);
        if (!document) {
          throw new StoreError("DOCUMENT_NOT_FOUND", "Document not found or not visible.", 404, {
            document_id: documentId,
          });
        }
        // Re-extraction rewrites the document's pages, so it is a write for scope purposes.
        if (
          !principalCoversScope(
            principal,
            "document.extract",
            document.goal_id,
            document.source_space_id,
          )
        ) {
          throw new StoreError(
            "FORBIDDEN",
            "Your role does not cover this operation in the target Source Space.",
            403,
            {
              capability: "document.extract",
              goal_id: document.goal_id,
              source_space_id: document.source_space_id,
            },
          );
        }
        const result = await ingestDocument({ store, storage }, documentId);
        return {
          status: 200,
          body: {
            data: result.document,
            extraction: {
              mode: "inline",
              status: result.status,
              page_count:
                result.status === "completed" ? result.page_count : result.document.page_count,
              idempotent: result.idempotent,
              ...(result.status === "completed" ? {} : { error: result.error }),
            },
            request_id: requestId,
          },
        };
      } catch (error) {
        return mapError(error, requestId);
      }
    },
  );

  if (outcome.kind === "conflict") {
    return errorResponse(
      409,
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      outcome.message,
      requestId,
    );
  }
  return jsonResponse(
    outcome.body,
    outcome.status,
    requestId,
    outcome.kind === "replay" ? { "idempotent-replayed": "true" } : undefined,
  );
}
