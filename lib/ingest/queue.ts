/**
 * Extraction dispatch.
 *
 * When QSTASH_TOKEN + NEXT_PUBLIC_APP_URL are configured in live mode, the upload route
 * publishes a signed job to POST /api/v1/documents/{id}/extract and returns while extraction
 * is still pending. Otherwise (mock mode, no QStash, or a QStash publish failure) extraction
 * runs inline and the caller awaits the outcome. A QStash failure falls back to inline and is
 * labelled `fallback_from_qstash: true` — never reported as queued.
 */

import { getConfig } from "../config";
import type { SpaceCoordStore } from "../store/types";
import type { DocumentStorage } from "../storage";
import { ingestDocument, type IngestDocumentOutcome } from "./pipeline";

export interface DispatchDocumentExtractionOptions {
  store: SpaceCoordStore;
  storage: DocumentStorage;
  documentId: string;
  bytes?: Uint8Array;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface DispatchDocumentExtractionResult {
  mode: "inline" | "qstash";
  outcome: IngestDocumentOutcome | null;
  fallback_from_qstash?: boolean;
}

function readTrim(
  env: Record<string, string | undefined>,
  name: string,
): string | null {
  const raw = env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

export async function dispatchDocumentExtraction(
  options: DispatchDocumentExtractionOptions,
): Promise<DispatchDocumentExtractionResult> {
  const env = options.env ?? process.env;
  const config = getConfig(env);
  const token = readTrim(env, "QSTASH_TOKEN");
  const appUrl = config.appUrl;

  if (!config.isMock && token && appUrl) {
    const qstashBase = (readTrim(env, "QSTASH_URL") ?? "https://qstash.upstash.io").replace(
      /\/+$/,
      "",
    );
    const destination = `${appUrl}/api/v1/documents/${options.documentId}/extract`;
    const fetchImpl = options.fetchImpl ?? fetch;
    try {
      const response = await fetchImpl(`${qstashBase}/v2/publish/${destination}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "upstash-forward-idempotency-key": `extract-${options.documentId}`,
          "upstash-forward-content-type": "application/json",
        },
        body: JSON.stringify({ document_id: options.documentId }),
      });
      if (response.ok) {
        return { mode: "qstash", outcome: null };
      }
      console.warn(`[ingest] QStash publish rejected status=${response.status}; running inline`);
    } catch {
      console.warn("[ingest] QStash publish failed; running inline");
    }
    const outcome = await ingestDocument(
      { store: options.store, storage: options.storage },
      options.documentId,
      { bytes: options.bytes },
    );
    return { mode: "inline", outcome, fallback_from_qstash: true };
  }

  const outcome = await ingestDocument(
    { store: options.store, storage: options.storage },
    options.documentId,
    { bytes: options.bytes },
  );
  return { mode: "inline", outcome };
}
