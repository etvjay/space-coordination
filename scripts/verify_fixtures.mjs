#!/usr/bin/env node
/**
 * Spot-check the generated fixture PDFs with the same extractor the app uses (`unpdf`).
 *
 * Asserts, for every fixture:
 *   - the physical page count equals the number of `## PAGE N` sections in the Markdown;
 *   - the fictional-material notice is present on every page;
 *   - a known passage occurs on the expected 1-based page after conservative whitespace
 *     normalisation (the same rule the deterministic evidence checker applies);
 *   - the withheld addendum's retention quote does NOT occur in the initial packet.
 *
 * Run: npm run verify:fixtures   (or: node scripts/verify_fixtures.mjs)
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractText, getDocumentProxy } from "unpdf";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PDF_DIR = path.join(ROOT, "demo-fixtures", "pdf");
const NOTICE = "FICTIONAL DEMONSTRATION MATERIAL — NOT A REAL VENDOR DOCUMENT";

const CHECKS = [
  {
    file: "northstar-company-overview.pdf",
    pages: 2,
    anchors: [
      {
        page: 1,
        text: "Northstar Data Systems Ltd. is a fictional provider of hosted document indexing and workflow services.",
      },
      {
        page: 2,
        text: "a web application for customer administrators",
      },
    ],
  },
  {
    file: "northstar-subprocessor-register.pdf",
    pages: 2,
    anchors: [
      { page: 1, text: "Aster Compute" },
      {
        page: 2,
        text: "notice of a material subprocessor change before the new subprocessor processes customer content",
      },
    ],
  },
  {
    file: "northstar-security-summary.pdf",
    pages: 2,
    anchors: [
      { page: 1, text: "customer traffic is protected using TLS in transit" },
      {
        page: 2,
        text: "No independent SOC 2 report, ISO certificate, penetration-test report or external assurance letter is included in the supplied demonstration packet.",
      },
    ],
  },
  {
    file: "northstar-service-terms.pdf",
    pages: 3,
    anchors: [
      { page: 1, text: "99.5% monthly availability" },
      {
        page: 2,
        text: "no later than seventy-two (72) hours after confirming a security incident affecting the customer's content",
      },
      { page: 3, text: "does not specify data-retention duration or the post-termination deletion timeline" },
    ],
  },
  {
    file: "northstar-data-retention-addendum.pdf",
    pages: 2,
    anchors: [
      {
        page: 1,
        text: "Within thirty (30) calendar days after termination of the service, Northstar will delete customer content from its active production systems",
      },
      {
        page: 2,
        text: "Backup copies containing customer content will expire through the backup rotation process within sixty (60) calendar days after termination.",
      },
    ],
  },
];

/** Conservative normalisation: collapse every whitespace run to a single space. */
function normalize(value) {
  return value.replace(/\s+/g, " ").trim();
}

const INITIAL_PACKET = CHECKS.filter((check) => !check.file.includes("data-retention-addendum"));
const WITHHELD_QUOTE =
  "Within thirty (30) calendar days after termination of the service, Northstar will delete customer content";

let passed = 0;
let failed = 0;
const failures = [];

function check(condition, label) {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${label}`);
  } else {
    failed += 1;
    failures.push(label);
    console.log(`FAIL  ${label}`);
  }
}

const extracted = new Map();

for (const spec of CHECKS) {
  const filePath = path.join(PDF_DIR, spec.file);
  let text;
  let totalPages;
  try {
    const data = new Uint8Array(readFileSync(filePath));
    const pdf = await getDocumentProxy(data);
    const result = await extractText(pdf, { mergePages: false });
    text = result.text.map(normalize);
    totalPages = result.totalPages;
  } catch (error) {
    check(false, `${spec.file}: could not extract text (${error instanceof Error ? error.message : error})`);
    continue;
  }
  extracted.set(spec.file, text);

  check(totalPages === spec.pages, `${spec.file}: ${totalPages} pages (expected ${spec.pages})`);
  for (let page = 1; page <= totalPages; page += 1) {
    const pageText = text[page - 1] ?? "";
    check(
      pageText.includes(NOTICE),
      `${spec.file}: page ${page} carries the fictional-material notice`,
    );
  }
  for (const anchor of spec.anchors) {
    const pageText = text[anchor.page - 1] ?? "";
    const found = pageText.includes(normalize(anchor.text));
    check(found, `${spec.file}: page ${anchor.page} contains "${anchor.text.slice(0, 58)}…"`);
    if (found) {
      const elsewhere = text
        .map((pageTextValue, index) => ({ index: index + 1, pageTextValue }))
        .filter((entry) => entry.index !== anchor.page && entry.pageTextValue.includes(normalize(anchor.text)))
        .map((entry) => entry.index);
      if (elsewhere.length > 0) {
        console.log(`      note: the same passage also occurs on page(s) ${elsewhere.join(", ")}`);
      }
    }
  }
}

// The withheld addendum must not be discoverable in the initial packet.
for (const spec of INITIAL_PACKET) {
  const pages = extracted.get(spec.file) ?? [];
  const leaked = pages.some((pageText) => pageText.includes(normalize(WITHHELD_QUOTE)));
  check(!leaked, `${spec.file}: does not contain the withheld addendum's retention quote`);
}

console.log(`\n${failed === 0 ? "OK" : "FAILED"}: ${passed} checks passed, ${failed} failed`);
if (failed > 0) {
  for (const failure of failures) console.log(`  - ${failure}`);
  process.exit(1);
}
