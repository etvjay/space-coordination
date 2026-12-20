/**
 * Authentication and actor resolution.
 *
 * Resolution order for a request (getSessionPrincipal):
 *   1. Shared demo credential (opt-in, default OFF): when SPACECOORD_DEMO_SESSION_TOKEN is
 *      set to a non-empty trimmed value and the request carries the exact
 *      `Authorization: Bearer <value>`, it resolves to the seeded demo owner below. It is a
 *      SINGLE SHARED credential for the buildathon demo — one credential shared by every
 *      demo caller, no per-user identity — and it is unset by default. Comparison is
 *      constant-time (sha256 digests via timingSafeEqual); the value is never logged.
 *   2. Supabase Auth session (live mode): a JWT-shaped Bearer token is verified against
 *      Supabase Auth (`GET {SUPABASE_URL}/auth/v1/user` with the anon key), the returned
 *      auth user id is looked up in `principals.auth_user_id`, and an ACTIVE HUMAN
 *      principal resolves to a SessionPrincipal whose capabilities come from the
 *      principal's active memberships (role → capability map below). Suspended/revoked
 *      principals, agents and unknown auth users resolve to null. An invalid, expired or
 *      forged token resolves to null (Supabase rejects it).
 *   3. Mock mode: a clearly-labelled simulated owner (`simulated: true`,
 *      `authenticated: false`) so the mock API can be exercised end to end.
 *   4. Otherwise null — every protected route answers 401 UNAUTHENTICATED.
 *
 * Agent principals never authenticate through this path: per
 * docs/implementation/03-api-and-command-contract.md §2, workers authenticate with a scoped
 * execution credential, not a human session.
 *
 * Authorization scope: memberships carry a Goal Space (memberships.goal_id, NOT NULL) and
 * optionally a Source Space (memberships.source_space_id). A membership with a null
 * source_space_id covers the whole Goal Space; one with a source_space_id covers only that
 * Source Space. This file resolves the caller's grants into SessionPrincipal.grants and
 * principalCoversScope(); lib/store/live-store.ts re-checks the same rule from the database
 * on every command (assertScope) so a token cannot outlive a revoked membership. Reads are
 * Goal-Space-scoped (a goal id is the bearer capability of the public projections); the
 * per-Source-Space boundary governs writes.
 *
 * Honest limits: sign-in and self-serve sign-up live at /signin and /signup (Supabase Auth
 * password grant; POST /api/v1/auth/signup provisions the account), and a human can also
 * obtain a Supabase access token directly. A fresh signup holds a single bootstrap grant
 * (goal.create) until their first Goal Space grants them an owner membership. `owner` maps
 * to the wildcard.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { getConfig } from "./config";
import { getPgDbClientFromEnv } from "./db/client";

export type PrincipalType = "human" | "agent" | "system";

/**
 * One active membership, with the scope it covers. `goalId` is the Goal Space the membership
 * belongs to ("*" only on synthesized test/demo grants, which cover every goal).
 */
export interface MembershipGrant {
  role: string;
  goalId: string;
  /** null = the whole Goal Space; otherwise only this Source Space. */
  sourceSpaceId: string | null;
}

export interface SessionPrincipal {
  principalId: string;
  organizationId: string;
  principalType: PrincipalType;
  displayName: string;
  /** True only for the in-memory mock identity; never a real session. */
  simulated: boolean;
  /** True for the shared demo credential and for verified Supabase sessions. */
  authenticated: boolean;
  capabilities: readonly string[];
  /**
   * Active membership grants with their Goal Space / Source Space scope. Absent only on
   * hand-built principals (test literals, the shared demo credential); when absent,
   * principalCoversScope falls back to the capability check (goal-wide).
   */
  grants?: readonly MembershipGrant[];
}

export const AUTH_STUB_NOTE =
  "Authentication: live mode verifies Supabase Auth access tokens (Bearer JWT) against the principals table; mock mode uses a labelled simulated owner; the opt-in shared demo credential is a buildathon shortcut, unset by default.";

/** Honest disclosure of the shared demo credential (no per-user auth, unset by default). */
export const DEMO_CREDENTIAL_NOTE =
  "Demo credential: a single shared bearer token (SPACECOORD_DEMO_SESSION_TOKEN, unset by default) that grants the seeded demo owner full capabilities so the buildathon demo can exercise write APIs in live mode. It is one credential shared by every demo caller — there is no per-user identity behind it — and production deployments must leave it unset.";

