import { describe, expect, it } from "vitest";
import {
  checkQuoteVerbatim,
  normalizeWhitespace,
} from "../lib/checks/validators/quote.ts";
import { getFixturePage, parseFixturePages } from "./helpers/fixtures.ts";

describe("quote validator", () => {
  it("passes a verbatim quote from the extracted fixture page", () => {
    const page = getFixturePage("serviceTerms", 2);
    const result = checkQuoteVerbatim({
      quote_text:
        "Northstar will notify the customer without undue delay and no later than seventy-two (72) hours after confirming a security incident affecting the customer's content.",
      page_text: page.text,
    });
    expect(result.passed).toBe(true);
    expect(result.code).toBe("QUOTE_FOUND");
  });

  it("passes when only whitespace differs (newlines / multiple spaces)", () => {
    const page = getFixturePage("serviceTerms", 1);
    const quote =
      "For the fictional Northstar Records Cloud service,   the customer-selected\nprimary processing region is US-East.";
    const result = checkQuoteVerbatim({ quote_text: quote, page_text: page.text });
    expect(result.passed).toBe(true);
    expect(result.code).toBe("QUOTE_FOUND");
  });

  it("fails a planted quote that does not exist on the page", () => {
    const page = getFixturePage("serviceTerms", 2);
    const result = checkQuoteVerbatim({
      quote_text:
        "Northstar will delete all customer content immediately upon written request.",
      page_text: page.text,
    });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("QUOTE_NOT_FOUND");
    expect(result.message).toMatch(/does not occur verbatim/);
  });

  it("fails a quote that exists in the document but on a different page", () => {
    const pageOne = getFixturePage("serviceTerms", 1);
    const pageTwo = getFixturePage("serviceTerms", 2);
    const pageTwoQuote =
      "Northstar will notify the customer without undue delay and no later than seventy-two (72) hours after confirming a security incident affecting the customer's content.";
    expect(checkQuoteVerbatim({ quote_text: pageTwoQuote, page_text: pageTwo.text }).passed).toBe(true);
    expect(checkQuoteVerbatim({ quote_text: pageTwoQuote, page_text: pageOne.text }).passed).toBe(false);
  });

  it("fails a paraphrased or altered quote (case/punctuation are not normalized)", () => {
    const page = getFixturePage("companyOverview", 1);
    const altered = checkQuoteVerbatim({
      quote_text: "northstar data systems ltd. is a fictional provider",
      page_text: page.text,
    });
    expect(altered.passed).toBe(false);
    expect(altered.code).toBe("QUOTE_NOT_FOUND");
  });

  it("fails an empty or whitespace-only quote", () => {
    const page = getFixturePage("companyOverview", 1);
    const result = checkQuoteVerbatim({ quote_text: "   \n\t ", page_text: page.text });
    expect(result.passed).toBe(false);
    expect(result.code).toBe("QUOTE_EMPTY");
  });

  it("normalizes Unicode whitespace runs to single spaces", () => {
    expect(normalizeWhitespace("  a\u00a0\u00a0b\n\nc\t d  ")).toBe("a b c d");
  });

  it("fixture parser finds the expected stable page counts", () => {
    expect(parseFixturePages("companyOverview").map((p) => p.page_number)).toEqual([1, 2]);
    expect(parseFixturePages("subprocessorRegister").map((p) => p.page_number)).toEqual([1, 2]);
    expect(parseFixturePages("securitySummary").map((p) => p.page_number)).toEqual([1, 2]);
    expect(parseFixturePages("serviceTerms").map((p) => p.page_number)).toEqual([1, 2, 3]);
    expect(parseFixturePages("retentionAddendum").map((p) => p.page_number)).toEqual([1, 2]);
  });
});
