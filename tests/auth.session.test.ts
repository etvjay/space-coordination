import { describe, expect, it, afterEach, beforeEach } from "vitest";
import {
  capabilitiesFromRoles,
  getSessionPrincipal,
  isJwtShaped,
  principalCoversScope,
  principalHasCapability,
  type AuthDeps,
  type PrincipalLookupRow,
  type SupabaseSessionUser,
} from "../lib/auth";

/**
 * Unit tests for the Supabase Auth session path. The network verifier and the DB lookup
 * are injected (AuthDeps) so these tests are hermetic: no fetch, no Postgres.
 */

const LIVE_MODE_ENV: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://unit-test.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "unit-test-anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role-key",
  FIREWORKS_API_KEY: "unit-test-fireworks-key",
  DATABASE_URL: "postgres://unit-test:unit-test@localhost:5432/unit_test",
};

const TOUCHED_ENV_KEYS = ["SPACECOORD_MODE", "SPACECOORD_DEMO_SESSION_TOKEN", ...Object.keys(LIVE_MODE_ENV)];

// A structurally valid JWT (signature is fake; the verifier is injected).
const JWT_TOKEN = "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJl";

let savedEnv: Record<string, string | undefined> = {};

function bearerRequest(token: string): Request {
  return new Request("http://localhost/api/v1/goals", {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
  });
}

const ACTIVE_OWNER: PrincipalLookupRow = {
  id: "20000000-0000-4000-8000-000000000011",
  organization_id: "20000000-0000-4000-8000-000000000001",
  principal_type: "human",
  display_name: "Unit Owner",
  status: "active",
  roles: ["owner"],
};

function deps(overrides: Partial<AuthDeps> = {}): Partial<AuthDeps> {
  return {
    env: process.env,
    verifySupabaseAccessToken: async (): Promise<SupabaseSessionUser | null> => ({
      id: "auth-user-1",
      email: "unit@example.test",
    }),
    findPrincipalWithRoles: async (): Promise<PrincipalLookupRow | null> => ACTIVE_OWNER,
    ...overrides,
  };
}

