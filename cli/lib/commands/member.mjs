/**
 * spacecoord member — Goal Space roster and per-Source-Space roles.
 *
 *   member list   --goal <goalId>
 *   member grant  --goal <goalId> --email <email> --role <role> [--space <sourceSpaceId>]
 *   member revoke --membership <membershipId>
 *
 * A grant without --space covers the whole Goal Space; with --space it covers only that
 * Source Space (the per-Space authorization boundary). The caller must hold a grant that
 * covers the target scope with member.grant, and may only grant roles whose capabilities it
 * holds itself (no escalation). Cross-tenant ids answer 404.
 */

import { UsageError } from "../errors.mjs";
import { assertUuid, optionalString, requiredString } from "../args.mjs";
import { short } from "../print.mjs";

const ROLES = ["owner", "space_lead", "contributor", "reviewer", "observer"];

const HELP_LIST = `spacecoord member list — the Goal Space roster

Usage:
  spacecoord member list --goal <goalId>

Reads GET /api/v1/goals/{goalId}/memberships (session required, tenant-scoped). Shows active
and revoked memberships with their scope: "goal" for a goal-wide grant, "space <id>" for a
grant that covers only one Source Space. Global flags: --url --json --timeout --config --env-file --quiet`;

const HELP_GRANT = `spacecoord member grant — grant a role (goal-wide or one Source Space)

Usage:
  spacecoord member grant --goal <goalId> --email <email> --role <role> [--space <sourceSpaceId>]

Roles: owner | space_lead | contributor | reviewer | observer
--space omitted  → the membership covers the whole Goal Space
--space <uuid>   → the membership covers only that Source Space

Rules enforced by the API: the caller must cover the target scope with member.grant; a
grantee role may not exceed the caller's own capabilities (a space_lead cannot mint an
owner); the email must belong to an active human principal of the same organization
(404 PRINCIPAL_NOT_FOUND otherwise); duplicates answer 409 MEMBERSHIP_ALREADY_EXISTS.
Global flags: --url --json --key --timeout --config --env-file --quiet`;

const HELP_REVOKE = `spacecoord member revoke — revoke a membership

Usage:
  spacecoord member revoke --membership <membershipId>

Calls POST /api/v1/memberships/{membershipId}/revoke. Revocation applies on the member's
very next command. The last goal-wide owner cannot be revoked (409 FORBIDDEN, last_owner).
Global flags: --url --json --key --timeout --config --env-file --quiet`;

export const list = {
  flags: { goal: { value: true } },
  help: HELP_LIST,
  async run(ctx, { flags }) {
    const goalId = requiredString(flags, "goal", "the Goal Space id");
    assertUuid(goalId, "goal");
    const { body } = await ctx.client.request({ path: `/api/v1/goals/${goalId}/memberships` });
    const memberships = (body && body.memberships) || [];
    ctx.human([
      `${memberships.length} membership${memberships.length === 1 ? "" : "s"}`,
      ...memberships.map(
        (m) =>
          `  ${short(m.id)}  ${String(m.role).padEnd(11)} ${String(m.status).padEnd(8)} ` +
          `${(m.email ?? m.display_name ?? short(m.principal_id)).padEnd(32)} ` +
          `${m.source_space_id === null ? "goal" : `space ${short(m.source_space_id)}`}`,
      ),
    ]);
    ctx.emit({ memberships });
  },
};

export const grant = {
  flags: { goal: { value: true }, email: { value: true }, role: { value: true }, space: { value: true } },
  help: HELP_GRANT,
  async run(ctx, { flags }) {
    const goalId = requiredString(flags, "goal", "the Goal Space id");
    assertUuid(goalId, "goal");
    const email = requiredString(flags, "email", "an active member of the organization");
    const role = requiredString(flags, "role", `one of ${ROLES.join(" | ")}`);
    if (!ROLES.includes(role)) throw new UsageError(`role must be one of ${ROLES.join(" | ")}`);
    const spaceId = optionalString(flags, "space");
    if (spaceId !== undefined) assertUuid(spaceId, "space");
    const payload = { email, role };
    if (spaceId !== undefined) payload.source_space_id = spaceId;
    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/goals/${goalId}/memberships`,
      body: payload,
      idempotent: true,
    });
    const record = (result.body && result.body.data) || {};
    ctx.human([
      `granted ${record.role} to ${record.email ?? email}`,
      `membership ${record.id} · scope ${record.source_space_id === null ? "whole goal" : `space ${record.source_space_id}`}`,
    ]);
    ctx.emit({ membership: record });
  },
};

export const revoke = {
  flags: { membership: { value: true } },
  help: HELP_REVOKE,
  async run(ctx, { flags }) {
    const membershipId = requiredString(flags, "membership", "the membership id (see member list)");
    assertUuid(membershipId, "membership");
    const result = await ctx.client.request({
      method: "POST",
      path: `/api/v1/memberships/${membershipId}/revoke`,
      body: {},
      idempotent: true,
    });
    const record = (result.body && result.body.data) || {};
    ctx.human([`revoked membership ${record.id ?? membershipId} (role ${record.role ?? "?"})`]);
    ctx.emit({ membership: record });
  },
};
