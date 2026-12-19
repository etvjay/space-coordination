/**
 * spacecoord demo — one-command end-to-end smoke of the real chain.
 *
 * Mirrors scripts/drive-live-chain.ts, seed-aware: it discovers the staged demo task
 * (title "Live demo — run the agent", DEMO_RUN_TASK_TITLE in lib/store/types.ts) through
 * the goal's PUBLIC Space View projection, then drives the full chain:
 *
 *   agent execution (one real Fireworks Nexus Auto call, model "auto")
 *     → submit the draft version
 *     → deterministic verification (page-anchored evidence checks)
 *     → human acceptance (explicit reason; ONLY when verification passed)
 *     → decision dossier assembly + read-back
 *
 * With a session (auth login) it uses the authenticated routes. With NO session it falls
 * back to the public budget-capped POST /api/v1/goals/{goalId}/demo-run — that action
 * executes, submits and verifies but NEVER accepts (acceptance is human-only), so the
 * chain stops after verification and says so.
 *
 * Idempotency: every step's key derives from --run-id (default: a UTC timestamp), so
 * re-running the SAME --run-id replays the recorded commands (no second provider spend)
 * while a fresh run id drives a new chain.
 */

import { DomainError, UsageError } from "../errors.mjs";
import { assertUuid, optionalString } from "../args.mjs";
import { pad, short, usd } from "../print.mjs";

const DEMO_TASK_TITLE = "Live demo — run the agent";

const DEFAULT_REASON =
  "Demo chain acceptance: deterministic verification passed with page-anchored evidence " +
  "from the fictional packet (recorded by `spacecoord demo`).";

const HELP = `spacecoord demo — drive the full chain on the staged demo task

Usage:
  spacecoord demo --goal <goalId> [--run-id <id>] [--reason "acceptance text"] [--no-accept]

Steps (seed-aware; the demo task is found by its marker title in the goal's Space View):
  1. execution → 2. submit → 3. deterministic verification → 4. acceptance (explicit
  reason, only when verification passed) → 5. dossier assembly + export summary.

With a session: authenticated routes, exactly like scripts/drive-live-chain.ts.
Without a session: the public budget-capped demo-run action (execute + submit + verify,
NEVER accept — acceptance is human-only), then the dossier read if one exists.

--run-id namespaces the idempotency keys (default demo-<UTC timestamp>): re-running the
same --run-id replays the recorded chain without a second Fireworks call. Acceptance is
skipped with --no-accept. Exit 1 (VERIFICATION_NOT_PASSED) when verification fails —
acceptance is never recorded on unverified work; inspect with "spacecoord verify".`;

