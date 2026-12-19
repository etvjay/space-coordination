/**
 * spacecoord goal — Goal Spaces.
 *
 * Honest API note: the public API has NO list-all endpoint (app/api/v1/goals/route.ts is
 * POST-only). `goal list` therefore takes explicit ids (--ids csv or repeatable --goal)
 * and reads each goal through GET /api/v1/goals/{goalId} (session required). Goal ids are
 * visible in Space View URLs, dossier pages and your own records.
 */

import { UsageError } from "../errors.mjs";
import { assertUuid, isUuid, optionalString, requiredString } from "../args.mjs";
import { readJsonFile } from "../files.mjs";
import { pad, short } from "../print.mjs";

const HELP_CREATE = `spacecoord goal create — create a Goal Space (POST /api/v1/goals)

Usage:
  spacecoord goal create --title T --objective O [--constraint C ...] [--criteria-file F]
  spacecoord goal create --file goal.json

Body (strict server schema, unknown fields → 422):
  title                1-200 chars
  objective            1-10000 chars
  constraints          optional, ≤50 strings (repeatable --constraint)
  definition_of_done   1-100 criteria {id, title, mandatory} — required

--criteria-file accepts either the bare array or {"definition_of_done": [...]}.
--file accepts the full request body; flag values are merged on top of it.

Examples:
  spacecoord goal create --title "Evaluate X" --objective "..." \\
      --constraint "fictional sources only" --criteria-file goal-criteria.json
  spacecoord goal create --file goal.json --json`;

const HELP_LIST = `spacecoord goal list — read goals by id

Usage:
  spacecoord goal list --ids <uuid>,<uuid> [...]
  spacecoord goal list --goal <uuid> --goal <uuid>

The public API exposes no list-all route (POST /api/v1/goals only). Pass the ids you know:
they appear in Space View URLs (/view/<goalId>), dossier pages and CLI output. Each goal is
read with GET /api/v1/goals/{goalId}, which requires a session (spacecoord auth login).`;

const HELP_SHOW = `spacecoord goal show — read one Goal Space

Usage:
  spacecoord goal show <goalId>
  spacecoord goal show --id <goalId>
  spacecoord goal show <goalId> --view      # Space View projection (public read)

--view fetches GET /api/v1/goals/{goalId}/space-view: topology (spaces, tasks,
dependencies), coordination requests, the three measured metrics and the agent-activity
feed (served model, cost, latency, verification per execution). Anonymous read is allowed.
Without --view the plain goal record is read (GET /api/v1/goals/{goalId}, session required).`;

function normalizeCriteria(raw, sourceLabel) {
  let criteria;
  if (Array.isArray(raw)) {
    criteria = raw;
  } else if (raw && typeof raw === "object" && Array.isArray(raw.definition_of_done)) {
    criteria = raw.definition_of_done;
  } else {
    throw new UsageError(
      `${sourceLabel} must be either an array of criteria or {"definition_of_done": [...]}`,
    );
  }
  for (const [index, entry] of criteria.entries()) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      entry.id.trim() === "" ||
      typeof entry.title !== "string" ||
      entry.title.trim() === "" ||
      typeof entry.mandatory !== "boolean"
    ) {
      throw new UsageError(
        `${sourceLabel} criterion #${index} must be {id: string, title: string, mandatory: boolean}`,
      );
    }
  }
  if (criteria.length === 0) {
    throw new UsageError(`${sourceLabel} must contain at least one criterion`);
  }
  return criteria;
}

export const create = {
  flags: {
    title: { value: true },
    objective: { value: true },
    constraint: { value: true, repeat: true },
    "criteria-file": { value: true },
    file: { value: true },
  },
  help: HELP_CREATE,
  async run(ctx, { flags }) {
    const body = flags.file ? readJsonFile(flags.file, "--file") : {};
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new UsageError("--file must contain a JSON object");
    }
    const title = optionalString(flags, "title") ?? body.title;
    const objective = optionalString(flags, "objective") ?? body.objective;
    if (typeof title !== "string" || title.trim() === "") {
      throw new UsageError("--title is required (1-200 chars) unless --file provides it");
    }
    if (typeof objective !== "string" || objective.trim() === "") {
      throw new UsageError("--objective is required (1-10000 chars) unless --file provides it");
    }

    let definitionOfDone = body.definition_of_done;
    if (flags["criteria-file"]) {
      definitionOfDone = normalizeCriteria(
        readJsonFile(flags["criteria-file"], "--criteria-file"),
        "--criteria-file",
      );
    }
    if (!Array.isArray(definitionOfDone) || definitionOfDone.length === 0) {
      throw new UsageError(
        "definition_of_done is required (≥1 criterion): pass --criteria-file or include it in --file",
      );
    }
    definitionOfDone = normalizeCriteria(definitionOfDone, "definition_of_done");

    const constraints = [
      ...((Array.isArray(body.constraints) ? body.constraints : []) ?? []),
      ...((flags.constraint ?? []).filter((c) => typeof c === "string" && c.trim() !== "")),
    ];

    const payload = {
      title: title.trim(),
      objective: objective.trim(),
      definition_of_done: definitionOfDone,
      ...(constraints.length > 0 ? { constraints } : {}),
    };

    const result = await ctx.client.request({
      method: "POST",
      path: "/api/v1/goals",
      body: payload,
      idempotent: true,
    });
    const response = result.body;
    const goal = response?.data ?? {};
    ctx.human([
      `goal ${goal.id} created (status=${goal.status})`,
      `${pad("title")}${short(goal.title, 100)}`,
      `${pad("objective")}${short(goal.objective, 120)}`,
      `${pad("criteria")}${goal.definition_of_done?.length ?? "?"} (revision ${goal.criteria_revision ?? "?"})`,
      `${pad("constraints")}${constraints.length}`,
      ...(response?.event ? [`${pad("event")}seq ${response.event.event_seq}`] : []),
    ]);
    ctx.emitResponse(result);
  },
};