/** Honest disclosure of what real session verification covers. */
export const SUPABASE_SESSION_NOTE =
  "Supabase Auth sessions: a JWT-shaped Bearer token is verified against Supabase Auth and mapped through principals.auth_user_id to an active human principal; capabilities come from the principal's active membership roles (owner = wildcard). No sign-in UI is included: tokens are obtained from Supabase Auth directly.";

/** Stable ids for the simulated mock identity so mock responses are reproducible. */
export const MOCK_ORGANIZATION_ID = "00000000-0000-4000-8000-000000000001";
export const MOCK_OWNER_PRINCIPAL_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Stable ids for the seeded demo owner that the shared demo credential maps to. These match
 * the seeded live demo data (scripts/ seed), NOT the mock-mode identity above.
 */
export const DEMO_ORGANIZATION_ID = "10000000-0000-4000-8000-000000000001";
export const DEMO_OWNER_PRINCIPAL_ID = "10000000-0000-4000-8000-000000000011";

const MOCK_OWNER: SessionPrincipal = {
  principalId: MOCK_OWNER_PRINCIPAL_ID,
  organizationId: MOCK_ORGANIZATION_ID,
  principalType: "human",
  displayName: "Simulated demo owner (mock mode)",
  simulated: true,
  authenticated: false,
  capabilities: ["*"],
  grants: [{ role: "owner", goalId: "*", sourceSpaceId: null }],
};

const DEMO_OWNER: SessionPrincipal = {
  principalId: DEMO_OWNER_PRINCIPAL_ID,
  organizationId: DEMO_ORGANIZATION_ID,
  principalType: "human",
  displayName: "Demo owner (shared demo credential)",
  simulated: false,
  authenticated: true,
  capabilities: ["*"],
  grants: [{ role: "owner", goalId: "*", sourceSpaceId: null }],
};

/**
 * Membership role → capability map (docs/implementation/03-api-and-command-contract.md §2).
 * The role decides WHICH capabilities; the membership row's goal_id / source_space_id decide
 * WHERE they apply (see principalCoversScope and live-store assertScope).
 */
export const ROLE_CAPABILITIES: Record<string, readonly string[]> = {
  owner: ["*"],
  space_lead: [
    "goal.read",
    "space.read",
    "event.read",
    "space_view.read",
    "member.grant",
    "member.revoke",
    "task.create",
    "task.transition",
    "task.execute",
    "mandate.issue",
    "dependency.create",
    "coordination.create",
    "coordination.respond",
    "document.create",
    "document.extract",
    "artifact.create",
    "artifact.submit",
    "verification.run",
    "dossier.assemble",
  ],
  contributor: [
    "goal.read",
    "space.read",
    "event.read",
    "space_view.read",
    "task.transition",
    "task.execute",
    "coordination.respond",
    "document.create",
    "artifact.create",
    "artifact.submit",
    "verification.run",
  ],
  reviewer: [
    "goal.read",
    "space.read",
    "event.read",
    "space_view.read",
    "coordination.respond",
    "verification.run",
    "acceptance.decide",
    "dossier.assemble",
  ],
  observer: ["goal.read", "space.read", "event.read", "space_view.read"],
};