function normalizeTitle(title) {
  return String(title ?? "")
    .toLowerCase()
    .replace(/[—–]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export default {
  flags: { goal: { value: true }, "run-id": { value: true }, reason: { value: true }, "no-accept": {} },
  help: HELP,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    let runId = optionalString(flags, "run-id");
    if (runId === undefined) {
      const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 12); // yyyymmddhhmm
      runId = `demo-${stamp}`;
    }
    if (!/^[\x21-\x7e]{1,64}$/.test(runId)) {
      throw new UsageError("--run-id must be 1-64 visible ASCII characters (it prefixes idempotency keys)");
    }
    if (runId.length + ":verification".length > 128) {
      throw new UsageError("--run-id is too long for derived idempotency keys (max ~115 chars)");
    }
    const key = (step) => `${runId}:${step}`;

    // 0. The chain needs live mode (mock mode has no Fireworks client and no live store).
    const health = await ctx.client.request({ path: "/api/health", auth: false });
    const mode = health.body?.mode ?? "unknown";
    if (mode !== "live") {
      throw new DomainError(
        "NOT_LIVE_MODE",
        `the deployment at ${ctx.config.url} is in "${mode}" mode — the demo chain needs live mode (Fireworks Nexus Auto + Postgres store)`,
        { mode },
      );
    }

    // 1. Find the staged demo task through the public Space View (seed-aware).
    const view = await ctx.client.request({ path: `/api/v1/goals/${goalId}/space-view`, auth: false });
    const tasks = Array.isArray(view.body?.topology?.tasks) ? view.body.topology.tasks : [];
    const demoTask = tasks.find((entry) => normalizeTitle(entry.title) === normalizeTitle(DEMO_TASK_TITLE));
    if (!demoTask) {
      throw new DomainError(
        "DEMO_RUN_TASK_NOT_FOUND",
        `no task titled "${DEMO_TASK_TITLE}" is staged on this goal — run scripts/seed-demo-live.ts against the live database first`,
        { goal_id: goalId, expected_title: DEMO_TASK_TITLE },
      );
    }
    ctx.progress(
      `demo task ${demoTask.id} (status=${demoTask.status}) in space ${demoTask.source_space_id}`,
    );

    const hasSession = Boolean(ctx.client.token);
    let execution;
    let version;
    let verificationRun;
    let verificationResult;
    let acceptance = null;
    let acceptanceNote = null;
    let dossier = null;

    if (hasSession) {
      // ---- Authenticated chain (mirrors scripts/drive-live-chain.ts) ----
      const execResult = await ctx.client.request({
        method: "POST",
        path: `/api/v1/goals/${goalId}/source-spaces/${demoTask.source_space_id}/tasks/${demoTask.id}/executions`,
        body: {},
        idempotent: true,
        key: key("execution"),
      });
      const execData = execResult.body?.data ?? {};
      execution = execData.execution ?? {};
      if (execData.artifact_version === null || execData.artifact_version === undefined) {
        const failure = execData.error ?? {};
        throw new DomainError(
          "EXECUTION_FAILED",
          `execution ${execution.id ?? "?"} failed (${failure.code ?? "UNKNOWN"}): ${failure.message ?? "?"}`,
          { execution_id: execution.id ?? null, provider_error: failure },
        );
      }
      version = execData.artifact_version;
      ctx.progress(
        `execution ${execution.id} ${execution.status} — served ${execution.model}, ` +
          `${usd(execution.cost_usd)}, ${execution.duration_ms ?? "?"}ms`,
      );

      await ctx.client.request({
        method: "POST",
        path: `/api/v1/artifact-versions/${version.id}/submit`,
        body: {},
        idempotent: true,
        key: key("submit"),
      });
      ctx.progress(`version ${version.id} submitted`);

      const verifyResult = await ctx.client.request({
        method: "POST",
        path: `/api/v1/artifact-versions/${version.id}/verification-runs`,
        body: {},
        idempotent: true,
        key: key("verification"),
      });
      verificationRun = verifyResult.body?.data?.verification_run ?? {};
      verificationResult = verifyResult.body?.data?.result ?? verificationRun.result ?? null;
      ctx.progress(`verification ${verificationRun.id ?? "?"} result=${verificationResult}`);

      if (verificationResult !== "passed") {
        throw new DomainError(
          "VERIFICATION_NOT_PASSED",
          `deterministic verification result was "${verificationResult}" — acceptance NOT recorded. ` +
            `Inspect the findings (spacecoord verify --version ${version.id}) and re-run with a fresh --run-id`,
          { verification_run_id: verificationRun.id ?? null, result: verificationResult },
        );
      }

      if (!flags["no-accept"]) {
        const reason = optionalString(flags, "reason") ?? DEFAULT_REASON;
        const acceptResult = await ctx.client.request({
          method: "POST",
          path: `/api/v1/artifact-versions/${version.id}/acceptance`,
          body: { decision: "accepted", reason, verification_run_id: verificationRun.id },
          idempotent: true,
          key: key("acceptance"),
        });
        acceptance = acceptResult.body?.data?.acceptance_decision ?? {};
        ctx.progress(`acceptance ${acceptance.id ?? "?"} decision=${acceptance.decision ?? "accepted"}`);
      } else {
        acceptanceNote = "skipped (--no-accept)";
        ctx.progress("acceptance skipped (--no-accept)");
      }

      const assemble = await ctx.client.request({
        method: "POST",
        path: `/api/v1/goals/${goalId}/dossier`,
        body: {},
        idempotent: true,
        key: key("dossier"),
      });
      const readBack = await ctx.client.request({
        path: `/api/v1/goals/${goalId}/dossier`,
        auth: false,
      });
      dossier = readBack.body?.data ?? assemble.body?.data ?? null;
      ctx.progress(`dossier assembled: version ${dossier?.artifact_version?.id ?? "?"}`);
    } else {
      // ---- Public, budget-capped demo action (never accepts) ----
      ctx.progress(
        "no session — using the public budget-capped demo-run action (execute + submit + verify; NEVER accepts)",
      );
      const demoResult = await ctx.client.request({
        method: "POST",
        path: `/api/v1/goals/${goalId}/demo-run`,
        body: {},
        idempotent: true,
        key: key("public"),
      });
      const demoData = demoResult.body?.data ?? {};
      execution = demoData.execution ?? {};
      version = demoData.artifact_version ?? null;
      verificationRun = demoData.verification_run ?? {};
      verificationResult = demoData.verification_result ?? verificationRun.result ?? null;
      ctx.progress(
        `execution ${execution.id} ${execution.status} — served ${execution.model}, ` +
          `${usd(execution.cost_usd)}, ${execution.duration_ms ?? "?"}ms`,
      );
      ctx.progress(`verification ${verificationRun.id ?? "?"} result=${verificationResult}`);
      acceptanceNote =
        "skipped — acceptance is human-only and needs a session (spacecoord auth login, then spacecoord accept)";

      try {
        const readBack = await ctx.client.request({
          path: `/api/v1/goals/${goalId}/dossier`,
          auth: false,
        });
        dossier = readBack.body?.data ?? null;
        ctx.progress(`existing dossier read back: version ${dossier?.artifact_version?.id ?? "?"}`);
      } catch (error) {
        if (error instanceof DomainError && error.code === "DOSSIER_NOT_FOUND") {
          ctx.progress("no dossier assembled yet (assembly needs a session)");
        } else {
          throw error;
        }
      }
    }

    const criteria = Array.isArray(dossier?.content?.criteria) ? dossier.content.criteria : [];
    const supported = criteria.filter((c) => c.state === "supported").length;

    ctx.human([
      `demo chain complete (run ${runId}, goal ${goalId})`,
      `${pad("task")}${demoTask.id} (${short(demoTask.title, 60)})`,
      `${pad("execution")}${execution.id ?? "?"} ${execution.status ?? "?"} — served ${execution.model ?? "?"}, ` +
        `${usd(execution.cost_usd)}, ${execution.duration_ms ?? "?"}ms`,
      `${pad("version")}${version?.id ?? "?"} (${version?.status ?? "?"})`,
      `${pad("verification")}${verificationRun.id ?? "?"} ${verificationResult ?? "?"}`,
      `${pad("acceptance")}${acceptance ? `${acceptance.id} ${acceptance.decision}` : (acceptanceNote ?? "not recorded")}`,
      ...(dossier
        ? [
            `${pad("dossier")}${dossier.artifact_version?.id ?? "?"} — ` +
              `${supported}/${criteria.length} criteria supported`,
          ]
        : [`${pad("dossier")}none assembled (assembly needs a session)`]),
      ...(acceptanceNote && acceptance ? [`${pad("note")}${acceptanceNote}`] : []),
    ]);
    ctx.emit({
      goal_id: goalId,
      run_id: runId,
      task_id: demoTask.id,
      execution: {
        id: execution.id ?? null,
        status: execution.status ?? null,
        served_model: execution.model ?? null,
        cost_usd: execution.cost_usd ?? null,
        duration_ms: execution.duration_ms ?? null,
      },
      artifact_version: version
        ? { id: version.id ?? null, status: version.status ?? null }
        : null,
      verification_run: verificationRun.id
        ? { id: verificationRun.id, result: verificationResult }
        : null,
      acceptance: acceptance ? { id: acceptance.id ?? null, decision: acceptance.decision ?? null } : null,
      acceptance_note: acceptanceNote,
      dossier: dossier
        ? {
            artifact_id: dossier.artifact?.id ?? null,
            artifact_version_id: dossier.artifact_version?.id ?? null,
            criteria_supported: supported,
            criteria_total: criteria.length,
          }
        : null,
    });
  },
};
