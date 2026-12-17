/**
 * Quote validator: quote_text must appear VERBATIM in the cited page's extracted text
 * after whitespace normalization. Case and punctuation are deliberately NOT normalized,
 * so an altered or paraphrased quote cannot pass as a source anchor.
 */

import type { CheckResult } from "../types.ts";

const WHITESPACE_RUN =
  /[\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;

/** Collapse every Unicode whitespace run to a single ASCII space and trim. */
export function normalizeWhitespace(text: string): string {
  return text.replace(WHITESPACE_RUN, " ").trim();
}

export function checkQuoteVerbatim(input: {
  quote_text: string;
  page_text: string;
}): CheckResult {
  const quote = normalizeWhitespace(input.quote_text ?? "");
  if (quote.length === 0) {
    return {
      check: "quote_verbatim",
      passed: false,
      code: "QUOTE_EMPTY",
      message: "Evidence quote_text is empty after whitespace normalization.",
    };
  }
  const page = normalizeWhitespace(input.page_text ?? "");
  if (page.includes(quote)) {
    return {
      check: "quote_verbatim",
      passed: true,
      code: "QUOTE_FOUND",
      message:
        "quote_text occurs verbatim in the cited page text after whitespace normalization.",
      details: { normalized_quote_length: quote.length },
    };
  }
  return {
    check: "quote_verbatim",
    passed: false,
    code: "QUOTE_NOT_FOUND",
    message:
      "quote_text does not occur verbatim in the cited page text after whitespace normalization.",
    details: { normalized_quote_length: quote.length },
  };
}
