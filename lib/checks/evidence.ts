/**
 * Pure evidence-set evaluation: composes the individual deterministic checks into
 * per-candidate results plus evidence completeness. No IO, no model calls.
 *
 * Only the `document_quote` anchor type is implemented (product-definitions §5).
 * Other anchor types are rejected as unsupported rather than silently accepted.
 */

import type {
  CheckResult,
  PageText,
  RubricCriterion,
} from "./types.ts";
import { checkQuoteVerbatim } from "./validators/quote.ts";
import { checkPageNumber } from "./validators/page.ts";
import { checkCriterionId } from "./validators/criterion.ts";
import { checkDocumentAuthorized } from "./validators/document.ts";
import { checkArtifactVersionReference } from "./version.ts";
import {
  computeEvidenceCompleteness,
  type EvidenceCompletenessResult,
  type MappedEvidence,
} from "./completeness.ts";

export interface EvidenceCandidate {
  criterion_id: string;
  /** Only document_quote is implemented in the MVP. */
  evidence_type?: "document_quote";
  document_id: string;
  page_number: number;
  quote_text: string;
  locator?: string;
}

export interface EvidenceValidationResult {
  candidate_index: number;
  criterion_id: string;
  valid: boolean;
  checks: CheckResult[];
  failed_checks: string[];
}

export interface EvidenceSetEvaluation {
  version_check: CheckResult;
  results: EvidenceValidationResult[];
  completeness: EvidenceCompletenessResult;
}

export function validateEvidenceCandidate(input: {
  candidate_index: number;
  candidate: EvidenceCandidate;
  rubric: RubricCriterion[];
  pages: PageText[];
  authorized_document_ids: string[];
}): EvidenceValidationResult {
  const { candidate } = input;
  const checks: CheckResult[] = [];

  if (
    candidate.evidence_type !== undefined &&
    candidate.evidence_type !== "document_quote"
  ) {
    checks.push({
      check: "evidence_type_supported",
      passed: false,
      code: "EVIDENCE_TYPE_UNSUPPORTED",
      message:
        "Only the document_quote anchor type is implemented in the MVP; other anchor types are future capability.",
      details: { evidence_type: String(candidate.evidence_type) },
    });
  }

  checks.push(
    checkCriterionId({
      criterion_id: candidate.criterion_id,
      rubric: input.rubric,
    }),
  );
  checks.push(
    checkDocumentAuthorized({
      document_id: candidate.document_id,
      authorized_document_ids: input.authorized_document_ids,
    }),
  );

  const documentPages = input.pages
    .filter((page) => page.document_id === candidate.document_id)
    .map((page) => page.page_number);
  const pageCheck = checkPageNumber({
    page_number: candidate.page_number,
    extracted_page_numbers: documentPages,
  });
  checks.push(pageCheck);

  const citedPage = input.pages.find(
    (page) =>
      page.document_id === candidate.document_id &&
      page.page_number === candidate.page_number,
  );
  if (pageCheck.passed && citedPage) {
    checks.push(
      checkQuoteVerbatim({
        quote_text: candidate.quote_text,
        page_text: citedPage.text,
      }),
    );
  } else if (pageCheck.passed && !citedPage) {
    checks.push({
      check: "quote_verbatim",
      passed: false,
      code: "QUOTE_NOT_FOUND",
      message: "Cited page text is not available for quote validation.",
    });
  }

  const failedChecks = checks.filter((check) => !check.passed).map((c) => c.code);
  return {
    candidate_index: input.candidate_index,
    criterion_id: candidate.criterion_id,
    valid: failedChecks.length === 0,
    checks,
    failed_checks: failedChecks,
  };
}

export function evaluateEvidenceSet(input: {
  artifact_version_id: string;
  existing_artifact_version_ids: string[];
  rubric: RubricCriterion[];
  pages: PageText[];
  authorized_document_ids: string[];
  candidates: EvidenceCandidate[];
  computed_at: string;
}): EvidenceSetEvaluation {
  const versionCheck = checkArtifactVersionReference({
    artifact_version_id: input.artifact_version_id,
    existing_artifact_version_ids: input.existing_artifact_version_ids,
  });

  const results = input.candidates.map((candidate, index) => {
    const result = validateEvidenceCandidate({
      candidate_index: index,
      candidate,
      rubric: input.rubric,
      pages: input.pages,
      authorized_document_ids: input.authorized_document_ids,
    });
    if (!versionCheck.passed) {
      return {
        ...result,
        valid: false,
        checks: [...result.checks, versionCheck],
        failed_checks: [...result.failed_checks, versionCheck.code],
      };
    }
    return result;
  });

  const mappedEvidence: MappedEvidence[] = results.map((result) => ({
    criterion_id: result.criterion_id,
    valid: result.valid,
  }));

  const completeness = computeEvidenceCompleteness({
    rubric: input.rubric,
    evidence: mappedEvidence,
    computed_at: input.computed_at,
  });

  return { version_check: versionCheck, results, completeness };
}
