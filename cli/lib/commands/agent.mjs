/**
 * spacecoord agent — agent principals.
 *
 * A self-serve owner has no agent principal in their organization and no way to learn a
 * principal id, so issuing a mandate (which needs an agent principal as subject) used to be
 * impossible from outside the seeded demo. `agent create` closes that gap:
 * POST /api/v1/goals/{goalId}/agents creates an org-scoped agent principal and prints its id,
 * which is then passed to `spacecoord space mandate --principal <id>`.
 */

import { UsageError } from "../errors.mjs";
import { assertUuid, optionalString } from "../args.mjs";
import { readJsonFile } from "../files.mjs";
import { pad, short } from "../print.mjs";

const HELP_CREATE = `spacecoord agent create — create an agent principal
(POST /api/v1/goals/{goalId}/agents)

Usage:
  spacecoord agent create --goal <goalId> --name "Vendor review analyst"
  spacecoord agent create --goal <goalId> --file agent.json

Body (strict server schema):
  display_name   1-120 chars (the agent's human-readable name in your organization)

The principal is org-scoped (principal_type = agent); the command is goal-scoped so the
agent_principal.created event carries a goal_id. The printed id is the mandate subject:

  spacecoord space mandate --goal G --space S --principal <agentId>`;

export const create = {
  flags: {
    goal: { value: true },
    name: { value: true },
    file: { value: true },
  },
  help: HELP_CREATE,
  async run(ctx, { flags }) {
    const goalId = assertUuid(optionalString(flags, "goal") ?? "", "--goal (goalId)");
    const body = flags.file ? readJsonFile(flags.file, "--file") : {};
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      throw new UsageError("--file must contain a JSON object");
    }
    const name = optionalString(flags, "name") ?? body.display_name;
    if (typeof name !== "string" || name.trim() === "") {
      throw new UsageError("--name is required (1-120 chars) unless --file provides display_name");
    }
    const payload = { display_name: name.trim() };
    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/agents`,
      body: payload,
      idempotent: true,
    });
    const response = result.body;
    const agent = response?.data ?? {};
    ctx.human([
      `agent principal ${agent.id} created`,
      `${pad("name")}${short(agent.display_name, 90)}`,
      `${pad("type")}${agent.principal_type ?? "agent"}`,
      `${pad("organization")}${agent.organization_id ?? "?"}`,
      `${pad("next")}spacecoord space mandate --goal ${goalId} --space <spaceId> --principal ${agent.id}`,
      ...(response?.event ? [`${pad("event")}seq ${response.event.event_seq}`] : []),
    ]);
    ctx.emitResponse(result);
  },
};
