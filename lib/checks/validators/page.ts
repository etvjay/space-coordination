/**
 * Page validator: page_number must be a one-based integer present in the document's
 * extracted page set (which implies it is within the extracted page range).
 */

import type { CheckResult } from "../types.ts";

export function getExtractedPageRange(
  extractedPageNumbers: number[],
): { min: number; max: number; count: number } | null {
  if (extractedPageNumbers.length === 0) return null;
  const sorted = [...extractedPageNumbers].sort((a, b) => a - b);
  return {
    min: sorted[0] as number,
    max: sorted[sorted.length - 1] as number,
    count: sorted.length,
  };
}

export function checkPageNumber(input: {
  page_number: number;
  extracted_page_numbers: number[];
}): CheckResult {
  const pageNumber = input.page_number;
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    return {
      check: "page_exists",
      passed: false,
      code: "PAGE_INVALID",
      message: "page_number must be a positive integer (pages are one-based).",
      details: { page_number: pageNumber },
    };
  }
  const range = getExtractedPageRange(input.extracted_page_numbers);
  if (!range) {
    return {
      check: "page_exists",
      passed: false,
      code: "PAGE_OUT_OF_RANGE",
      message: "The document has no extracted pages.",
      details: { page_number: pageNumber },
    };
  }
  if (!input.extracted_page_numbers.includes(pageNumber)) {
    return {
      check: "page_exists",
      passed: false,
      code: "PAGE_OUT_OF_RANGE",
      message: `Page ${pageNumber} is not in the document's extracted page range (${range.min}-${range.max}).`,
      details: {
        page_number: pageNumber,
        extracted_page_count: range.count,
        min_page: range.min,
        max_page: range.max,
      },
    };
  }
  return {
    check: "page_exists",
    passed: true,
    code: "PAGE_VALID",
    message: `Page ${pageNumber} exists in the document's extracted pages.`,
    details: { page_number: pageNumber, extracted_page_count: range.count },
  };
}
