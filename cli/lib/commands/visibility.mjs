/**
 * spacecoord runtimes | performance | assess — visibility into how agents and humans
 * performed, which runtimes exist, and the advisory support assessment.
 *
 *   spacecoord runtimes
 *     GET /api/v1/runtimes (public, secret-free): every execution runtime adapter, whether
 *     it is configured in this deployment, and which one is the default.
 *
 *   spacecoord performance --goal <goalId>
 *     GET /api/v1/goals/{goalId}/performance (public): per-agent and per-human rows computed
 *     from stored rows only. Rates are null when no finished item exists — never zero for
 *     missing data; cost is the provider-reported cost_usd, never recomputed from tokens.
 *
 *   spacecoord assess --version <versionId>
 *     POST /api/v1/artifact-versions/{versionId}/support-assessments (strict-empty body):
 *     asks the configured runtime whether each quoted passage supports its criterion and
 *     records the verdicts as ADVISORY. It writes to advisory_assessments, never to
 *     verification_runs, never changes the deterministic verification result, and never
 *     sets acceptance.
 */

import { assertUuid, optionalString } from "../args.mjs";
import { UsageError } from "../errors.mjs";
import { pad, short, usd } from "../print.mjs";

const HELP_RUNTIMES = `spacecoord runtimes — list execution runtime adapters
(GET /api/v1/runtimes, public, no secrets)

Usage:
  spacecoord runtimes

Prints each adapter id, provider, label, requested model, whether it is configured in this
deployment and whether it is the default. An adapter that is listed but not configured
answers 501 RUNTIME_NOT_CONFIGURED when an execution asks for it — the API never silently
falls back to another runtime.`;

const HELP_PERFORMANCE = `spacecoord performance — how agents and humans performed on a goal
(GET /api/v1/goals/{goalId}/performance, public)

Usage:
  spacecoord performance --goal <goalId>

Per agent: scope (Source Spaces, mandates), executions (total/completed/failed, success
rate, average duration, provider-reported cost, tokens, models and runtimes served),
artifacts (versions produced, accepted, acceptance rate) and evidence anchors recorded.
Per human: roles with scope, commands by type, acceptance decisions and dossier work.

Rates are ratios over their stated denominator and are null when nothing finished yet —
never zero for missing data. An acceptance rate is a record of human decisions, not a
quality score.`;

const HELP_ASSESS = `spacecoord assess — advisory support assessment of evidence anchors
(POST /api/v1/artifact-versions/{versionId}/support-assessments)

Usage:
  spacecoord assess --version <versionId>

Asks the configured runtime, for each evidence anchor, whether the quoted passage supports
the criterion it is attached to (supports | partial | contradicts | unclear) with a short
rationale. The verdicts are recorded as ADVISORY: they never change the deterministic
verification result and never set acceptance. Exit 0 when the assessment was recorded;
the summary is mixed | supported | unsupported | unclear | no_evidence.`;

export const runtimes = {
  flags: {},
  help: HELP_RUNTIMES,
  async run(ctx) {
    const result = await ctx.client.request({ path: "/api/v1/runtimes", auth: false });
    const data = result.body ?? {};
    const list = Array.isArray(data.runtimes) ? data.runtimes : [];
    const lines = [`default runtime: ${data.default_runtime ?? "?"}`];
    for (const runtime of list) {
      lines.push(
        `${pad(runtime.id)}${runtime.provider ?? "?"} · ${runtime.label ?? "?"} · model ${
          runtime.model ?? "?"
        } · ${runtime.configured === false ? "not configured" : runtime.configured ? "configured" : "?"}${
          runtime.is_default ? " · default" : ""
        }${runtime.note ? ` — ${short(runtime.note, 100)}` : ""}`,
      );
    }
    ctx.human(lines);
    ctx.emitResponse(result);
  },
};

