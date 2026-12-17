/**
 * Document ingestion pipeline: pending -> processing -> completed | failed | unsupported.
 *
 * All reads/writes go through the SpaceCoordStore interface so the same pipeline works for
 * both the mock store and the Postgres-backed live store. Extraction is deterministic and
 * idempotent per document: if a document is already `completed` with pages, re-running
 * returns the existing state without duplicating rows or events. Before parsing, the stored
 * bytes are verified against the document's recorded SHA-256 (planted-corruption detection).
 */

import { createHash } from "node:crypto";
import type { DocumentRecord, SpaceCoordStore } from "../store/types";
import { StoreError } from "../store/types";
import type { DocumentStorage } from "../storage";
import { extractPdfPages, PdfExtractionError } from "./pdf";

export interface IngestDocumentDeps {
  store: SpaceCoordStore;
  storage: Pick<DocumentStorage, "get">;
}

export interface IngestDocumentOptions {
  /** Bytes already in memory (upload path); otherwise read via storage.get(storage_key). */
  bytes?: Uint8Array;
}

export type IngestDocumentOutcome =
  | {
      status: "completed";
      document: DocumentRecord;
      page_count: number;
      pages_written: number;
      idempotent: boolean;
      extractor: "unpdf";
    }
  | {
      status: "failed" | "unsupported";
      document: DocumentRecord;
      error: string;
      idempotent: false;
    };

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof PdfExtractionError) return error.message.slice(0, 500);
  if (error instanceof StoreError) return error.message.slice(0, 500);
  if (error instanceof Error && error.message.trim() !== "") {
    return `${fallback} ${error.message.trim().slice(0, 300)}`.slice(0, 500);
  }
  return fallback;
}

export async function ingestDocument(
  deps: IngestDocumentDeps,
  documentId: string,
  options: IngestDocumentOptions = {},
): Promise<IngestDocumentOutcome> {
  const { store } = deps;
  const document = await store.getDocument(documentId);
  if (!document) {
    throw new StoreError("DOCUMENT_NOT_FOUND", "Document not found or not visible.", 404, {
      document_id: documentId,
    });
  }

  // Idempotent fast path: completed extraction with pages already stored.
  if (document.extraction_status === "completed") {
    const pages = await store.getDocumentPages(documentId);
    if (pages.length > 0) {
      return {
        status: "completed",
        document,
        page_count: pages.length,
        pages_written: 0,
        idempotent: true,
        extractor: "unpdf",
      };
    }
  }

  await store.updateDocumentExtraction(documentId, { status: "processing" });

  let bytes: Uint8Array;
  try {
    if (options.bytes) {
      bytes = options.bytes;
    } else {
      const stored = await deps.storage.get(document.storage_key);
      if (!stored) {
        throw new Error("Stored document bytes were not found in the configured storage backend.");
      }
      bytes = stored;
    }
  } catch (error) {
    const message = safeErrorMessage(error, "Document bytes could not be read from storage.");
    const updated = await store.updateDocumentExtraction(documentId, {
      status: "failed",
      error: message,
    });
    return {
      status: "failed",
      document: updated ?? document,
      error: message,
      idempotent: false,
    };
  }

  const actualSha = createHash("sha256").update(bytes).digest("hex");
  if (actualSha !== document.content_sha256) {
    const message = `Stored bytes do not match the recorded content_sha256 (expected ${document.content_sha256.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…).`;
    const updated = await store.updateDocumentExtraction(documentId, {
      status: "failed",
      error: message,
    });
    return {
      status: "failed",
      document: updated ?? document,
      error: message,
      idempotent: false,
    };
  }

  try {
    const extracted = await extractPdfPages(bytes);
    const updated = await store.updateDocumentExtraction(documentId, {
      status: "completed",
      pages: extracted.pages.map((page) => ({
        page_number: page.page_number,
        extracted_text: page.text,
      })),
    });
    if (!updated) {
      throw new StoreError("DOCUMENT_NOT_FOUND", "Document not found or not visible.", 404, {
        document_id: documentId,
      });
    }
    return {
      status: "completed",
      document: updated,
      page_count: extracted.page_count,
      pages_written: extracted.pages.length,
      idempotent: false,
      extractor: extracted.extractor,
    };
  } catch (error) {
    const unsupported = error instanceof PdfExtractionError && error.code === "UNSUPPORTED_PDF";
    const status = unsupported ? "unsupported" : "failed";
    const message = safeErrorMessage(error, "PDF text extraction failed.");
    const updated = await store.updateDocumentExtraction(documentId, {
      status,
      error: message,
    });
    return {
      status,
      document: updated ?? document,
      error: message,
      idempotent: false,
    };
  }
}
