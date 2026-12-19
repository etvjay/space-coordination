/**
 * spacecoord accept — record the human acceptance decision.
 *
 * POST /api/v1/artifact-versions/{versionId}/acceptance with body
 * { decision: accepted|revision_requested|rejected, reason (required, 1-4000),
 *   verification_run_id? }. Server rules: reviewer must be a human principal (agents are
 * rejected 403 ACCEPTANCE_REVIEWER_NOT_HUMAN) and the version must be submitted or
 * under_review (409 ARTIFACT_VERSION_STATE_INVALID otherwise).
 *
 * Client-side guard (mirrors scripts/drive-live-chain.ts): the CLI REFUSES to record
 * decision=accepted when the goal's Space View shows the latest deterministic
 * verification on that version failed — acceptance is a judgement on verified work, never
 * a way to wave a failed check set through. Pass --goal to enable the guard (public read).
 * revision_requested / rejected after a failed verification is legitimate and always allowed.
 */

import { DomainError, UsageError } from "../errors.mjs";
import { assertUuid, optionalString, requiredString } from "../args.mjs";
import { pad, short } from "../print.mjs";

const DECISIONS = ["accepted", "revision_requested", "rejected"];

const HELP = `spacecoord accept — record a human acceptance decision
(POST /api/v1/artifact-versions/{versionId}/acceptance)

Usage:
  spacecoord accept --version <versionId> --decision <d> --reason "text" \\
      [--verification-run-id <id>] [--goal <goalId>]

Decisions: accepted | revision_requested | rejected
--reason is REQUIRED (1-4000 chars) — an acceptance without a stated reason is not an
auditable decision. --verification-run-id ties the decision to the exact check run.

Client-side guard: with --goal, the CLI refuses decision=accepted when the goal's Space
View shows the latest verification on this version FAILED (error VERIFICATION_FAILED).
Acceptance is a judgement on verified work. revision_requested/rejected remain available.
The server separately requires the version to be submitted/under_review and the reviewer
to be a human principal (agents can never accept).`;

export default {
  flags: {
    version: { value: true },
    decision: { value: true },
    reason: { value: true },
    "verification-run-id": { value: true },
    goal: { value: true },
  },
  maxPositionals: 1,
  help: HELP,
  async run(ctx, { flags, positionals }) {
    const versionId = positionals[0] ?? optionalString(flags, "version");
    if (!versionId) throw new UsageError("--version <versionId> is required");
    assertUuid(versionId, "--version (versionId)");

    const decision = optionalString(flags, "decision");
    if (!decision) throw new UsageError("--decision is required: accepted | revision_requested | rejected");
    if (!DECISIONS.includes(decision)) {
      throw new UsageError(`invalid decision "${decision}" — allowed: ${DECISIONS.join(" | ")}`);
    }
    const reason = requiredString(flags, "reason", "acceptance without a reason is not auditable");
    if (reason.length > 4000) throw new UsageError("--reason must be at most 4000 chars");
    const verificationRunId = optionalString(flags, "verification-run-id");
    if (verificationRunId !== undefined) assertUuid(verificationRunId, "--verification-run-id");
    const goalId = optionalString(flags, "goal");
    if (goalId !== undefined) assertUuid(goalId, "--goal (goalId)");

    if (decision === "accepted" && goalId !== undefined) {
      const { body } = await ctx.client.request({
        path: `/api/v1/goals/${goalId}/space-view`,
        auth: false,
      });
      const executions = Array.isArray(body?.agent_activity?.executions)
        ? body.agent_activity.executions
        : [];
      const match = executions.find((entry) => entry.artifact_version_id === versionId);
      if (match && match.verification_result === "failed") {
        throw new DomainError(
          "VERIFICATION_FAILED",
          "refusing to accept: the latest deterministic verification on this version failed — " +
            "record a revision_requested decision or verify a new version",
          { artifact_version_id: versionId, verification_result: match.verification_result },
        );
      }
      if (!match) {
        ctx.progress(
          "note: this version is not in the goal's recent activity feed (capped at 20); guard skipped",
        );
      } else if (match.verification_result == null) {
        ctx.progress(
          "note: no verification result recorded for this version; proceeding — the server only " +
            "requires the version to be submitted",
        );
      }
    }

    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/artifact-versions/${versionId}/acceptance`,
      body: {
        decision,
        reason,
        ...(verificationRunId !== undefined ? { verification_run_id: verificationRunId } : {}),
      },
      idempotent: true,
    });
    const data = result.body?.data ?? {};
    const acceptance = data.acceptance_decision ?? {};
    const reviewer = data.reviewer ?? {};
    ctx.human([
      `acceptance ${acceptance.id ?? "?"}: ${acceptance.decision ?? decision}`,
      `${pad("version")}${versionId} → status=${data.artifact_version?.status ?? "?"}`,
      `${pad("reviewer")}${reviewer.principal_type ?? "human"} ${reviewer.principal_id ?? "?"}`,
      `${pad("reason")}${short(acceptance.reason ?? reason, 120)}`,
      ...(result.body?.event ? [`${pad("event")}seq ${result.body.event.event_seq}`] : []),
    ]);
    ctx.emitResponse(result);
  },
};
