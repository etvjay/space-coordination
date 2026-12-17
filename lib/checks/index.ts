export type { CheckResult, PageText, RubricCriterion } from "./types.ts";
export {
  normalizeWhitespace,
  checkQuoteVerbatim,
} from "./validators/quote.ts";
export {
  getExtractedPageRange,
  checkPageNumber,
} from "./validators/page.ts";
export { checkCriterionId } from "./validators/criterion.ts";
export { checkDocumentAuthorized } from "./validators/document.ts";
export {
  checkArtifactVersionReference,
  isArtifactVersionImmutable,
  IMMUTABLE_VERSION_STATUSES,
} from "./version.ts";
export {
  computeEvidenceCompleteness,
  EVIDENCE_COMPLETENESS_DEFINITION,
  EVIDENCE_COMPLETENESS_NOTE,
  type MappedEvidence,
  type EvidenceCompletenessInput,
  type EvidenceCompletenessResult,
} from "./completeness.ts";
export {
  validateEvidenceCandidate,
  evaluateEvidenceSet,
  type EvidenceCandidate,
  type EvidenceValidationResult,
  type EvidenceSetEvaluation,
} from "./evidence.ts";
