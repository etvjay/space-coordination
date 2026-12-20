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
 * Honest limits: sign-in and self-serve sign-up live at /signin and /signup (Supabase Auth
 * password grant; POST /api/v1/auth/signup provisions the account), and a human can also
 * obtain a Supabase access token directly. A fresh signup holds a single bootstrap grant
 * (goal.create) until their first Goal Space grants them an owner membership. Capability
 * mapping is role-level and org-wide (no per-space scoping yet): the memberships table
 * carries the role, this file maps it to capability strings. `owner` maps to the wildcard.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { getConfig } from "./config";
import { getPgDbClientFromEnv } from "./db/client";

export type PrincipalType = "human" | "agent" | "system";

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
};

const DEMO_OWNER: SessionPrincipal = {
  principalId: DEMO_OWNER_PRINCIPAL_ID,
  organizationId: DEMO_ORGANIZATION_ID,
  principalType: "human",
  displayName: "Demo owner (shared demo credential)",
  simulated: false,
  authenticated: true,
  capabilities: ["*"],
};

/**
 * Membership role → capability map (docs/implementation/03-api-and-command-contract.md §2).
 * Org-wide today; per-space scoping is not modelled yet and is stated as a limit.
 */
export const ROLE_CAPABILITIES: Record<string, readonly string[]> = {
  owner: ["*"],
  space_lead: [
    "goal.read",
    "space.read",
    "event.read",
    "space_view.read",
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
    }>(
      `select p.id, p.organization_id, p.principal_type, p.display_name, p.status,
              coalesce(array_agg(m.role) filter (where m.id is not null), '{}') as roles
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
