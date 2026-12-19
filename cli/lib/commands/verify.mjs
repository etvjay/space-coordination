/**
 * spacecoord verify — run the deterministic evidence checks on an artifact version.
 *
 * POST /api/v1/artifact-versions/{versionId}/verification-runs (strict-empty body).
 * The response data carries { verification_run, result, findings, completeness, note }.
 * Findings are per-candidate check outcomes with stable codes:
 *   CRITERION_KNOWN / CRITERION_UNKNOWN, DOCUMENT_AUTHORIZED / DOCUMENT_UNAUTHORIZED,
 *   PAGE_VALID / PAGE_OUT_OF_RANGE / PAGE_INVALID, QUOTE_FOUND / QUOTE_NOT_FOUND /
 *   QUOTE_EMPTY, EVIDENCE_TYPE_UNSUPPORTED, plus the evidence-completeness measurement.
 *
 * Verification records outcomes only — it never sets acceptance (that is a separate,
 * human-owned command). The command itself succeeds (exit 0) even when the result is
 * "failed"; scripts read data.result or check the human summary.
 */

import { UsageError } from "../errors.mjs";
import { assertUuid, optionalString } from "../args.mjs";
import { pad, short } from "../print.mjs";

const HELP = `spacecoord verify — run deterministic evidence verification
(POST /api/v1/artifact-versions/{versionId}/verification-runs)

Usage:
  spacecoord verify --version <versionId>

Prints per-criterion outcomes (QUOTE_FOUND, PAGE_OUT_OF_RANGE, …), pass/fail counts and
the evidence-completeness measurement (required criteria with valid mapped evidence ÷
total required). Result is passed | failed | inconclusive | error.

Verification is structural: a valid quote anchor proves the quote occurs on the cited
page — not that the source is true or the interpretation right. Acceptance is separate
(spacecoord accept) and human-owned. Exit code is 0 whenever the check set ran; read
data.verification_run.result (or the human output) for the outcome.`;

/**
 * Human-rendering of a verification response. Exported for tests.
 * @param {Record<string, unknown>} data response body.data
 * @returns {string[]}
 */
export function formatVerification(data) {
  const run = data.verification_run ?? {};
  const findings = Array.isArray(data.findings) ? data.findings : (run.findings ?? []);
  const lines = [
    `verification ${run.id ?? "?"} result=${data.result ?? run.result ?? "?"} ` +
      `(check_set ${run.check_set_id ?? "?"} rev ${run.check_set_revision ?? "?"})`,
  ];

  let candidates = 0;
  let passed = 0;
  for (const finding of findings) {
    if (finding && typeof finding === "object" && finding.metric === "evidence_completeness") {
      lines.push(
        `${pad("completeness")}${finding.numerator}/${finding.denominator} required criteria covered ` +
          `(value ${finding.value ?? "—"}, ${finding.sample_size} evidence rows)`,
      );
      continue;
    }
    if (finding && typeof finding === "object" && typeof finding.criterion_id === "string") {
      candidates += 1;
      if (finding.valid) {
        passed += 1;
        lines.push(`  criterion ${finding.criterion_id}: PASS`);
      } else {
        const failedChecks = Array.isArray(finding.failed_checks) ? finding.failed_checks : [];
        lines.push(`  criterion ${finding.criterion_id}: FAIL — ${failedChecks.join(", ") || "unknown"}`);
      }
      continue;
    }
    if (finding && typeof finding === "object" && typeof finding.code === "string") {
      lines.push(`  note: ${finding.code} — ${short(finding.message, 120)}`);
    }
  }
  if (candidates > 0) {
    lines.splice(1, 0, `${pad("candidates")}${candidates} (${passed} valid, ${candidates - passed} failed)`);
  }
  lines.push(`${pad("sets acceptance")}no — ${short(data.note ?? run.note ?? "acceptance is a separate human decision", 110)}`);
  return lines;
}

export default {
  flags: { version: { value: true } },
  maxPositionals: 1,
  help: HELP,
  async run(ctx, { flags, positionals }) {
    const versionId = positionals[0] ?? optionalString(flags, "version");
    if (!versionId) throw new UsageError("--version <versionId> is required");
    assertUuid(versionId, "--version (versionId)");

    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/artifact-versions/${versionId}/verification-runs`,
      body: {},
      idempotent: true,
    });
    const data = result.body?.data ?? result.body ?? {};
    ctx.human(formatVerification(data));
    ctx.emitResponse(result);
  },
};
