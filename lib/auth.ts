/**
 * Authentication and actor resolution — STUB plus one shared demo credential.
 *
 * Status: real session verification is deliberately not wired. Supabase Auth session
 * verification lands with the vertical slice. This file exists so route handlers have one
 * seam to call and so the absence of real authentication is explicit rather than implied.
 *
 * Behaviour today:
 *   - mock mode: returns a clearly-labelled simulated owner principal (`simulated: true`,
 *     `authenticated: false`) so the mock API can be exercised end to end.
 *   - demo credential (default OFF): when SPACECOORD_DEMO_SESSION_TOKEN is set to a
 *     non-empty trimmed value, a request carrying `Authorization: Bearer *** exact
 *     value>` is resolved to the seeded demo owner below. This is a SINGLE SHARED
 *     credential for the buildathon demo — there is no per-user authentication in this
 *     scaffold — and the variable is unset by default, so ordinary deployments keep
 *     denying writes exactly as before. The comparison is constant-time (sha256 digests
 *     compared with timingSafeEqual, never `===` on the raw strings), and the token value
 *     is never logged, returned or echoed back.
 *   - live mode without the demo credential: returns null. Every protected route answers
 *     401 UNAUTHENTICATED. There is no other fallback to a demo identity when credentials
 *     exist.
 *
 * Agent principals never authenticate through this path: per
 * docs/implementation/03-api-and-command-contract.md §2, workers authenticate with a scoped
 * execution credential, not a human session.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { getConfig } from "./config";

export type PrincipalType = "human" | "agent" | "system";

export interface SessionPrincipal {
  principalId: string;
  organizationId: string;
  principalType: PrincipalType;
  displayName: string;
  /** True only for the in-memory mock identity; never a real session. */
  simulated: boolean;
  /** False until real session verification is implemented. */
  authenticated: boolean;
  capabilities: readonly string[];
}

export const AUTH_STUB_NOTE =
  "Authentication is a stub: no session verification is wired in this scaffold.";

/** Honest disclosure of the shared demo credential (no per-user auth, unset by default). */
export const DEMO_CREDENTIAL_NOTE =
  "Demo credential: a single shared bearer token (SPACECOORD_DEMO_SESSION_TOKEN, unset by default) that grants the seeded demo owner full capabilities so the buildathon demo can exercise write APIs in live mode. It is one credential shared by every demo caller — there is no per-user authentication in this scaffold — and production deployments must leave it unset.";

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
 * Resolve the caller. Returns null when there is no usable session, which callers must turn
 * into HTTP 401. In mock mode the returned principal is explicitly marked as simulated.
 *
 * The demo credential is checked first so that a presented, exactly-matching shared token
 * resolves to the demo owner in every mode; without it mock mode falls back to the
 * simulated owner and live mode denies (null).
 */
export async function getSessionPrincipal(request: Request): Promise<SessionPrincipal | null> {
  const demoToken = readDemoSessionToken(process.env);
  if (demoToken !== null) {
    const presented = readBearerToken(request);
    if (presented !== null && constantTimeEquals(presented, demoToken)) {
      return DEMO_OWNER;
    }
  }
  const config = getConfig();
  if (config.isMock) {
    return MOCK_OWNER;
  }
  // Live mode: no session verification implemented yet. Deny by default.
  return null;
}

/**
 * Capability check. "*" grants every capability; otherwise the capability must be listed
 * explicitly. The demo owner and the simulated mock owner both hold "*".
 */
export function principalHasCapability(principal: SessionPrincipal, capability: string): boolean {
  return principal.capabilities.includes("*") || principal.capabilities.includes(capability);
}
