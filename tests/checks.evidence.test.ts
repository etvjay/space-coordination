import { describe, expect, it } from "vitest";
import {
  evaluateEvidenceSet,
  type EvidenceCandidate,
} from "../lib/checks/evidence.ts";
import {
  DEMO_RUBRIC,
  FIXTURE_DOCUMENT_IDS,
  INITIAL_PACKET_KEYS,
  loadFixturePack,
} from "./helpers/fixtures.ts";

const ARTIFACT_VERSION_ID = "33333333-3333-4333-8333-333333333301";
const COMPUTED_AT = "2026-12-17T12:30:00.000Z";

function initialContext() {
  const pages = loadFixturePack(INITIAL_PACKET_KEYS);
  return {
    pages,
    authorized_document_ids: INITIAL_PACKET_KEYS.map(
      (key) => FIXTURE_DOCUMENT_IDS[key],
    ),
  };
}

function validCandidates(): EvidenceCandidate[] {
  return [
    {
      criterion_id: "subprocessors",
      document_id: FIXTURE_DOCUMENT_IDS.subprocessorRegister,
      page_number: 1,
      quote_text:
        "This fictional register lists subprocessors used by Northstar Records Cloud in the demonstration scenario.",
      locator: "page 1",
    },
    {
      criterion_id: "data_residency",
      document_id: FIXTURE_DOCUMENT_IDS.serviceTerms,
      page_number: 1,
      quote_text:
        "For the fictional Northstar Records Cloud service, the customer-selected primary processing region is US-East.",
      locator: "Service region",
    },
    {
      criterion_id: "incident_notice",
      document_id: FIXTURE_DOCUMENT_IDS.serviceTerms,
      page_number: 2,
      quote_text:
        "Northstar will notify the customer without undue delay and no later than seventy-two (72) hours after confirming a security incident affecting the customer's content.",
      locator: "Security incident notice",
    },
  ];
}