describe("lib/auth Supabase session verification (injected deps)", () => {
  beforeEach(() => {
    savedEnv = {};
    for (const key of TOUCHED_ENV_KEYS) savedEnv[key] = process.env[key];
    delete process.env.SPACECOORD_MODE;
    delete process.env.SPACECOORD_DEMO_SESSION_TOKEN;
    for (const [key, value] of Object.entries(LIVE_MODE_ENV)) process.env[key] = value;
  });

  afterEach(() => {
    for (const key of TOUCHED_ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("resolves an active human principal for a verified Supabase session (owner → wildcard)", async () => {
    const principal = await getSessionPrincipal(bearerRequest(JWT_TOKEN), deps());
    expect(principal).not.toBeNull();
    expect(principal?.principalId).toBe(ACTIVE_OWNER.id);
    expect(principal?.organizationId).toBe(ACTIVE_OWNER.organization_id);
    expect(principal?.principalType).toBe("human");
    expect(principal?.displayName).toBe("Unit Owner");
    expect(principal?.simulated).toBe(false);
    expect(principal?.authenticated).toBe(true);
    expect(principal?.capabilities).toEqual(["*"]);
    expect(principalHasCapability(principal!, "acceptance.decide")).toBe(true);
  });

  it("maps non-owner membership roles to their capability list (no wildcard)", async () => {
    const reviewer: PrincipalLookupRow = { ...ACTIVE_OWNER, roles: ["reviewer"] };
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({ findPrincipalWithRoles: async () => reviewer }),
    );
    expect(principal?.capabilities).not.toContain("*");
    expect(principalHasCapability(principal!, "acceptance.decide")).toBe(true);
    expect(principalHasCapability(principal!, "mandate.issue")).toBe(false);
  });

  it("resolves to null when Supabase rejects the token", async () => {
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({ verifySupabaseAccessToken: async () => null }),
    );
    expect(principal).toBeNull();
  });

  it("resolves to null when no principal carries the auth user id", async () => {
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({ findPrincipalWithRoles: async () => null }),
    );
    expect(principal).toBeNull();
  });

  it("resolves to null for a suspended principal", async () => {
    const suspended: PrincipalLookupRow = { ...ACTIVE_OWNER, status: "suspended" };
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({ findPrincipalWithRoles: async () => suspended }),
    );
    expect(principal).toBeNull();
  });

  it("resolves to null for an agent principal even if a session verifies", async () => {
    const agent: PrincipalLookupRow = { ...ACTIVE_OWNER, principal_type: "agent", roles: [] };
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({ findPrincipalWithRoles: async () => agent }),
    );
    expect(principal).toBeNull();
  });

  it("a principal with no memberships authenticates with the bootstrap capability goal.create only", async () => {
    const lonely: PrincipalLookupRow = { ...ACTIVE_OWNER, roles: [] };
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({ findPrincipalWithRoles: async () => lonely }),
    );
    expect(principal?.authenticated).toBe(true);
    // Self-serve signup bootstrap: goal.create is granted so a fresh account can create its
    // first Goal Space (which grants the owner membership); everything else stays denied.
    expect(principal?.capabilities).toEqual(["goal.create"]);
    expect(principalHasCapability(principal!, "goal.create")).toBe(true);
    expect(principalHasCapability(principal!, "goal.read")).toBe(false);
    expect(principalHasCapability(principal!, "space.create")).toBe(false);
  });

  it("does not call the verifier for a non-JWT bearer token", async () => {
    let called = 0;
    const principal = await getSessionPrincipal(
      bearerRequest("not-a-jwt-at-all"),
      deps({
        verifySupabaseAccessToken: async () => {
          called += 1;
          return { id: "auth-user-1", email: null };
        },
      }),
    );
    expect(called).toBe(0);
    expect(principal).toBeNull();
  });

  it("the demo credential still wins over the Supabase path when both are configured", async () => {
    process.env.SPACECOORD_DEMO_SESSION_TOKEN = "unit-demo-token-abc";
    let called = 0;
    const principal = await getSessionPrincipal(
      bearerRequest("unit-demo-token-abc"),
      deps({
        verifySupabaseAccessToken: async () => {
          called += 1;
          return null;
        },
      }),
    );
    expect(called).toBe(0);
    expect(principal?.displayName).toBe("Demo owner (shared demo credential)");
  });

  it("mock mode ignores JWT bearer tokens and returns the simulated owner", async () => {
    process.env.SPACECOORD_MODE = "mock";
    let called = 0;
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({
        verifySupabaseAccessToken: async () => {
          called += 1;
          return null;
        },
      }),
    );
    expect(called).toBe(0);
    expect(principal?.simulated).toBe(true);
    expect(principal?.authenticated).toBe(false);
  });

  it("no bearer token in live mode resolves to null", async () => {
    const principal = await getSessionPrincipal(
      new Request("http://localhost/api/v1/goals", { method: "GET" }),
      deps(),
    );
    expect(principal).toBeNull();
  });
});

describe("auth helpers", () => {
  it("isJwtShaped accepts three base64url segments and rejects everything else", () => {
    expect(isJwtShaped(JWT_TOKEN)).toBe(true);
    expect(isJwtShaped("abc")).toBe(false);
    expect(isJwtShaped("a.b")).toBe(false);
    expect(isJwtShaped("a..c")).toBe(false);
    expect(isJwtShaped("a.b.c.d")).toBe(false);
    expect(isJwtShaped("a.b.c d")).toBe(false);
  });

  it("capabilitiesFromRoles collapses a wildcard role to ['*'] and unions other roles", () => {
    expect(capabilitiesFromRoles(["owner"])).toEqual(["*"]);
    expect(capabilitiesFromRoles(["observer"])).toEqual([
      "goal.read",
      "space.read",
      "event.read",
      "space_view.read",
    ]);
    const both = capabilitiesFromRoles(["observer", "reviewer"]);
    expect(both).toContain("acceptance.decide");
    expect(both).toContain("goal.read");
    expect(capabilitiesFromRoles(["unknown-role"])).toEqual([]);
    expect(capabilitiesFromRoles([])).toEqual([]);
  });
});

