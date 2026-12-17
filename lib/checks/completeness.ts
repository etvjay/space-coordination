/**
 * Evidence completeness per docs/product-definitions.md §6:
 * "Required criteria with valid mapped evidence ÷ total required criteria".
 *
 * This is a structural coverage metric. It is NOT evidence correctness and NOT
 * acceptance. The caller supplies evidence validity computed by the pure validators.
 */

import type { RubricCriterion } from "./types.ts";


export const EVIDENCE_COMPLETENESS_DEFINITION =
  "Required criteria with valid mapped evidence ÷ total required criteria";

export const EVIDENCE_COMPLETENESS_NOTE =
  "Structural coverage only. A valid quote anchor proves the string occurs on the cited page; it does not prove the source is true, current or correctly interpreted, and this metric does not imply acceptance.";

export interface MappedEvidence {
  criterion_id: string;
  /** Result of deterministic validation of this evidence item (quote/page/document/criterion). */
  valid: boolean;
}

export interface EvidenceCompletenessInput {
  rubric: RubricCriterion[];
  evidence: MappedEvidence[];
  /** Caller-supplied ISO-8601 timestamp so this function stays deterministic. */
  computed_at: string;
}

export interface EvidenceCompletenessResult {
  metric: "evidence_completeness";
  numerator: number;
  denominator: number;
  sample_size: number;
  value: number | null;
  definition: string;
  computed_at: string;
  covered_criterion_ids: string[];
  uncovered_criterion_ids: string[];
  excluded_criterion_ids: string[];
  note: string;
}

export function computeEvidenceCompleteness(
  input: EvidenceCompletenessInput,
): EvidenceCompletenessResult {
  const seenRequired = new Set<string>();
  const requiredIds: string[] = [];
  const optionalIds = new Set<string>();
  for (const criterion of input.rubric) {
    if (criterion.required === false) {
      optionalIds.add(criterion.id);
      continue;
    }
    if (!seenRequired.has(criterion.id)) {
      seenRequired.add(criterion.id);
      requiredIds.push(criterion.id);
    }
  }

  const validEvidenceCriteria = new Set<string>();
  for (const item of input.evidence) {
    if (item.valid) validEvidenceCriteria.add(item.criterion_id);
  }

  const covered = requiredIds.filter((id) => validEvidenceCriteria.has(id));
  const uncovered = requiredIds.filter((id) => !validEvidenceCriteria.has(id));
  const excluded = [...validEvidenceCriteria].filter(
    (id) => !seenRequired.has(id),
  );

  const denominator = requiredIds.length;
  const numerator = covered.length;
  const value = denominator === 0 ? null : numerator / denominator;

  return {
    metric: "evidence_completeness",
    numerator,
    denominator,
    sample_size: denominator,
    value,
    definition: EVIDENCE_COMPLETENESS_DEFINITION,
    computed_at: input.computed_at,
    covered_criterion_ids: covered,
    uncovered_criterion_ids: uncovered,
    excluded_criterion_ids: excluded,
    note: EVIDENCE_COMPLETENESS_NOTE,
  };
}
