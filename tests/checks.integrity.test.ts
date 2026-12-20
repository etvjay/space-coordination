/**
 * Evidence integrity and freshness — the checks that go beyond "the quote occurs on the page".
 *
 * Pinned here:
 *   - page text hash: verified when it matches the hash recorded at extraction; mismatch
 *     (PAGE_TEXT_MODIFIED) when stored text changed; not_recorded for legacy rows;
 *   - document bytes: verified / mismatch (DOCUMENT_BYTES_MODIFIED) / unavailable;
 *   - freshness: current within the threshold, stale beyond it, undated when no date recorded —
 *     never silently treated as current.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assessDocumentFreshness,
  checkDocumentBytesIntegrity,
  checkPageTextIntegrity,
  FRESHNESS_THRESHOLD_DAYS,
  sha256Hex,
} from "../lib/checks/integrity";

describe("page text integrity", () => {
  const text = "Vendor shall notify Customer within 72 hours of a confirmed Security Incident.";

  it("verifies when the stored text hashes to the value recorded at extraction", () => {
    const result = checkPageTextIntegrity({
      document_id: "doc-1",
      page_number: 3,
      text,
      recorded_sha256: sha256Hex(text),
    });
    expect(result.status).toBe("verified");
    expect(result.check.passed).toBe(true);
    expect(result.check.code).toBe("PAGE_TEXT_HASH_VERIFIED");
  });

  it("fails with PAGE_TEXT_MODIFIED when the stored text changed after extraction", () => {
    const result = checkPageTextIntegrity({
      document_id: "doc-1",
      page_number: 3,
      text: `${text} (edited)`,
      recorded_sha256: sha256Hex(text),
    });
    expect(result.status).toBe("mismatch");
    expect(result.check.passed).toBe(false);
    expect(result.check.code).toBe("PAGE_TEXT_MODIFIED");
    expect(result.computed_sha256).not.toBe(result.recorded_sha256);
  });

  it("reports not_recorded (neutral) for rows extracted before migration 004", () => {
    const result = checkPageTextIntegrity({
      document_id: "doc-1",
      page_number: 1,
      text,
      recorded_sha256: null,
    });
    expect(result.status).toBe("not_recorded");
    expect(result.check.passed).toBe(true);
    expect(result.check.code).toBe("PAGE_TEXT_HASH_NOT_RECORDED");
  });
});

describe("document bytes integrity", () => {
  const bytes = new TextEncoder().encode("%PDF-1.7 fictional bytes");
  const recorded = createHash("sha256").update(bytes).digest("hex");

  it("verifies when stored bytes hash to the upload sha256", () => {
    const result = checkDocumentBytesIntegrity({
      document_id: "doc-1",
      recorded_sha256: recorded,
      bytes,
    });
    expect(result.status).toBe("verified");
    expect(result.check.code).toBe("DOCUMENT_BYTES_VERIFIED");
  });

  it("fails with DOCUMENT_BYTES_MODIFIED when the stored file changed after upload", () => {
    const result = checkDocumentBytesIntegrity({
      document_id: "doc-1",
      recorded_sha256: recorded,
      bytes: new TextEncoder().encode("%PDF-1.7 different bytes"),
    });
    expect(result.status).toBe("mismatch");
    expect(result.check.passed).toBe(false);
    expect(result.check.code).toBe("DOCUMENT_BYTES_MODIFIED");
  });

  it("reports unavailable (neutral) when storage could not be read", () => {
    const result = checkDocumentBytesIntegrity({
      document_id: "doc-1",
      recorded_sha256: recorded,
      bytes: null,
    });
    expect(result.status).toBe("unavailable");
    expect(result.check.passed).toBe(true);
    expect(result.check.code).toBe("DOCUMENT_BYTES_UNAVAILABLE");
  });
});

describe("document freshness", () => {
  const at = "2026-12-20T12:00:00.000Z";

  it("reports current when the document is inside the threshold", () => {
    const result = assessDocumentFreshness({
      document_id: "doc-1",
      document_date: "2026-06-01",
      at,
    });
    expect(result.status).toBe("current");
    expect(result.age_days).toBe(202);
    expect(result.check.code).toBe("DOCUMENT_CURRENT");
  });

  it("reports stale when the document is older than the threshold", () => {
    const result = assessDocumentFreshness({
      document_id: "doc-1",
      document_date: "2024-01-01",
      at,
    });
    expect(result.status).toBe("stale");
    expect(result.age_days).toBeGreaterThan(FRESHNESS_THRESHOLD_DAYS);
    expect(result.check.code).toBe("DOCUMENT_STALE");
    expect(result.check.passed).toBe(true);
  });

  it("reports undated when no document_date was recorded", () => {
    const result = assessDocumentFreshness({
      document_id: "doc-1",
      document_date: null,
      at,
    });
    expect(result.status).toBe("undated");
    expect(result.age_days).toBeNull();
    expect(result.check.code).toBe("DOCUMENT_UNDATED");
  });
});
