import { describe, expect, it } from "vitest";
import {
  checkPageNumber,
  getExtractedPageRange,
} from "../lib/checks/validators/page.ts";
import { parseFixturePages } from "./helpers/fixtures.ts";

describe("page validator", () => {
  const serviceTermsPages = parseFixturePages("serviceTerms").map((p) => p.page_number);

  it("passes a page within the extracted page range", () => {
    const result = checkPageNumber({
      page_number: 2,
      extracted_page_numbers: serviceTermsPages,
    });
    expect(result.passed).toBe(true);
    expect(result.code).toBe("PAGE_VALID");
  });

  it("passes the last page of a three-page document", () => {
    expect(
      checkPageNumber({ page_number: 3, extracted_page_numbers: serviceTermsPages }).passed,
    ).toBe(true);
  });

  it("fails a wrong page number outside the range", () => {
    const result = checkPageNumber({
      page_number: 99,
      extracted_page_numbers: serviceTermsPages,
    });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("PAGE_OUT_OF_RANGE");
    expect(result.details).toMatchObject({
      page_number: 99,
      min_page: 1,
      max_page: 3,
      extracted_page_count: 3,
    });
  });

  it("fails zero, negative and non-integer page numbers", () => {
    for (const pageNumber of [0, -1, 1.5, Number.NaN]) {
      const result = checkPageNumber({
        page_number: pageNumber,
        extracted_page_numbers: serviceTermsPages,
      });
      expect(result.passed).toBe(false);
      expect(result.code).toBe("PAGE_INVALID");
    }
  });

  it("fails when the document has no extracted pages", () => {
    const result = checkPageNumber({ page_number: 1, extracted_page_numbers: [] });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("PAGE_OUT_OF_RANGE");
    expect(getExtractedPageRange([])).toBeNull();
  });

  it("fails a page missing from a sparse extracted page set", () => {
    const result = checkPageNumber({ page_number: 2, extracted_page_numbers: [1, 3] });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("PAGE_OUT_OF_RANGE");
  });
});
