/**
 * spacecoord document — PDF upload + page extraction.
 *
 * The upload route accepts MULTIPART PDFs ONLY (lib/api/document-handlers.ts): a `file`
 * field with a .pdf filename, content type application/pdf, the %PDF- magic bytes and
 * ≤ 10 MB. Markdown is rejected server-side (UNSUPPORTED_FILE_TYPE), so the CLI checks the
 * same rules locally and explains them before wasting a roundtrip. Extraction (unpdf,
 * 1-based page anchors) is a separate idempotent command — the upload already dispatches
 * it inline, so `document extract` is for re-runs/pending documents.
 */

import { basename } from "node:path";
import { UsageError } from "../errors.mjs";
import { assertUuid, optionalString } from "../args.mjs";
import { readFileBytes } from "../files.mjs";
import { pad, short } from "../print.mjs";

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

const HELP_PUT = `spacecoord document put — upload a PDF into a Goal Space
(POST /api/v1/goals/{goalId}/documents, multipart/form-data)

Usage:
  spacecoord document put --goal <goalId> [--space <sourceSpaceId>] --file packet.pdf

The route accepts PDFs only (.pdf filename, application/pdf, %PDF- magic, ≤ 10 MB);
the CLI validates all of that locally first. Extraction is dispatched with the upload —
the response reports extraction status and page count. --space records the owning Source
Space (optional). The document's identity is its filename + content sha256 (no title field
exists on this route). Markdown/other formats are rejected: convert to PDF first
(the repo's scripts/build_fixtures.py shows Markdown → PDF).`;

const HELP_EXTRACT = `spacecoord document extract — (re)run page extraction
(POST /api/v1/documents/{documentId}/extract)

Usage:
  spacecoord document extract <documentId>
  spacecoord document extract --id <documentId>

Idempotent: re-running on an already-extracted document replays/returns the stored result.`;

const HELP_SHOW = `spacecoord document show — read a document and its extracted pages
(GET /api/v1/documents/{documentId}; session required)

Usage:
  spacecoord document show <documentId>
  spacecoord document show --id <documentId>`;

const HELP_LIST = `spacecoord document list — list documents in a Goal Space
(GET /api/v1/goals/{goalId}/documents; session required)

Usage:
  spacecoord document list --goal <goalId>`;

function hasPdfMagic(bytes) {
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

export const put = {
  flags: { goal: { value: true }, space: { value: true }, file: { value: true } },
  help: HELP_PUT,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const spaceId = optionalString(flags, "space");
    if (spaceId !== undefined) {
      assertUuid(spaceId, "--space (sourceSpaceId)");
    }
    const path = optionalString(flags, "file");
    if (!path) throw new UsageError("--file <path-to-pdf> is required");

    const filename = basename(path);
    if (!/\.pdf$/i.test(filename.trim())) {
      throw new UsageError(
        `"${filename}" is not a PDF — the upload route accepts PDF only (server: UNSUPPORTED_FILE_TYPE). ` +
          "Convert markdown/text to PDF first (see scripts/build_fixtures.py).",
      );
    }
    const bytes = readFileBytes(path, "--file");
    if (bytes.length === 0) {
      throw new UsageError("the file is empty (server: EMPTY_FILE)");
    }
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      throw new UsageError(
        `the file is ${bytes.length} bytes; the limit is ${MAX_DOCUMENT_BYTES} (server: FILE_TOO_LARGE)`,
      );
    }
    if (!hasPdfMagic(bytes)) {
      throw new UsageError('the file does not contain a PDF header ("%PDF-") (server: INVALID_PDF)');
    }

    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "application/pdf" }), filename);
    if (spaceId !== undefined) form.append("source_space_id", spaceId);

    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/documents`,
      formData: form,
      idempotent: true,
    });
    const response = result.body ?? {};
    const document = response.data ?? {};
    const extraction = response.extraction ?? {};
    ctx.human([
      `document ${document.id} uploaded to goal ${goalId}`,
      `${pad("filename")}${document.original_filename ?? filename}`,
      `${pad("bytes")}${document.byte_size ?? bytes.length}`,
      `${pad("sha256")}${short(document.content_sha256, 20)}`,
      `${pad("extraction")}${extraction.status ?? document.extraction_status ?? "?"} — ` +
        `${extraction.page_count ?? document.page_count ?? "?"} pages (mode=${extraction.mode ?? "?"})`,
      ...(response.event ? [`${pad("event")}seq ${response.event.event_seq}`] : []),
    ]);
    ctx.emitResponse(result);
  },
};

export const extract = {
  flags: { id: { value: true } },
  maxPositionals: 1,
  help: HELP_EXTRACT,
  async run(ctx, { flags, positionals }) {
    const id = positionals[0] ?? optionalString(flags, "id");
    if (!id) throw new UsageError("document id required: spacecoord document extract <documentId>");
    assertUuid(id, "documentId");
    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/documents/${id}/extract`,
      body: {},
      idempotent: true,
    });
    const response = result.body ?? {};
    const extraction = response.extraction ?? {};
    ctx.human([
      `extraction ${extraction.status ?? "?"} for document ${id}`,
      `${pad("pages")}${extraction.page_count ?? "?"}`,
      `${pad("mode")}${extraction.mode ?? "?"}`,
      ...(extraction.idempotent ? [`${pad("note")}already extracted — result replayed`] : []),
    ]);
    ctx.emitResponse(result);
  },
};

export const show = {
  flags: { id: { value: true } },
  maxPositionals: 1,
  help: HELP_SHOW,
  async run(ctx, { flags, positionals }) {
    const id = positionals[0] ?? optionalString(flags, "id");
    if (!id) throw new UsageError("document id required: spacecoord document show <documentId>");
    assertUuid(id, "documentId");
    const { body } = await ctx.client.request({ path: `/api/v1/documents/${id}` });
    const pages = Array.isArray(body?.pages) ? body.pages : [];
    ctx.human([
      `document ${id} — ${short(body?.original_filename, 80)}`,
      `${pad("status")}${body?.extraction_status ?? "?"} (${body?.page_count ?? pages.length ?? "?"} pages)`,
      `${pad("bytes")}${body?.byte_size ?? "?"}   sha256: ${short(body?.content_sha256, 16)}`,
      `${pad("space")}${body?.source_space_id ?? "—"}`,
      ...pages.slice(0, 3).map((page) => `  p${page.page_number}: ${short(page.extracted_text, 90)}`),
      ...(pages.length > 3 ? [`  … ${pages.length - 3} more pages`] : []),
    ]);
    ctx.emit(body);
  },
};

export const list = {
  flags: { goal: { value: true } },
  help: HELP_LIST,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const { body } = await ctx.client.request({ path: `/api/v1/goals/${goalId}/documents` });
    const documents = Array.isArray(body?.documents) ? body.documents : [];
    ctx.human([
      `${documents.length} document${documents.length === 1 ? "" : "s"} in goal ${goalId}`,
      ...documents.map(
        (doc) =>
          `  ${doc.id}  ${String(doc.extraction_status ?? "?").padEnd(9)} ` +
          `${String(doc.page_count ?? "?").padStart(3)}p  ${short(doc.original_filename, 60)}`,
      ),
    ]);
    ctx.emit(body);
  },
};