describe("evidence set evaluation", () => {
  it("validates real fixture quotes and computes 3/5 completeness for the initial packet", () => {
    const context = initialContext();
    const evaluation = evaluateEvidenceSet({
      artifact_version_id: ARTIFACT_VERSION_ID,
      existing_artifact_version_ids: [ARTIFACT_VERSION_ID],
      rubric: [...DEMO_RUBRIC],
      pages: context.pages,
      authorized_document_ids: context.authorized_document_ids,
      candidates: validCandidates(),
      computed_at: COMPUTED_AT,
    });
    expect(evaluation.version_check.passed).toBe(true);
    expect(evaluation.results.every((r) => r.valid)).toBe(true);
    expect(evaluation.completeness.numerator).toBe(3);
    expect(evaluation.completeness.denominator).toBe(5);
    expect(evaluation.completeness.value).toBeCloseTo(0.6, 10);
    expect(evaluation.completeness.computed_at).toBe(COMPUTED_AT);
  });

  it("fails a planted quote with QUOTE_NOT_FOUND and excludes it from completeness", () => {
    const context = initialContext();
    const candidates = validCandidates();
    candidates[1] = {
      ...candidates[1]!,
      quote_text:
        "The customer-selected primary processing region is guaranteed to remain US-East for all support and backups.",
    };
    const evaluation = evaluateEvidenceSet({
      artifact_version_id: ARTIFACT_VERSION_ID,
      existing_artifact_version_ids: [ARTIFACT_VERSION_ID],
      rubric: [...DEMO_RUBRIC],
      pages: context.pages,
      authorized_document_ids: context.authorized_document_ids,
      candidates,
      computed_at: COMPUTED_AT,
    });
    const failed = evaluation.results[1]!;
    expect(failed.valid).toBe(false);
    expect(failed.failed_checks).toContain("QUOTE_NOT_FOUND");
    expect(evaluation.completeness.numerator).toBe(2);
    expect(evaluation.completeness.denominator).toBe(5);
  });

  it("fails a wrong page number and an unknown criterion id", () => {
    const context = initialContext();
    const evaluation = evaluateEvidenceSet({
      artifact_version_id: ARTIFACT_VERSION_ID,
      existing_artifact_version_ids: [ARTIFACT_VERSION_ID],
      rubric: [...DEMO_RUBRIC],
      pages: context.pages,
      authorized_document_ids: context.authorized_document_ids,
      candidates: [
        {
          criterion_id: "subprocessors_typo",
          document_id: FIXTURE_DOCUMENT_IDS.subprocessorRegister,
          page_number: 9,
          quote_text:
            "This fictional register lists subprocessors used by Northstar Records Cloud in the demonstration scenario.",
        },
      ],
      computed_at: COMPUTED_AT,
    });
    const result = evaluation.results[0]!;
    expect(result.valid).toBe(false);
    expect(result.failed_checks).toContain("CRITERION_UNKNOWN");
    expect(result.failed_checks).toContain("PAGE_OUT_OF_RANGE");
    expect(evaluation.completeness.numerator).toBe(0);
  });

  it("fails evidence citing the withheld addendum when it is not authorized", () => {
    const context = initialContext();
    const evaluation = evaluateEvidenceSet({
      artifact_version_id: ARTIFACT_VERSION_ID,
      existing_artifact_version_ids: [ARTIFACT_VERSION_ID],
      rubric: [...DEMO_RUBRIC],
      pages: context.pages,
      authorized_document_ids: context.authorized_document_ids,
      candidates: [
        {
          criterion_id: "retention_deletion",
          document_id: FIXTURE_DOCUMENT_IDS.retentionAddendum,
          page_number: 1,
          quote_text:
            "Within thirty (30) calendar days after termination of the service, Northstar will delete customer content from its active production systems, except for information that it is legally required to retain.",
        },
      ],
      computed_at: COMPUTED_AT,
    });
    const result = evaluation.results[0]!;
    expect(result.valid).toBe(false);
    expect(result.failed_checks).toContain("DOCUMENT_UNAUTHORIZED");
  });

  it("invalidates all evidence when the artifact_version_id does not exist", () => {
    const context = initialContext();
    const evaluation = evaluateEvidenceSet({
      artifact_version_id: "33333333-3333-4333-8333-333333333399",
      existing_artifact_version_ids: [ARTIFACT_VERSION_ID],
      rubric: [...DEMO_RUBRIC],
      pages: context.pages,
      authorized_document_ids: context.authorized_document_ids,
      candidates: validCandidates(),
      computed_at: COMPUTED_AT,
    });
    expect(evaluation.version_check.passed).toBe(false);
    expect(evaluation.version_check.code).toBe("ARTIFACT_VERSION_NOT_FOUND");
    expect(evaluation.results.every((r) => !r.valid)).toBe(true);
    expect(evaluation.completeness.numerator).toBe(0);
  });

  it("rejects unsupported anchor types rather than accepting them", () => {
    const context = initialContext();
    const candidate = {
      criterion_id: "subprocessors",
      evidence_type: "test_result",
      document_id: FIXTURE_DOCUMENT_IDS.subprocessorRegister,
      page_number: 1,
      quote_text:
        "This fictional register lists subprocessors used by Northstar Records Cloud in the demonstration scenario.",
    } as unknown as EvidenceCandidate;
    const evaluation = evaluateEvidenceSet({
      artifact_version_id: ARTIFACT_VERSION_ID,
      existing_artifact_version_ids: [ARTIFACT_VERSION_ID],
      rubric: [...DEMO_RUBRIC],
      pages: context.pages,
      authorized_document_ids: context.authorized_document_ids,
      candidates: [candidate],
      computed_at: COMPUTED_AT,
    });
    expect(evaluation.results[0]!.failed_checks).toContain(
      "EVIDENCE_TYPE_UNSUPPORTED",
    );
    expect(evaluation.results[0]!.valid).toBe(false);
  });
});