/** Non-empty trimmed value of SPACECOORD_DEMO_SESSION_TOKEN, or null when unset/blank. */
function readDemoSessionToken(env: Record<string, string | undefined>): string | null {
  const raw = env["SPACECOORD_DEMO_SESSION_TOKEN"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Constant-time string equality. Compares sha256 DIGESTS (always 32 bytes) rather than the
 * raw strings, so `timingSafeEqual` never throws on unequal lengths and no length
 * information leaks through an early exit.
 */
function constantTimeEquals(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
}

/** Bearer token from the Authorization header, or null when the header is absent/malformed. */
function readBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (header === null) return null;
  const trimmed = header.trim();
  const schemeEnd = trimmed.indexOf(" ");
  if (schemeEnd === -1) return null;
  if (trimmed.slice(0, schemeEnd).toLowerCase() !== "bearer") return null;
  const token = trimmed.slice(schemeEnd + 1).trim();
  return token === "" ? null : token;
}

/**
 * Cheap structural prefilter: a Supabase access token is a JWS compact serialization
 * (`header.payload.signature`, base64url segments). Non-JWT strings cannot be Supabase
 * sessions, so they skip the network verification entirely.
 */
export function isJwtShaped(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  return parts.every((part) => part.length > 0 && /^[A-Za-z0-9_-]+$/.test(part));
}

export interface SupabaseSessionUser {
  id: string;
  email: string | null;
}

export interface PrincipalLookupRow {
  id: string;
  organization_id: string;
  principal_type: PrincipalType;
  display_name: string;
  status: string;
  roles: string[];
  /** Scoped grants from active memberships; absent on injected test fixtures. */
  grants?: MembershipGrant[];
}

export interface AuthDeps {
  env: Record<string, string | undefined>;
  verifySupabaseAccessToken: (
    token: string,
    env: Record<string, string | undefined>,
  ) => Promise<SupabaseSessionUser | null>;
  findPrincipalWithRoles: (
    authUserId: string,
    env: Record<string, string | undefined>,
  ) => Promise<PrincipalLookupRow | null>;
}

/**
 * Default Supabase token verification: GET {url}/auth/v1/user with the anon key as `apikey`
 * and the presented token as Bearer. Any non-200, network error or malformed body is a
 * null (deny), never a throw. The token is never logged.
 */
export async function verifySupabaseAccessTokenDefault(
  token: string,
  env: Record<string, string | undefined>,
): Promise<SupabaseSessionUser | null> {
  const url = (env["NEXT_PUBLIC_SUPABASE_URL"] ?? env["SUPABASE_URL"] ?? "").trim();
  const anonKey = (env["NEXT_PUBLIC_SUPABASE_ANON_KEY"] ?? env["SUPABASE_ANON_KEY"] ?? "").trim();
  if (url === "" || anonKey === "") return null;
  try {
    const response = await fetch(`${url.replace(/\/+$/, "")}/auth/v1/user`, {
      method: "GET",
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { id?: unknown; email?: unknown };
    if (typeof body.id !== "string" || body.id === "") return null;
    return { id: body.id, email: typeof body.email === "string" ? body.email : null };
  } catch {
    return null;
  }
}

/**
 * Default principal lookup: active memberships' roles are aggregated per principal row.
 * Returns null when no principal carries this auth_user_id, or on any DB failure (deny).
 */
export async function findPrincipalWithRolesDefault(
  authUserId: string,
  env: Record<string, string | undefined>,
): Promise<PrincipalLookupRow | null> {
  try {
    const { client } = getPgDbClientFromEnv(env);
    if (!client) return null;
    const result = await client.query<{
      id: string;
      organization_id: string;
      principal_type: PrincipalType;
      display_name: string;
      status: string;
      roles: string[] | null;
      grants: { role: string; goal_id: string; source_space_id: string | null }[] | null;
    }>(
      `select p.id, p.organization_id, p.principal_type, p.display_name, p.status,
              coalesce(array_agg(m.role) filter (where m.id is not null), '{}') as roles,
              coalesce(
                json_agg(json_build_object('role', m.role, 'goal_id', m.goal_id, 'source_space_id', m.source_space_id))
                  filter (where m.id is not null),
                '[]'::json
              ) as grants
         from principals p
         left join memberships m on m.principal_id = p.id and m.status = 'active'
        where p.auth_user_id = $1
        group by p.id
        limit 1`,
      [authUserId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      organization_id: row.organization_id,
      principal_type: row.principal_type,
      display_name: row.display_name,
      status: row.status,
      roles: row.roles ?? [],
      grants: (row.grants ?? []).map((grant) => ({
        role: grant.role,
        goalId: grant.goal_id,
        sourceSpaceId: grant.source_space_id,
      })),
    };
  } catch {
    return null;
  }
}

/** Union of role capabilities; a wildcard role collapses to ["*"]. */
export function capabilitiesFromRoles(roles: readonly string[]): string[] {
  const caps = new Set<string>();
  for (const role of roles) {
    for (const capability of ROLE_CAPABILITIES[role] ?? []) caps.add(capability);
  }
  if (caps.has("*")) return ["*"];
  return [...caps];
}

/** Does this role grant the capability? `owner` (["*"]) grants everything. */
export function roleGrantsCapability(role: string, capability: string): boolean {
  const caps = ROLE_CAPABILITIES[role] ?? [];
  return caps.includes("*") || caps.includes(capability);
}

/**
 * Synthesized grants for lookup rows that only carry roles (injected test fixtures): each
 * role is treated as covering every goal and every space inside it.
 */
export function grantsFromRoles(roles: readonly string[]): MembershipGrant[] {
  return roles.map((role) => ({ role, goalId: "*", sourceSpaceId: null }));
}

/**
 * Per-Space authorization: does this principal hold a grant that covers `capability` on
 * (goalId, sourceSpaceId)?
 *
 * - A grant with sourceSpaceId null covers the whole Goal Space; a grant with a
 *   sourceSpaceId covers only that Source Space.
 * - A grant on another Goal Space never covers this one (goalId "*" is the synthesized
 *   wildcard used by test fixtures and the shared demo credential).
 * - A principal with no grants array (hand-built literal) falls back to the flat capability
 *   check, which is what those literals were written against.
 * - `simulated` (mock mode) covers everything.
 */
export function principalCoversScope(
  principal: SessionPrincipal,
  capability: string,
  goalId: string,
  sourceSpaceId: string | null,
): boolean {
  if (principal.simulated) return true;
  if (principal.grants === undefined) return principalHasCapability(principal, capability);
  return principal.grants.some(
    (grant) =>
      (grant.goalId === "*" || grant.goalId === goalId) &&
      (grant.sourceSpaceId === null || grant.sourceSpaceId === sourceSpaceId) &&
      roleGrantsCapability(grant.role, capability),
  );
}

/**
 * Resolve the caller. Returns null when there is no usable session, which callers must turn
 * into HTTP 401. `deps` lets tests inject the Supabase verifier and principal lookup.
 */
export async function getSessionPrincipal(
  request: Request,
  deps?: Partial<AuthDeps>,
): Promise<SessionPrincipal | null> {
  const env = deps?.env ?? process.env;
  const presented = readBearerToken(request);

  // 1. Shared demo credential (opt-in).
  const demoToken = readDemoSessionToken(env);
  if (demoToken !== null && presented !== null && constantTimeEquals(presented, demoToken)) {
    return DEMO_OWNER;
  }

  const config = getConfig();

  // 2. Supabase Auth session verification (live mode, JWT-shaped Bearer token only).
  if (!config.isMock && presented !== null && isJwtShaped(presented)) {
    const verify = deps?.verifySupabaseAccessToken ?? verifySupabaseAccessTokenDefault;
    const lookup = deps?.findPrincipalWithRoles ?? findPrincipalWithRolesDefault;
    const user = await verify(presented, env);
    if (user !== null) {
      const principal = await lookup(user.id, env);
      if (
        principal !== null &&
        principal.status === "active" &&
        principal.principal_type === "human"
      ) {
        return {
          principalId: principal.id,
          organizationId: principal.organization_id,
          principalType: "human",
          displayName: principal.display_name,
          simulated: false,
          authenticated: true,
          capabilities:
            capabilitiesFromRoles(principal.roles).length === 0
              ? // Bootstrap grant for fresh self-serve signups: with no memberships yet the
                // capability set would be empty and the first Goal Space could never be
                // created (creating one is what grants the owner membership — live-store
                // createGoal inserts it). goal.create is organization-scoped by the store
                // (ctx.organizationId), so this grant cannot reach another tenant's data.
                ["goal.create"]
              : capabilitiesFromRoles(principal.roles),
          grants: principal.grants ?? grantsFromRoles(principal.roles),
        };
      }
    }
    return null;
  }

  // 3. Mock mode fallback.
  if (config.isMock) {
    return MOCK_OWNER;
  }

  // 4. Deny by default.
  return null;
}

/**
 * Capability check. "*" grants every capability; otherwise the capability must be listed
 * explicitly. The demo owner and the simulated mock owner both hold "*".
 */
export function principalHasCapability(principal: SessionPrincipal, capability: string): boolean {
  return principal.capabilities.includes("*") || principal.capabilities.includes(capability);
}