export const list = {
  flags: { ids: { value: true }, goal: { value: true, repeat: true } },
  help: HELP_LIST,
  async run(ctx, { flags }) {
    const ids = [
      ...((flags.goal ?? []).filter((id) => typeof id === "string" && id.trim() !== "")),
      ...(typeof flags.ids === "string" && flags.ids.trim() !== ""
        ? flags.ids.split(",").map((id) => id.trim()).filter((id) => id !== "")
        : []),
    ];
    if (ids.length === 0) {
      throw new UsageError(
        "no goal ids given — the public API has no list-all endpoint; pass --ids <uuid,...> " +
          "or repeatable --goal (ids appear in Space View URLs, dossiers and CLI output; see docs/cli.md)",
      );
    }
    const seen = new Set();
    for (const id of ids) {
      if (!isUuid(id)) throw new UsageError(`goal id "${id}" is not a UUID`);
      if (seen.has(id)) throw new UsageError(`duplicate goal id "${id}"`);
      seen.add(id);
    }

    const goals = [];
    for (const id of ids) {
      const { body } = await ctx.client.request({ path: `/api/v1/goals/${id}` });
      goals.push(body);
    }

    ctx.human([
      `${goals.length} goal${goals.length === 1 ? "" : "s"}`,
      ...goals.map(
        (goal) =>
          `  ${goal.id}  ${String(goal.status ?? "?").padEnd(9)} ${short(goal.title, 72)}  ` +
          `${goal.definition_of_done?.length ?? "?"} criteria`,
      ),
    ]);
    ctx.emit({ goals });
  },
};

export const show = {
  flags: { id: { value: true }, view: {} },
  maxPositionals: 1,
  help: HELP_SHOW,
  async run(ctx, { flags, positionals }) {
    const id = positionals[0] ?? optionalString(flags, "id");
    if (!id) throw new UsageError("goal id required: spacecoord goal show <goalId> (or --id)");
    assertUuid(id, "goalId");

    if (flags.view) {
      const { body } = await ctx.client.request({ path: `/api/v1/goals/${id}/space-view`, auth: false });
      const topology = body?.topology ?? {};
      const tasks = Array.isArray(topology.tasks) ? topology.tasks : [];
      const statusCounts = {};
      for (const task of tasks) {
        const status = String(task.status ?? "?");
        statusCounts[status] = (statusCounts[status] ?? 0) + 1;
      }
      const metrics = body?.metrics ?? {};
      const metricNote = Object.entries(metrics)
        .map(([name, value]) => `${name}=${value?.state ?? "?"}`)
        .join(", ");
      const activity = body?.agent_activity ?? {};
      ctx.human([
        `space view — ${short(body?.goal?.title, 80)} (goal ${id})`,
        `${pad("generated")}${body?.generated_at ?? "?"} (${body?.backend ?? "?"} backend)`,
        `${pad("spaces")}${topology.source_spaces?.length ?? 0}   tasks: ${tasks.length}   ` +
          `dependencies: ${topology.dependencies?.length ?? 0}   requests: ${body?.coordination?.requests?.length ?? 0}`,
        `${pad("task states")}${Object.entries(statusCounts).map(([s, n]) => `${s}=${n}`).join(" ") || "none"}`,
        `${pad("metrics")}${metricNote}`,
        `${pad("agent activity")}${activity.executions?.length ?? 0} executions, ` +
          `total ${short(activity.total_cost_usd)} USD, served models: ${short((activity.served_models ?? []).join(", "), 90)}`,
        `${pad("demo run")}${activity.demo_run_available ? "available" : short(activity.demo_run_note, 90)}`,
      ]);
      ctx.emit(body);
      return;
    }

    const { body } = await ctx.client.request({ path: `/api/v1/goals/${id}` });
    ctx.human([
      `goal ${id} — ${short(body?.title, 90)} (status=${body?.status})`,
      `${pad("objective")}${short(body?.objective, 140)}`,
      `${pad("constraints")}${(body?.constraints ?? []).length}`,
      ...(body?.constraints ?? []).slice(0, 10).map((c) => `  - ${short(c, 110)}`),
      `${pad("definition of done")}${body?.definition_of_done?.length ?? "?"} criteria (revision ${body?.criteria_revision ?? "?"})`,
      ...(body?.definition_of_done ?? []).map(
        (c) => `  - ${c.id}  ${short(c.title, 80)}  [${c.mandatory ? "mandatory" : "optional"}]`,
      ),
      `${pad("created")}${body?.created_at ?? "?"}`,
    ]);
    ctx.emit(body);
  },
};
