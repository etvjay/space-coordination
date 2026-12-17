/**
 * Deterministic PDF page-text extraction with `unpdf` (docs/implementation/04 §5).
 *
 * - One-based physical page index: page N in the PDF is page_number N.
 * - No OCR. Scanned/image-only or encrypted PDFs fail with a clear reason instead of
 *   silently producing empty text.
 * - Output is deterministic for the same bytes: same page count, same text, same offsets.
 * - Character offsets are computed over the concatenated page texts (pages joined by "\n")
 *   and are returned for callers that need them; migration 001 stores page_number and
 *   extracted_text only.
 */

import { extractText } from "unpdf";

export type PdfExtractionErrorCode = "INVALID_PDF" | "UNSUPPORTED_PDF" | "EXTRACTION_FAILED";

export class PdfExtractionError extends Error {
  readonly code: PdfExtractionErrorCode;

  constructor(code: PdfExtractionErrorCode, message: string) {
    super(message);
    this.name = "PdfExtractionError";
    this.code = code;
  }
}

export interface ExtractedPage {
  /** One-based physical page index. */
  page_number: number;
  text: string;
  char_start: number;
  char_end: number;
}

export interface PdfExtractionResult {
  page_count: number;
  pages: ExtractedPage[];
  extractor: "unpdf";
}

function hasPdfMagic(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  const magic = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  outer: for (let i = 0; i + magic.length <= limit; i += 1) {
    for (let j = 0; j < magic.length; j += 1) {
      if (bytes[i + j] !== magic[j]) continue outer;
    }
    return true;
  }
  return false;
}

function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, "\n").trim();
}

export async function extractPdfPages(bytes: Uint8Array): Promise<PdfExtractionResult> {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new PdfExtractionError("INVALID_PDF", "The uploaded file is empty.");
  }
  if (!hasPdfMagic(bytes)) {
    throw new PdfExtractionError("INVALID_PDF", "The uploaded file does not start with a PDF header (%PDF-).");
  }

  let rawPages: string[];
  try {
    const result = await extractText(new Uint8Array(bytes), { mergePages: false });
    rawPages = Array.isArray(result.text) ? result.text : [];
  } catch (error) {
    const detail =
      error instanceof Error && error.message.trim() !== ""
        ? ` (${error.message.trim().slice(0, 200)})`
        : "";
    throw new PdfExtractionError(
      "EXTRACTION_FAILED",
      `The PDF could not be parsed${detail}.`,
    );
  }

  if (rawPages.length === 0) {
    throw new PdfExtractionError(
      "UNSUPPORTED_PDF",
      "The PDF contains no pages that can be text-extracted. Scanned or image-only PDFs require OCR, which is not supported in the MVP.",
    );
  }

  const texts = rawPages.map(normalizeText);
  if (texts.every((text) => text.length === 0)) {
    throw new PdfExtractionError(
      "UNSUPPORTED_PDF",
      "No extractable text was found on any page. Scanned, encrypted or image-only PDFs are not supported in the MVP (no OCR).",
    );
  }

  let offset = 0;
  const pages: ExtractedPage[] = texts.map((text, index) => {
    const charStart = offset;
    const charEnd = charStart + text.length;
    offset = charEnd + 1; // separator between pages in the concatenated text
    return {
      page_number: index + 1,
      text,
      char_start: charStart,
      char_end: charEnd,
    };
  });

  return { page_count: pages.length, pages, extractor: "unpdf" };
}
