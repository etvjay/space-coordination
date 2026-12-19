/**
 * spacecoord task — task creation, inspection and the task state machine.
 *
 * Real routes: POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks (strict
 * body: title, description?, assignee_principal_id?, mandate_id?, acceptance_criteria?,
 * priority?, due_at?) and POST /api/v1/tasks/{taskId}/transition (status + note?).
 *
 * The server schema has no depends_on field: dependencies are separate commands
 * (POST /api/v1/goals/{goalId}/dependencies). The CLI accepts depends_on[] in the task
 * file and issues one required task-dependency per entry after creating the task, with
 * idempotency keys derived from --key so a retry replays the whole set.
 *
 * There is no GET task-by-id route; `task show` reads the goal's public Space View
 * projection and picks the task out of topology.tasks, so --goal is required.
 */

import { DomainError, UsageError } from "../errors.mjs";
import { assertUuid, isUuid, optionalString } from "../args.mjs";
import { readJsonFile } from "../files.mjs";
import { pad, short } from "../print.mjs";

export const TASK_STATUSES = ["ready", "in_progress", "blocked", "submitted", "completed", "canceled"];

const HELP_CREATE = `spacecoord task create — create a task
(POST /api/v1/goals/{goalId}/source-spaces/{sourceSpaceId}/tasks)

Usage:
  spacecoord task create --goal <goalId> --space <sourceSpaceId> --file task.json

task.json (strict server schema, unknown fields → 422):
  title                 1-200 chars (required)
  description           ≤10000 chars
  mandate_id            UUID — required for agent executions to run on this task
  acceptance_criteria   [{id, title, mandatory}] ≤100
  priority              low | normal | high | urgent
  due_at                ISO-8601 with offset
  assignee_principal_id UUID or null

CLI convenience: an extra "depends_on": ["<taskId>", ...] array is NOT part of the server
schema; the CLI removes it from the task body and records one required dependency per id
via POST /api/v1/goals/{goalId}/dependencies (idempotency keys derive from --key).`;

const HELP_SHOW = `spacecoord task show — read a task (via the goal's Space View)

Usage:
  spacecoord task show --id <taskId> --goal <goalId>

The API exposes no task-by-id read. Tasks are part of the Space View projection
(GET /api/v1/goals/{goalId}/space-view, public read); this command picks the task out of
topology.tasks, so --goal is required.`;

const HELP_TRANSITION = `spacecoord task transition — move a task through its state machine
(POST /api/v1/tasks/{taskId}/transition)

Usage:
  spacecoord task transition --id <taskId> --to <status> [--note "why"]

Statuses: ready | in_progress | blocked | submitted | completed | canceled
Edges (doc 02 §6): draft→ready, ready→in_progress, in_progress→submitted|blocked|canceled,
blocked→ready, submitted→completed (requires an accepted artifact version).

Domain errors (exit 1): TASK_TRANSITION_INVALID (illegal edge), TASK_STILL_BLOCKED (a
required dependency is still pending/failed), TASK_NOT_COMPLETABLE (no accepted artifact
version to complete against).`;

