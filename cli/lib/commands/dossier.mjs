/**
 * spacecoord dossier export — assemble and export the decision dossier.
 *
 * POST /api/v1/goals/{goalId}/dossier assembles a NEW immutable dossier version composed
 * ONLY from accepted artifact versions plus explicit unresolved items (open requests,
 * blocked tasks, uncovered criteria, pending decisions, unverified anchors). GET
 * /api/v1/goals/{goalId}/dossier reads it back (public read).
 *
 * The export writes BOTH artifacts next to each other: the rendered markdown
 * (content.markdown) and the full JSON record (artifact + version + content).
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { assertUuid, optionalString } from "../args.mjs";
import { pad, short } from "../print.mjs";

const HELP = `spacecoord dossier export — assemble + export the decision dossier

Usage:
  spacecoord dossier export --goal <goalId> [--out dossier.md|dossier.json] [--space <sourceSpaceId>]

Assembles (POST …/dossier, session required — default "Decision Dossier" space or pass
--space explicitly), then reads it back (public GET) and writes two files: the markdown
rendering and the full JSON record. --out names the primary file (its extension picks the
primary format); defaults are dossier-<goalId>.md and dossier-<goalId>.json.

The dossier contains only accepted versions and explicit unresolved items. Verification
is structural; the final decision is human-owned.`;

function countUnresolved(unresolved) {
  return {
    open_requests: Array.isArray(unresolved?.open_requests) ? unresolved.open_requests.length : 0,
    blocked_tasks: Array.isArray(unresolved?.blocked_tasks) ? unresolved.blocked_tasks.length : 0,
    uncovered_criteria: Array.isArray(unresolved?.uncovered_criteria) ? unresolved.uncovered_criteria.length : 0,
    pending_decisions: Array.isArray(unresolved?.pending_decisions) ? unresolved.pending_decisions.length : 0,
    unverified_anchors: typeof unresolved?.unverified_anchor_count === "number" ? unresolved.unverified_anchor_count : 0,
  };
}

export default {
  flags: { goal: { value: true }, out: { value: true }, space: { value: true } },
  help: HELP,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const spaceId = optionalString(flags, "space");
    if (spaceId !== undefined) assertUuid(spaceId, "--space (sourceSpaceId)");

    const assembleResult = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/dossier`,
      body: spaceId !== undefined ? { source_space_id: spaceId } : {},
      idempotent: true,
    });
    ctx.progress(
      `dossier assembled: artifact ${assembleResult.body?.data?.artifact?.id ?? "?"} ` +
        `version ${assembleResult.body?.data?.artifact_version?.id ?? "?"}`,
    );

    const { body: readBody } = await ctx.client.request({
      path: `/api/v1/goals/${goalId}/dossier`,
      auth: false,
    });
    const dossier = readBody?.data ?? assembleResult.body?.data ?? {};
    const content = dossier.content ?? {};

    const primary = optionalString(flags, "out") ?? `dossier-${goalId}.md`;
    const base = primary.replace(/\.(json|md)$/i, "");
    const markdownPath = `${base}.md`;
    const jsonPath = `${base}.json`;

    mkdirSync(dirname(primary), { recursive: true });
    if (typeof content.markdown === "string" && content.markdown.length > 0) {
      writeFileSync(markdownPath, `${content.markdown}\n`);
    }
    writeFileSync(jsonPath, `${JSON.stringify(dossier, null, 2)}\n`);

    const criteria = Array.isArray(content.criteria) ? content.criteria : [];
    const supported = criteria.filter((c) => c.state === "supported").length;
    const unresolved = countUnresolved(content.unresolved);

    ctx.human([
      `dossier exported for goal ${goalId}`,
      `${pad("artifact")}${dossier.artifact?.id ?? "?"}   version: ${dossier.artifact_version?.id ?? "?"} ` +
        `(v${dossier.artifact_version?.version_number ?? "?"})`,
      `${pad("criteria")}${supported}/${criteria.length} supported`,
      `${pad("unresolved")}open_requests=${unresolved.open_requests} blocked_tasks=${unresolved.blocked_tasks} ` +
        `uncovered_criteria=${unresolved.uncovered_criteria} pending_decisions=${unresolved.pending_decisions} ` +
        `unverified_anchors=${unresolved.unverified_anchors}`,
      `${pad("basis")}${short(content.basis ?? "?", 60)}   disclaimer: ${short(content.disclaimer, 80)}`,
      `${pad("files")}${markdownPath}, ${jsonPath}`,
    ]);
    ctx.emit(
      {
        goal_id: goalId,
        artifact_id: dossier.artifact?.id ?? null,
        artifact_version_id: dossier.artifact_version?.id ?? null,
        criteria: { supported, total: criteria.length },
        unresolved,
        files: { markdown: markdownPath, json: jsonPath },
        dossier,
      },
      assembleResult.replayed ? { replayed: true } : {},
    );
  },
};
