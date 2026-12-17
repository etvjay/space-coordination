import { describe, expect, it } from "vitest";
import { checkCriterionId } from "../lib/checks/validators/criterion.ts";
import { checkDocumentAuthorized } from "../lib/checks/validators/document.ts";
import { DEMO_RUBRIC, FIXTURE_DOCUMENT_IDS } from "./helpers/fixtures.ts";

describe("criterion validator", () => {
  it("passes a criterion id that exists in the rubric", () => {
    const result = checkCriterionId({
      criterion_id: "retention_deletion",
      rubric: [...DEMO_RUBRIC],
    });
    expect(result.passed).toBe(true);
    expect(result.code).toBe("CRITERION_KNOWN");
  });

  it("fails an unknown criterion id", () => {
    const result = checkCriterionId({
      criterion_id: "made_up_criterion",
      rubric: [...DEMO_RUBRIC],
    });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("CRITERION_UNKNOWN");
    expect(result.message).toContain("made_up_criterion");
  });

  it("fails every criterion id against an empty rubric", () => {
    const result = checkCriterionId({
      criterion_id: "retention_deletion",
      rubric: [],
    });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("CRITERION_UNKNOWN");
    expect(result.details).toMatchObject({ rubric_size: 0 });
  });

  it("fails an empty criterion id", () => {
    const result = checkCriterionId({ criterion_id: "  ", rubric: [...DEMO_RUBRIC] });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("CRITERION_UNKNOWN");
  });
});

describe("document authorization validator", () => {
  const authorized = [
    FIXTURE_DOCUMENT_IDS.companyOverview,
    FIXTURE_DOCUMENT_IDS.subprocessorRegister,
    FIXTURE_DOCUMENT_IDS.securitySummary,
    FIXTURE_DOCUMENT_IDS.serviceTerms,
  ];

  it("passes an authorized document id", () => {
    const result = checkDocumentAuthorized({
      document_id: FIXTURE_DOCUMENT_IDS.serviceTerms,
      authorized_document_ids: authorized,
    });
    expect(result.passed).toBe(true);
    expect(result.code).toBe("DOCUMENT_AUTHORIZED");
  });

  it("fails the withheld addendum when it is not in the authorized set", () => {
    const result = checkDocumentAuthorized({
      document_id: FIXTURE_DOCUMENT_IDS.retentionAddendum,
      authorized_document_ids: authorized,
    });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("DOCUMENT_UNAUTHORIZED");
  });

  it("fails an unknown or empty document id", () => {
    expect(
      checkDocumentAuthorized({
        document_id: "not-a-real-document",
        authorized_document_ids: authorized,
      }).passed,
    ).toBe(false);
    expect(
      checkDocumentAuthorized({ document_id: "", authorized_document_ids: authorized })
        .passed,
    ).toBe(false);
  });
});
