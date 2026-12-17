import { describe, expect, it } from "vitest";
import {
  computeEvidenceCompleteness,
  EVIDENCE_COMPLETENESS_DEFINITION,
} from "../lib/checks/completeness.ts";
import { DEMO_RUBRIC } from "./helpers/fixtures.ts";

const COMPUTED_AT = "2026-12-17T12:00:00.000Z";

describe("evidence completeness", () => {
  it("computes required criteria with valid evidence over total required criteria", () => {
    const result = computeEvidenceCompleteness({
      rubric: [...DEMO_RUBRIC],
      evidence: [
        { criterion_id: "subprocessors", valid: true },
        { criterion_id: "data_residency", valid: true },
        { criterion_id: "incident_notice", valid: true },
      ],
      computed_at: COMPUTED_AT,
    });
    expect(result.metric).toBe("evidence_completeness");
    expect(result.numerator).toBe(3);
    expect(result.denominator).toBe(5);
    expect(result.sample_size).toBe(5);
    expect(result.value).toBeCloseTo(0.6, 10);
    expect(result.definition).toBe(EVIDENCE_COMPLETENESS_DEFINITION);
    expect(result.definition).toBe(
      "Required criteria with valid mapped evidence ÷ total required criteria",
    );
    expect(result.computed_at).toBe(COMPUTED_AT);
    expect(result.covered_criterion_ids).toEqual([
      "subprocessors",
      "data_residency",
      "incident_notice",
    ]);
    expect(result.uncovered_criterion_ids).toEqual([
      "retention_deletion",
      "security_assurance",
    ]);
    expect(result.note).toMatch(/not prove the source is true/i);
  });

  it("does not count invalid evidence", () => {
    const result = computeEvidenceCompleteness({
      rubric: [...DEMO_RUBRIC],
      evidence: [
        { criterion_id: "subprocessors", valid: false },
        { criterion_id: "data_residency", valid: true },
      ],
      computed_at: COMPUTED_AT,
    });
    expect(result.numerator).toBe(1);
    expect(result.denominator).toBe(5);
    expect(result.value).toBeCloseTo(0.2, 10);
  });

  it("deduplicates multiple valid evidence items for one criterion", () => {
    const result = computeEvidenceCompleteness({
      rubric: [...DEMO_RUBRIC],
      evidence: [
        { criterion_id: "subprocessors", valid: true },
        { criterion_id: "subprocessors", valid: true },
        { criterion_id: "data_residency", valid: true },
      ],
      computed_at: COMPUTED_AT,
    });
    expect(result.numerator).toBe(2);
    expect(result.denominator).toBe(5);
  });

  it("excludes optional criteria from the denominator and ignores unknown criteria", () => {
    const result = computeEvidenceCompleteness({
      rubric: [
        { id: "required_a", required: true },
        { id: "required_b" },
        { id: "optional_c", required: false },
      ],
      evidence: [
        { criterion_id: "required_a", valid: true },
        { criterion_id: "optional_c", valid: true },
        { criterion_id: "unknown_x", valid: true },
      ],
      computed_at: COMPUTED_AT,
    });
    expect(result.numerator).toBe(1);
    expect(result.denominator).toBe(2);
    expect(result.value).toBe(0.5);
    expect(result.excluded_criterion_ids).toEqual(["optional_c", "unknown_x"]);
  });

  it("returns null value and zero denominator for an empty rubric", () => {
    const result = computeEvidenceCompleteness({
      rubric: [],
      evidence: [{ criterion_id: "retention_deletion", valid: true }],
      computed_at: COMPUTED_AT,
    });
    expect(result.numerator).toBe(0);
    expect(result.denominator).toBe(0);
    expect(result.sample_size).toBe(0);
    expect(result.value).toBeNull();
    expect(result.excluded_criterion_ids).toEqual(["retention_deletion"]);
  });

  it("reaches 1 when every required criterion has valid evidence", () => {
    const result = computeEvidenceCompleteness({
      rubric: [...DEMO_RUBRIC],
      evidence: DEMO_RUBRIC.map((c) => ({ criterion_id: c.id, valid: true })),
      computed_at: COMPUTED_AT,
    });
    expect(result.numerator).toBe(5);
    expect(result.denominator).toBe(5);
    expect(result.value).toBe(1);
  });
});
