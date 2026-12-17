/**
 * Document upload validation helpers (docs/implementation/04 §5, 09 §4).
 * MIME and extension validation, a strict size limit, PDF magic-byte check and filename
 * sanitisation. No OCR; only text-extractable PDFs are accepted by the pipeline.
 */

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const DOCUMENT_CONTENT_TYPE = "application/pdf";

export function sanitizeOriginalFilename(raw: string): string | null {
  const withoutNulls = raw.replace(/\0/g, "");
  const normalized = withoutNulls.replace(/\\/g, "/");
  const base = normalized.split("/").pop() ?? "";
  const trimmed = base.trim();
  if (trimmed.length === 0 || trimmed === "." || trimmed === "..") return null;
  return trimmed.slice(0, 400);
}

export function isPdfFilename(filename: string): boolean {
  return /\.pdf$/i.test(filename.trim());
}

export function isPdfContentType(contentType: string): boolean {
  const normalized = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return normalized === DOCUMENT_CONTENT_TYPE;
}

export function hasPdfMagic(bytes: Uint8Array): boolean {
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