describe("per-Source-Space scope helpers", () => {
  beforeEach(() => {
    savedEnv = {};
    for (const key of TOUCHED_ENV_KEYS) savedEnv[key] = process.env[key];
    delete process.env.SPACECOORD_MODE;
    delete process.env.SPACECOORD_DEMO_SESSION_TOKEN;
    for (const [key, value] of Object.entries(LIVE_MODE_ENV)) process.env[key] = value;
  });

  afterEach(() => {
    for (const key of TOUCHED_ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("a space-scoped grant covers its Source Space only; goal-wide covers every space of that goal", () => {
    const scoped = {
      principalId: "p1",
      organizationId: "o1",
      principalType: "human" as const,
      displayName: "Space lead",
      simulated: false,
      authenticated: true,
      capabilities: ["task.create", "task.transition"],
      grants: [{ role: "space_lead", goalId: "goal-1", sourceSpaceId: "space-1" }],
    };
    expect(principalCoversScope(scoped, "task.create", "goal-1", "space-1")).toBe(true);
    expect(principalCoversScope(scoped, "task.create", "goal-1", "space-2")).toBe(false);
    // A goal-wide target (null space) needs a goal-wide membership.
    expect(principalCoversScope(scoped, "task.create", "goal-1", null)).toBe(false);
    // The role must grant the capability too.
    expect(principalCoversScope(scoped, "space.create", "goal-1", "space-1")).toBe(false);
    // A grant on another goal covers nothing here.
    expect(principalCoversScope(scoped, "task.create", "goal-2", "space-1")).toBe(false);

    const goalWideOwner = {
      ...scoped,
      capabilities: ["*"],
      grants: [{ role: "owner", goalId: "goal-1", sourceSpaceId: null }],
    };
    expect(principalCoversScope(goalWideOwner, "space.create", "goal-1", null)).toBe(true);
    expect(principalCoversScope(goalWideOwner, "acceptance.decide", "goal-1", "space-2")).toBe(true);
    // Even an owner membership is scoped to its Goal Space.
    expect(principalCoversScope(goalWideOwner, "task.create", "goal-2", "space-1")).toBe(false);
  });

  it("a fresh signup (no grants) covers nothing; a hand-built principal without grants falls back to its capability list", () => {
    const bootstrap = {
      principalId: "p2",
      organizationId: "o1",
      principalType: "human" as const,
      displayName: "Fresh signup",
      simulated: false,
      authenticated: true,
      capabilities: ["goal.create"],
      grants: [],
    };
    expect(principalCoversScope(bootstrap, "goal.create", "goal-1", null)).toBe(false);
    expect(principalCoversScope(bootstrap, "task.create", "goal-1", "space-1")).toBe(false);

    const literal = {
      principalId: "p3",
      organizationId: "o1",
      principalType: "human" as const,
      displayName: "Literal without grants",
      simulated: false,
      authenticated: true,
      capabilities: ["*"],
    };
    expect(principalCoversScope(literal, "acceptance.decide", "goal-1", "space-1")).toBe(true);
  });

  it("resolves the scoped grants from the membership lookup onto the session principal", async () => {
    const scoped: PrincipalLookupRow = {
      ...ACTIVE_OWNER,
      roles: ["reviewer"],
      grants: [{ role: "reviewer", goalId: "goal-1", sourceSpaceId: "space-1" }],
    };
    const principal = await getSessionPrincipal(
      bearerRequest(JWT_TOKEN),
      deps({ findPrincipalWithRoles: async () => scoped }),
    );
    expect(principal?.grants).toEqual([{ role: "reviewer", goalId: "goal-1", sourceSpaceId: "space-1" }]);
    expect(principalCoversScope(principal!, "acceptance.decide", "goal-1", "space-1")).toBe(true);
    expect(principalCoversScope(principal!, "acceptance.decide", "goal-1", "space-2")).toBe(false);
  });
});
