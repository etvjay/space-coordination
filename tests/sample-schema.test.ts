import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DUE_DILIGENCE_JSON_SCHEMA,
  parseDueDiligenceOutput,
} from "../lib/agents/due-diligence.ts";
import {
  DEMO_RUBRIC,
  INITIAL_PACKET_KEYS,
  loadFixturePack,
} from "./helpers/fixtures.ts";
import { evaluateEvidenceSet } from "../lib/checks/evidence.ts";

const SAMPLE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures/sample-due-diligence-response.json",
);

describe("sample agent response schema validation", () => {
  it("validates the on-disk sample response against the strict Zod schema and fixture anchors", () => {
    const raw = readFileSync(SAMPLE_PATH, "utf8");
    const parsed = parseDueDiligenceOutput(raw);

    expect(parsed.criteria_results).toHaveLength(DEMO_RUBRIC.length);
    expect(Object.keys(parsed).sort()).toEqual([
      "criteria_results",
      "overall_limitations",
      "summary",
    ]);
    expect(DUE_DILIGENCE_JSON_SCHEMA.required).toEqual([
      "summary",
      "criteria_results",
      "overall_limitations",
    ]);

    const pages = loadFixturePack(INITIAL_PACKET_KEYS);
    const candidates = parsed.criteria_results.flatMap((criterion) =>
      criterion.evidence.map((evidence) => ({
        criterion_id: criterion.criterion_id,
        document_id: evidence.document_id,
        page_number: evidence.page_number,
        quote_text: evidence.quote_text,
        ...(evidence.locator ? { locator: evidence.locator } : {}),
      })),
    );
    const evaluation = evaluateEvidenceSet({
      artifact_version_id: "44444444-4444-4444-8444-444444444401",
      existing_artifact_version_ids: ["44444444-4444-4444-8444-444444444401"],
      rubric: [...DEMO_RUBRIC],
      pages,
      authorized_document_ids: [...new Set(pages.map((p) => p.document_id))],
      candidates,
      computed_at: "2026-12-17T13:30:00.000Z",
    });

    expect(evaluation.results).toHaveLength(3);
    expect(evaluation.results.every((r) => r.valid)).toBe(true);
    expect(evaluation.completeness.numerator).toBe(3);
    expect(evaluation.completeness.denominator).toBe(5);
    expect(evaluation.completeness.value).toBe(0.6);
  });
});
