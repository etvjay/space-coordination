/**
 * Evidence integrity and freshness — the two things the structural quote check cannot tell you.
 *
 * A structural check proves "this quote occurs on the cited page of the stored extraction".
 * It does NOT prove the page text is still what was extracted, that the stored file is still
 * the bytes that were uploaded, or that the document is current. These helpers check what is
 * checkable without a model:
 *
 *   - page text integrity: sha256(extracted_text) equals the hash recorded at extraction
 *     (document_pages.text_sha256, migration 004). A mismatch means the stored page text changed
 *     after extraction, so a quote that "occurs on the page" is no longer evidence of anything
 *     that was in the uploaded document.
 *   - document bytes integrity (live mode, needs storage): sha256(bytes in storage) equals
 *     documents.content_sha256 recorded at upload.
 *   - freshness: the document's recorded document_date compared with the verification time.
 *     Older than FRESHNESS_THRESHOLD_DAYS is reported as stale; a document with no recorded
 *     date is reported as undated. Neither is silently treated as current.
 *
 * What still is NOT proven: that the quote supports the criterion (assessed separately as an
 * advisory model-assisted support assessment), or that the document is authentic beyond the
 * hashes recorded at upload/extraction, or that it is legally sufficient.
 */

import { createHash } from "node:crypto";
import type { CheckResult } from "./types.ts";

export const FRESHNESS_THRESHOLD_DAYS = 365;

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export type PageTextIntegrityStatus = "verified" | "mismatch" | "not_recorded";

export interface PageTextIntegrity {
  document_id: string;
  page_number: number;
  status: PageTextIntegrityStatus;
  recorded_sha256: string | null;
  computed_sha256: string;
  check: CheckResult;
}

export function checkPageTextIntegrity(input: {
  document_id: string;
  page_number: number;
  text: string;
  recorded_sha256: string | null;
}): PageTextIntegrity {
  const computed = sha256Hex(input.text);
  const recorded = input.recorded_sha256;
  if (recorded === null || recorded === "") {
    return {
      document_id: input.document_id,
      page_number: input.page_number,
      status: "not_recorded",
      recorded_sha256: null,
      computed_sha256: computed,
      check: {
        check: "page_text_integrity",
        passed: true,
        code: "PAGE_TEXT_HASH_NOT_RECORDED",
        message:
          "No extraction-time hash is recorded for this page (extracted before migration 004); integrity of the stored text cannot be compared.",
        details: {
          document_id: input.document_id,
          page_number: input.page_number,
          computed_sha256: computed,
        },
      },
    };
  }
  const matches = recorded === computed;
  return {
    document_id: input.document_id,
    page_number: input.page_number,
    status: matches ? "verified" : "mismatch",
    recorded_sha256: recorded,
    computed_sha256: computed,
    check: {
      check: "page_text_integrity",
      passed: matches,
      code: matches ? "PAGE_TEXT_HASH_VERIFIED" : "PAGE_TEXT_MODIFIED",
      message: matches
        ? "Stored page text hashes to the value recorded at extraction."
        : "Stored page text no longer hashes to the value recorded at extraction: the page text changed after extraction.",
      details: {
        document_id: input.document_id,
        page_number: input.page_number,
        recorded_sha256: recorded,
        computed_sha256: computed,
      },
    },
  };
}

export type DocumentBytesIntegrityStatus = "verified" | "mismatch" | "unavailable";

export interface DocumentBytesIntegrity {
  document_id: string;
  status: DocumentBytesIntegrityStatus;
  recorded_sha256: string;
  computed_sha256: string | null;
  check: CheckResult;
}

export function checkDocumentBytesIntegrity(input: {
  document_id: string;
  recorded_sha256: string;
  bytes: Uint8Array | null;
}): DocumentBytesIntegrity {
  if (input.bytes === null) {
    return {
      document_id: input.document_id,
      status: "unavailable",
      recorded_sha256: input.recorded_sha256,
      computed_sha256: null,
      check: {
        check: "document_bytes_integrity",
        passed: true,
        code: "DOCUMENT_BYTES_UNAVAILABLE",
        message:
          "Stored bytes could not be read (storage not available in this mode), so the upload hash was not re-checked.",
        details: { document_id: input.document_id, recorded_sha256: input.recorded_sha256 },
      },
    };
  }
  const computed = createHash("sha256").update(input.bytes).digest("hex");
  const matches = computed === input.recorded_sha256;
  return {
    document_id: input.document_id,
    status: matches ? "verified" : "mismatch",
    recorded_sha256: input.recorded_sha256,
    computed_sha256: computed,
    check: {
      check: "document_bytes_integrity",
      passed: matches,
      code: matches ? "DOCUMENT_BYTES_VERIFIED" : "DOCUMENT_BYTES_MODIFIED",
      message: matches
        ? "Stored document bytes hash to the sha256 recorded at upload."
        : "Stored document bytes no longer hash to the sha256 recorded at upload: the file changed after upload.",
      details: {
        document_id: input.document_id,
        recorded_sha256: input.recorded_sha256,
        computed_sha256: computed,
      },
    },
  };
}

export type FreshnessStatus = "current" | "stale" | "undated";

export interface FreshnessAssessment {
  document_id: string;
  document_date: string | null;
  age_days: number | null;
  threshold_days: number;
  status: FreshnessStatus;
  check: CheckResult;
}

export function assessDocumentFreshness(input: {
  document_id: string;
  document_date: string | null;
  at: string;
  threshold_days?: number;
}): FreshnessAssessment {
  const threshold = input.threshold_days ?? FRESHNESS_THRESHOLD_DAYS;
  if (input.document_date === null || input.document_date === "") {
    return {
      document_id: input.document_id,
      document_date: null,
      age_days: null,
      threshold_days: threshold,
      status: "undated",
      check: {
        check: "document_freshness",
        passed: true,
        code: "DOCUMENT_UNDATED",
        message:
          "The document has no recorded document_date; its age at verification time is unknown and freshness is not asserted.",
        details: { document_id: input.document_id, threshold_days: threshold },
      },
    };
  }
  const dateMs = Date.parse(`${input.document_date}T00:00:00Z`);
  const atMs = Date.parse(input.at);
  const ageDays = Math.max(0, Math.floor((atMs - dateMs) / 86_400_000));
  const stale = ageDays > threshold;
  return {
    document_id: input.document_id,
    document_date: input.document_date,
    age_days: ageDays,
    threshold_days: threshold,
    status: stale ? "stale" : "current",
    check: {
      check: "document_freshness",
      passed: true,
      code: stale ? "DOCUMENT_STALE" : "DOCUMENT_CURRENT",
      message: stale
        ? `Document is ${ageDays} days old at verification time (threshold ${threshold} days): treat its statements as possibly superseded.`
        : `Document is ${ageDays} days old at verification time (threshold ${threshold} days).`,
      details: {
        document_id: input.document_id,
        document_date: input.document_date,
        age_days: ageDays,
        threshold_days: threshold,
        status: stale ? "stale" : "current",
      },
    },
  };
}
