/** Criterion validator: criterion_id must exist in the versioned rubric. */

import type { CheckResult, RubricCriterion } from "../types.ts";

export function checkCriterionId(input: {
  criterion_id: string;
  rubric: RubricCriterion[];
}): CheckResult {
  const criterionId = (input.criterion_id ?? "").trim();
  if (criterionId.length === 0) {
    return {
      check: "criterion_known",
      passed: false,
      code: "CRITERION_UNKNOWN",
      message: "criterion_id is empty.",
      details: { criterion_id: input.criterion_id, rubric_size: input.rubric.length },
    };
  }
  const known = input.rubric.some((criterion) => criterion.id === criterionId);
  if (!known) {
    return {
      check: "criterion_known",
      passed: false,
      code: "CRITERION_UNKNOWN",
      message: `criterion_id "${criterionId}" is not in the rubric.`,
      details: { criterion_id: criterionId, rubric_size: input.rubric.length },
    };
  }
  return {
    check: "criterion_known",
    passed: true,
    code: "CRITERION_KNOWN",
    message: `criterion_id "${criterionId}" exists in the rubric.`,
    details: { criterion_id: criterionId, rubric_size: input.rubric.length },
  };
}
