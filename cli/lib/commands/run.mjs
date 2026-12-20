/**
 * spacecoord run — agent executions on Fireworks Nexus Auto.
 *
 * POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks/{taskId}/executions
 * with a strict-empty body. The server runs the Fireworks call INLINE and holds the
 * request open until it completes, so one command = one durable execution record:
 *
 *   201 → data { execution, artifact_version, evidence_ids } (completed)
 *   200 → the execution record persisted status=failed with a stable error class
 *         (data.error) — the idempotency key is consumed, so a same-key retry replays
 *         the failed execution instead of spending a second provider call
 *   409/424 → domain conflict (store guards) surfaced as the server's error envelope
 *
 * The CLI surfaces the router proof (requested model is always "auto"; the SERVED model,
 * provider-reported cost and duration come back on the execution record).
 *
 * There is no GET execution-by-id route; `run show` reads the goal's public Space View
 * agent-activity feed, so --goal is required.
 */

import { DomainError, UsageError } from "../errors.mjs";
import { assertUuid, optionalString } from "../args.mjs";
import { pad, short, usd } from "../print.mjs";

const HELP_START = `spacecoord run start — run the agent on a task (one real Fireworks call)

Usage:
  spacecoord run start --task <taskId> --goal <goalId> [--space <sourceSpaceId>] [--runtime <id>]

--space is auto-discovered from the goal's Space View when omitted. --runtime picks an
adapter from \`spacecoord runtimes\` (default fireworks-nexus; an unknown id answers 422
RUNTIME_UNKNOWN, an unconfigured adapter 501 RUNTIME_NOT_CONFIGURED, and a mandate that
pins scope_json.allowed_runtimes answers 422 MANDATE_SCOPE_DENIED). The request waits for
completion (server-side budget: 60s; CLI default timeout 120s). Prints the served model,
provider-reported cost, duration, draft artifact version id and evidence anchor count.

Exit 1 with EXECUTION_FAILED when the provider/output validation fails (the failed
execution row is persisted; retry with the same --key to replay, a new key to re-run).`;

const HELP_SHOW = `spacecoord run show — read an execution (via the goal's Space View activity feed)

Usage:
  spacecoord run show --id <executionId> --goal <goalId>

The API exposes no execution-by-id read. Executions appear in the Space View projection's
agent_activity feed (public read): served model, cost, duration, draft version and the
latest deterministic verification result.`;

async function findTaskInSpaceView(ctx, goalId, taskId) {
  const { body } = await ctx.client.request({ path: `/api/v1/goals/${goalId}/space-view`, auth: false });
  const tasks = Array.isArray(body?.topology?.tasks) ? body.topology.tasks : [];
  const task = tasks.find((entry) => entry.id === taskId);
  if (!task) {
    throw new DomainError(
      "TASK_NOT_FOUND",
      `task ${taskId} is not present in goal ${goalId}'s Space View`,
      { task_id: taskId, goal_id: goalId },
    );
  }
  return task;
}

export const start = {
  flags: { task: { value: true }, goal: { value: true }, space: { value: true }, runtime: { value: true } },
  help: HELP_START,
  async run(ctx, { flags }) {
    const taskId = assertUuid(optionalString(flags, "task") ?? "", "--task (taskId)");
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    let spaceId = optionalString(flags, "space");
    if (spaceId === undefined) {
      ctx.progress("resolving the task's Source Space from the Space View…");
      const task = await findTaskInSpaceView(ctx, goalId, taskId);
      spaceId = task.source_space_id;
      ctx.progress(`task ${taskId} lives in space ${spaceId}`);
    } else {
      assertUuid(spaceId, "--space (sourceSpaceId)");
    }

    ctx.progress(
      "requesting execution — the server runs the Fireworks call inline and returns when it completes…",
    );
    const runtimeId = optionalString(flags, "runtime");
    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/source-spaces/${spaceId}/tasks/${taskId}/executions`,
      body: runtimeId === undefined ? {} : { runtime_id: runtimeId },
      idempotent: true,
    });

    const data = result.body?.data ?? {};
    const execution = data.execution ?? {};
    if (data.artifact_version === null || data.artifact_version === undefined) {
      const failure = data.error ?? {};
      throw new DomainError(
        "EXECUTION_FAILED",
        `execution ${execution.id ?? "?"} failed (${failure.code ?? "UNKNOWN"}): ` +
          `${failure.message ?? "no error detail"}`,
        {
          execution_id: execution.id ?? null,
          status: execution.status ?? null,
          served_model: execution.model ?? null,
          provider_error: failure,
        },
        result.status,
      );
    }

    const version = data.artifact_version ?? {};
    ctx.human([
      `execution ${execution.id} ${execution.status} on task ${taskId}`,
      `${pad("served model")}${execution.model ?? "?"} (requested: auto — the Nexus router picks per call)`,
      `${pad("cost")}${usd(execution.cost_usd)}`,
      `${pad("duration")}${execution.duration_ms ?? "?"} ms`,
      `${pad("provider")}${execution.provider ?? "fireworks"} · runtime ${execution.runtime_id ?? "?"} (mode=${execution.execution_mode ?? "?"})`,
      `${pad("draft version")}${version.id} (v${version.version_number ?? "?"}, status=${version.status ?? "?"})`,
      `${pad("evidence")}${Array.isArray(data.evidence_ids) ? data.evidence_ids.length : "?"} anchors`,
      `${pad("request_id")}${result.body?.request_id ?? result.requestId}`,
    ]);
    ctx.emitResponse(result);
  },
};

export const show = {
  flags: { id: { value: true }, goal: { value: true } },
  help: HELP_SHOW,
  async run(ctx, { flags }) {
    const executionId = assertUuid(optionalString(flags, "id") ?? "", "--id (executionId)");
    const goalId = optionalString(flags, "goal");
    if (!goalId) {
      throw new UsageError(
        "--goal is required: the API has no execution-by-id read; executions are read from " +
          "the goal's Space View activity feed (public)",
      );
    }
    assertUuid(goalId, "--goal (goalId)");

    const { body } = await ctx.client.request({ path: `/api/v1/goals/${goalId}/space-view`, auth: false });
    const executions = Array.isArray(body?.agent_activity?.executions)
      ? body.agent_activity.executions
      : [];
    const execution = executions.find((entry) => entry.id === executionId);
    if (!execution) {
      throw new DomainError(
        "EXECUTION_NOT_FOUND",
        `execution ${executionId} is not in goal ${goalId}'s activity feed (capped at the 20 most recent)`,
        { execution_id: executionId, goal_id: goalId },
      );
    }
    ctx.human([
      `execution ${executionId} — ${execution.status}`,
      `${pad("task")}${short(execution.task_title, 70)} (${execution.task_id})`,
      `${pad("model")}served ${execution.model ?? "?"}, requested ${execution.requested_model ?? "auto"}`,
      `${pad("cost / duration")}${usd(execution.cost_usd)} / ${execution.duration_ms ?? "?"} ms`,
      `${pad("draft version")}${execution.artifact_version_id ?? "—"}`,
      `${pad("evidence")}${execution.evidence_count ?? "?"} anchors`,
      `${pad("verification")}${execution.verification_result ?? "none recorded"}`,
      `${pad("created")}${execution.created_at ?? "?"}`,
    ]);
    ctx.emit({ execution });
  },
};
