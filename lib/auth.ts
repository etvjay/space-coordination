/**
 * Authentication and actor resolution — STUB.
 *
 * Status: deliberately not wired. Supabase Auth session verification lands with the vertical
 * slice. This file exists so route handlers have one seam to call and so the absence of real
 * authentication is explicit rather than implied.
 *
 * Behaviour today:
 *   - mock mode: returns a clearly-labelled simulated owner principal (`simulated: true`,
 *     `authenticated: false`) so the mock API can be exercised end to end.
 *   - live mode: returns null. Every protected route answers 401 UNAUTHENTICATED. There is no
 *     fallback to a demo identity when credentials exist.
 *
 * Agent principals never authenticate through this path: per
 * docs/implementation/03-api-and-command-contract.md §2, workers authenticate with a scoped
 * execution credential, not a human session.
 */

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

/** Stable ids for the simulated mock identity so mock responses are reproducible. */
export const MOCK_ORGANIZATION_ID = "00000000-0000-4000-8000-000000000001";
export const MOCK_OWNER_PRINCIPAL_ID = "00000000-0000-4000-8000-000000000002";

const MOCK_OWNER: SessionPrincipal = {
  principalId: MOCK_OWNER_PRINCIPAL_ID,
  organizationId: MOCK_ORGANIZATION_ID,
  principalType: "human",
  displayName: "Simulated demo owner (mock mode)",
  simulated: true,
  authenticated: false,
  capabilities: ["*"],
};

/**
 * Resolve the caller. Returns null when there is no usable session, which callers must turn
 * into HTTP 401. In mock mode the returned principal is explicitly marked as simulated.
 */
export async function getSessionPrincipal(_request: Request): Promise<SessionPrincipal | null> {
  const config = getConfig();
  if (config.isMock) {
    return MOCK_OWNER;
  }
  // Live mode: no session verification implemented yet. Deny by default.
  return null;
}

/** Capability check. Mock owner has "*"; live mode denies by default. */
export function principalHasCapability(principal: SessionPrincipal, capability: string): boolean {
  if (principal.simulated) {
    return principal.capabilities.includes("*") || principal.capabilities.includes(capability);
  }
  return principal.capabilities.includes(capability);
}