export const performance = {
  flags: { goal: { value: true } },
  help: HELP_PERFORMANCE,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const result = await ctx.client.request({
      path: `/api/v1/goals/${goalId}/performance`,
      auth: false,
    });
    const data = result.body ?? {};
    const agents = Array.isArray(data.agents) ? data.agents : [];
    const humans = Array.isArray(data.humans) ? data.humans : [];
    const lines = [
      `performance for goal ${goalId} (backend=${data.backend ?? "?"}, simulated=${
        data.simulated === true ? "true" : "false"
      })`,
    ];
    if (agents.length === 0) lines.push("  agents: none recorded");
    for (const agent of agents) {
      const exec = agent.executions ?? {};
      const artifacts = agent.artifacts ?? {};
      const rate = (value) => (value === null || value === undefined ? "n/a" : String(value));
      lines.push(
        `  agent ${agent.display_name ?? agent.principal_id} · spaces ${
          (agent.scope?.source_space_names ?? []).join(", ") || "none"
        } · mandates ${agent.scope?.mandates_active ?? 0}/${agent.scope?.mandates_total ?? 0} active`,
      );
      lines.push(
        `    executions ${exec.completed ?? 0}/${exec.total ?? 0} completed (failed ${
          exec.failed ?? 0
        }) · success_rate ${rate(exec.success_rate)} · avg ${exec.avg_duration_ms ?? "n/a"} ms · cost ${
          exec.total_cost_usd === undefined ? "n/a" : usd(exec.total_cost_usd)
        }`,
      );
      lines.push(
        `    runtimes ${(exec.runtimes_served ?? []).join(", ") || "none"} · models ${
          (exec.models_served ?? []).join(", ") || "none"
        }`,
      );
      lines.push(
        `    artifacts ${artifacts.versions_produced ?? 0} produced · ${artifacts.accepted ?? 0} accepted · acceptance_rate ${rate(
          artifacts.acceptance_rate,
        )} · evidence anchors ${agent.evidence_anchors_recorded ?? 0}`,
      );
    }
    if (humans.length === 0) lines.push("  humans: none recorded");
    for (const human of humans) {
      const roles = Array.isArray(human.roles) ? human.roles : [];
      const commands = human.commands ?? {};
      const decisions = human.acceptance_decisions ?? {};
      lines.push(
        `  human ${human.display_name ?? human.principal_id} · roles ${
          roles.map((role) => `${role.role}${role.scope === "space" ? `(${role.source_space_name ?? role.source_space_id})` : ""}`).join(", ") || "none"
        }`,
      );
      lines.push(
        `    commands ${commands.total ?? 0} · acceptance decisions ${decisions.total ?? 0} (accepted ${
          decisions.accepted ?? 0
        }, revision_requested ${decisions.revision_requested ?? 0}, rejected ${decisions.rejected ?? 0})`,
      );
    }
    if (data.note) lines.push(`note: ${short(data.note, 220)}`);
    ctx.human(lines);
    ctx.emitResponse(result);
  },
};

export const assess = {
  flags: { version: { value: true } },
  maxPositionals: 1,
  help: HELP_ASSESS,
  async run(ctx, { flags, positionals }) {
    const versionId = positionals[0] ?? optionalString(flags, "version");
    if (!versionId) throw new UsageError("--version <versionId> is required");
    assertUuid(versionId, "--version (versionId)");
    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/artifact-versions/${versionId}/support-assessments`,
      body: {},
      idempotent: true,
    });
    const data = result.body?.data ?? {};
    const assessment = data.assessment ?? {};
    const findings = Array.isArray(assessment.findings) ? assessment.findings : [];
    const lines = [
      `advisory assessment ${assessment.id ?? "?"} on version ${versionId}`,
      `${pad("summary")}${assessment.summary ?? "?"} (${findings.length} anchor(s) assessed)`,
      `${pad("runtime")}${assessment.runtime_id ?? "?"} · model ${assessment.model ?? "?"}`,
    ];
    for (const finding of findings) {
      lines.push(
        `  [${finding.verdict}] ${finding.criterion_title ?? finding.criterion_id ?? "?"}: ${short(
          finding.rationale ?? "",
          160,
        )}`,
      );
    }
    lines.push(`note: ${short(data.note ?? "", 240)}`);
    ctx.human(lines);
    ctx.emitResponse(result);
  },
};
