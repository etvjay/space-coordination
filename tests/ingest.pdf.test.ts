import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractPdfPages, PdfExtractionError } from "../lib/ingest/pdf";

interface ManifestDoc {
  document_id: string;
  title: string;
  pdf: string;
  pages: number;
  byte_size: number;
  sha256: string;
}

interface Manifest {
  documents: ManifestDoc[];
}

const ROOT = process.cwd();
const manifest = JSON.parse(
  readFileSync(path.join(ROOT, "demo-fixtures/pdf/manifest.json"), "utf8"),
) as Manifest;

function readFixture(relativePath: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(ROOT, relativePath)));
}

describe("extractPdfPages (unpdf) against the deterministic fixture PDFs", () => {
  for (const doc of manifest.documents) {
    it(`extracts ${doc.document_id} with ${doc.pages} one-based pages, deterministically`, async () => {
      const bytes = readFixture(doc.pdf);
      expect(bytes.byteLength).toBe(doc.byte_size);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(doc.sha256);

      const first = await extractPdfPages(bytes);
      expect(first.extractor).toBe("unpdf");
      expect(first.page_count).toBe(doc.pages);
      expect(first.pages).toHaveLength(doc.pages);
      expect(first.pages.map((page) => page.page_number)).toEqual(
        Array.from({ length: doc.pages }, (_, index) => index + 1),
      );
      expect(first.pages[0]?.text).toContain(
        "FICTIONAL DEMONSTRATION MATERIAL — NOT A REAL VENDOR DOCUMENT",
      );
      expect(first.pages[0]?.text).toContain("Page 1");
      expect(first.pages[0]?.char_start).toBe(0);
      for (let index = 1; index < first.pages.length; index += 1) {
        const previous = first.pages[index - 1];
        const current = first.pages[index];
        expect(current?.char_start).toBe((previous?.char_end ?? 0) + 1);
        expect(current?.char_end).toBe((current?.char_start ?? 0) + (current?.text.length ?? 0));
      }

      const second = await extractPdfPages(bytes);
      expect(second).toEqual(first);
    });
  }

  it("keeps the service-terms clauses intact on their physical pages", async () => {
    const bytes = readFixture("demo-fixtures/pdf/northstar-service-terms.pdf");
    const result = await extractPdfPages(bytes);
    expect(result.page_count).toBe(3);
    const joined = result.pages.map((page) => page.text).join("\n");
    expect(joined).toContain("seventy-two (72) hours");
    expect(joined).toContain("99.5%");
    const noticePage = result.pages.find((page) => page.text.includes("seventy-two (72) hours"));
    expect(noticePage?.page_number).toBe(2);
  });

  it("rejects empty and non-PDF bytes with INVALID_PDF", async () => {
    for (const bytes of [new Uint8Array(0), new TextEncoder().encode("hello world")]) {
      await expect(extractPdfPages(bytes)).rejects.toMatchObject({
        name: "PdfExtractionError",
        code: "INVALID_PDF",
      });
    }
  });

  it("fails clearly on a truncated/corrupt PDF instead of returning empty text", async () => {
    const good = readFixture("demo-fixtures/pdf/northstar-service-terms.pdf");
    const truncated = good.slice(0, 200);
    await expect(extractPdfPages(truncated)).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof PdfExtractionError &&
        error.code === "EXTRACTION_FAILED" &&
        /could not be parsed/i.test(error.message)
      );
    });
  });
});