export const create = {
  flags: { goal: { value: true }, space: { value: true }, file: { value: true } },
  help: HELP_CREATE,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const spaceId = assertUuid(optionalString(flags, "space") ?? "", "--space (sourceSpaceId)");
    if (!flags.file) throw new UsageError("--file task.json is required");
    const rawBody = readJsonFile(flags.file, "--file");
    if (rawBody === null || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      throw new UsageError("--file must contain a JSON object");
    }
    const body = { ...rawBody };
    if (typeof body.title !== "string" || body.title.trim() === "") {
      throw new UsageError('task.json must include a non-empty "title"');
    }

    // depends_on is a CLI convenience, not part of the strict server schema.
    let dependsOn = [];
    if (body.depends_on !== undefined) {
      if (!Array.isArray(body.depends_on) || body.depends_on.some((id) => !isUuid(id))) {
        throw new UsageError('depends_on must be an array of task UUIDs');
      }
      dependsOn = body.depends_on;
      delete body.depends_on;
    }

    const taskResult = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/source-spaces/${spaceId}/tasks`,
      body,
      idempotent: true,
    });
    const task = taskResult.body?.data ?? {};

    const dependencyBodies = [];
    const baseKey = ctx.config.idempotencyKey;
    for (const [index, prerequisiteId] of dependsOn.entries()) {
      const derivedKey =
        baseKey && `${baseKey}:dep:${index}`.length <= 128 ? `${baseKey}:dep:${index}` : undefined;
      const depResult = await ctx.client.request({
        method: "POST",
        path: `/api/v1/goals/${goalId}/dependencies`,
        body: {
          dependent_task_id: task.id,
          prerequisite_type: "task",
          prerequisite_id: prerequisiteId,
          dependency_kind: "required",
        },
        idempotent: true,
        ...(derivedKey ? { key: derivedKey } : {}),
      });
      dependencyBodies.push(depResult.body);
    }

    ctx.human([
      `task ${task.id} created in space ${spaceId} (status=${task.status}, priority=${task.priority ?? "normal"})`,
      `${pad("title")}${short(task.title, 90)}`,
      `${pad("mandate")}${task.mandate_id ?? "—"}`,
      `${pad("criteria")}${task.acceptance_criteria?.length ?? 0}`,
      ...(taskResult.body?.event ? [`${pad("event")}seq ${taskResult.body.event.event_seq}`] : []),
      ...(dependsOn.length > 0
        ? [`${pad("dependencies")}${dependsOn.length} required (on task ids ${short(dependsOn.join(", "), 70)})`]
        : []),
    ]);
    ctx.emit(
      { task: taskResult.body, dependencies: dependencyBodies },
      taskResult.replayed ? { replayed: true } : {},
    );
  },
};

export const show = {
  flags: { id: { value: true }, goal: { value: true } },
  help: HELP_SHOW,
  async run(ctx, { flags }) {
    const taskId = assertUuid(optionalString(flags, "id") ?? "", "--id (taskId)");
    const goalId = optionalString(flags, "goal");
    if (!goalId) {
      throw new UsageError(
        "--goal is required: the API has no task-by-id read; tasks are read from the goal's " +
          "Space View projection (public)",
      );
    }
    assertUuid(goalId, "--goal (goalId)");

    const { body } = await ctx.client.request({ path: `/api/v1/goals/${goalId}/space-view`, auth: false });
    const tasks = Array.isArray(body?.topology?.tasks) ? body.topology.tasks : [];
    const task = tasks.find((entry) => entry.id === taskId);
    if (!task) {
      throw new DomainError(
        "TASK_NOT_FOUND",
        `task ${taskId} is not present in goal ${goalId}'s Space View (not visible or does not exist)`,
        { task_id: taskId, goal_id: goalId },
      );
    }
    ctx.human([
      `task ${taskId} — ${short(task.title, 90)}`,
      `${pad("status")}${task.status}`,
      `${pad("priority")}${task.priority ?? "—"}`,
      `${pad("space")}${task.source_space_id}`,
      `${pad("mandate")}${task.mandate_id ?? "—"}`,
      `${pad("description")}${short(task.description, 120)}`,
      `${pad("updated")}${task.updated_at ?? "?"}`,
    ]);
    ctx.emit({ task });
  },
};

export const transition = {
  flags: { id: { value: true }, to: { value: true }, note: { value: true } },
  maxPositionals: 1,
  help: HELP_TRANSITION,
  async run(ctx, { flags, positionals }) {
    const taskId = positionals[0] ?? optionalString(flags, "id");
    if (!taskId) throw new UsageError("task id required: --id <taskId>");
    assertUuid(taskId, "taskId");
    const status = optionalString(flags, "to");
    if (!status) throw new UsageError("--to <status> is required (see spacecoord task transition --help)");
    if (!TASK_STATUSES.includes(status)) {
      throw new UsageError(
        `invalid status "${status}" — allowed: ${TASK_STATUSES.join(" | ")}`,
      );
    }
    const note = optionalString(flags, "note");
    if (note !== undefined && (note.length < 1 || note.length > 2000)) {
      throw new UsageError("--note must be 1-2000 chars");
    }

    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/tasks/${taskId}/transition`,
      body: { status, ...(note !== undefined ? { note } : {}) },
      idempotent: true,
    });
    const task = result.body?.data ?? {};
    ctx.human([
      `task ${taskId} → ${task.status ?? status}`,
      ...(note ? [`${pad("note")}${short(note, 110)}`] : []),
      ...(result.body?.event ? [`${pad("event")}seq ${result.body.event.event_seq}`] : []),
    ]);
    ctx.emitResponse(result);
  },
};
