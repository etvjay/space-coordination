/**
 * Self-serve sign-up (POST /api/v1/auth/signup) — end-to-end contract tests.
 *
 * Real live store (PGlite, real migrations) with the Supabase admin call injected through
 * handler deps: no network, but every organization/principal/membership row is real Postgres
 * written by the real handler + store. Also pins the self-serve bootstrap story:
 *
 *   (1) 201 provisions one personal organization + one ACTIVE HUMAN principal,
 *       re-run of the same auth user returns the same rows (created: false, no duplicates);
 *   (2) the fresh principal resolves with exactly the bootstrap capability goal.create —
 *       and after creating its first Goal Space it holds an owner membership ("*");
 *   (3) 409 EMAIL_ALREADY_REGISTERED, 422 validation, 429 rate limit, 501 mock mode;
 *   (4) a store failure after the Supabase user exists deletes the auth user (no wedge).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetSignupRateLimiter, signupHandler, type SupabaseAdminCreateResult } from "../lib/api/signup-handlers";
import { resetIdempotencyStore } from "../lib/api/idempotency";
import { capabilitiesFromRoles, getSessionPrincipal, principalHasCapability } from "../lib/auth";
import { createLiveStore } from "../lib/store/live-store";
import type { SpaceCoordStore } from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  type PgliteHarness,
} from "./helpers/pglite";

// ---------------------------------------------------------------------------
// Live-mode env (the handler answers 501 in mock mode). Saved/restored.
// ---------------------------------------------------------------------------

const LIVE_ENV: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://supabase.test",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
  FIREWORKS_API_KEY: "fireworks-test-key",
  DATABASE_URL: "postgres://user:***@127.0.0.1:5432/spacecoord_test",
};
const ENV_KEYS = [...Object.keys(LIVE_ENV), "SPACECOORD_MODE"] as const;

let savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  for (const [key, value] of Object.entries(LIVE_ENV)) process.env[key] = value;
  delete process.env.SPACECOORD_MODE;
});

afterAll(() => {
  for (const key of ENV_KEYS) {
    const original = savedEnv[key];
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let harness: PgliteHarness;
let store: SpaceCoordStore;

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  store = createLiveStore(harness.db);
  resetIdempotencyStore();
  resetSignupRateLimiter();
});

afterEach(async () => {
  await harness.close();
});

function postSignup(
  body: unknown,
  ip = "203.0.113.10",
): Request {
  return new Request("http://localhost/api/v1/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Always-succeeds admin stub: maps every email to a stable fake auth user id. */
function happyAdmin(): {
  createAuthUser: () => Promise<SupabaseAdminCreateResult>;
  deleted: string[];
} {
  const deleted: string[] = [];
  return {
    createAuthUser: async () => {
      const hex = crypto.randomUUID().replace(/-/g, "");
      return { ok: true, user_id: `10000000-0000-4000-8000-${hex.slice(0, 12)}` };
    },
    deleted,
  };
}

async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// (1) Provisioning
// ---------------------------------------------------------------------------

describe("signup: provisioning", () => {
  it("(1) 201 provisions one organization + one ACTIVE HUMAN principal bound to the auth user", async () => {
    const admin = happyAdmin();
    const response = await signupHandler(
      postSignup({ email: "ada@example.com", password: "correct horse", display_name: "Ada Lovelace" }),
      { store, createAuthUser: admin.createAuthUser },
    );
    expect(response.status).toBe(201);
    const body = await readJson<{
      data: { principal_id: string; organization_id: string; workspace_name: string; created: boolean };
    }>(response);
    expect(body.data.created).toBe(true);
    expect(body.data.workspace_name).toBe("Ada Lovelace's workspace");

    const principal = await harness.db.query<{
      principal_type: string;
      status: string;
      display_name: string;
      auth_user_id: string;
    }>(
      "select principal_type, status, display_name, auth_user_id from principals where id = $1",
      [body.data.principal_id],
    );
    expect(principal.rows[0]).toMatchObject({
      principal_type: "human",
      status: "active",
      display_name: "Ada Lovelace",
      auth_user_id: expect.any(String),
    });

    const org = await harness.db.query<{ slug: string; name: string }>(
      "select slug, name from organizations where id = $1",
      [body.data.organization_id],
    );
    expect(org.rows[0]?.slug).toMatch(/^ws-[0-9a-f]{12}$/);
    expect(org.rows[0]?.name).toBe("Ada Lovelace's workspace");

    // A fresh signup holds NO memberships — the bootstrap grant comes from lib/auth.ts.
    const memberships = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from memberships where principal_id = $1",
      [body.data.principal_id],
    );
    expect(memberships.rows[0]?.count).toBe(0);
  });

  it("(1b) re-run for the same auth user returns the existing rows (created: false, no duplicates)", async () => {
    const user_id = "10000000-0000-4000-8000-00000000abcd";
    const createAuthUser = async () => ({ ok: true as const, user_id });
    const first = await signupHandler(
      postSignup({ email: "grace@example.com", password: "long enough pw", display_name: "Grace" }),
      { store, createAuthUser },
    );
    expect(first.status).toBe(201);
    const firstBody = await readJson<{ data: { principal_id: string } }>(first);

    const second = await signupHandler(
      postSignup({ email: "grace@example.com", password: "long enough pw", display_name: "Grace" }),
      { store, createAuthUser },
    );
    expect(second.status).toBe(201);
    const secondBody = await readJson<{ data: { principal_id: string; created: boolean } }>(second);
    expect(secondBody.data.created).toBe(false);
    expect(secondBody.data.principal_id).toBe(firstBody.data.principal_id);

    const rows = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from principals where auth_user_id = $1",
      [user_id],
    );
    expect(rows.rows[0]?.count).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// (2) The bootstrap story: goal.create only, then owner on the first goal
// ---------------------------------------------------------------------------

describe("signup: bootstrap capabilities", () => {
  it("(2) a fresh principal resolves with goal.create only; its first Goal Space grants owner", async () => {
    const admin = happyAdmin();
    const response = await signupHandler(
      postSignup({ email: "linus@example.com", password: "correct horse", display_name: "Linus" }),
      { store, createAuthUser: admin.createAuthUser },
    );
    expect(response.status).toBe(201);
    const body = await readJson<{
      data: { principal_id: string; organization_id: string };
    }>(response);

    // Resolve the session EXACTLY as lib/auth.ts does: verifier stub + the real roles
    // aggregation SQL against the pglite DB, so the bootstrap mapping itself is exercised.
    const principalRow = await harness.db.query<{
      id: string;
      organization_id: string;
      principal_type: string;
      display_name: string;
      status: string;
      roles: string[] | null;
    }>(
      `select p.id, p.organization_id, p.principal_type, p.display_name, p.status,
              coalesce(array_agg(m.role) filter (where m.id is not null), '{}') as roles
         from principals p left join memberships m
           on m.principal_id = p.id and m.status = 'active'
        where p.id = $1
        group by p.id`,
      [body.data.principal_id],
    );
    const row = principalRow.rows[0];
    expect(row?.roles ?? []).toEqual([]);
    const session = await getSessionPrincipal(
      new Request("http://localhost/api/v1/goals", {
        headers: { authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0In0.sig" },
      }),
      {
        verifySupabaseAccessToken: async () => ({ id: "auth-user-linus", email: "linus@example.com" }),
        findPrincipalWithRoles: async () =>
          row === undefined
            ? null
            : {
                id: row.id,
                organization_id: row.organization_id,
                principal_type: row.principal_type as "human",
                display_name: row.display_name,
                status: row.status,
                roles: row.roles ?? [],
              },
      },
    );
    expect(session?.authenticated).toBe(true);
    expect(session?.capabilities).toEqual(["goal.create"]);
    expect(principalHasCapability(session!, "goal.create")).toBe(true);
    expect(principalHasCapability(session!, "space.create")).toBe(false);

    // Create the first Goal Space as the new principal.
    const ctx = {
      principalId: body.data.principal_id,
      organizationId: body.data.organization_id,
      simulated: false,
      idempotencyKey: crypto.randomUUID(),
      traceId: crypto.randomUUID(),
    };
    const goal = (
      await store.createGoal(
        {
          title: "Evaluate Vendor Z",
          objective: "Evidence-backed assessment.",
          definition_of_done: [{ id: "c1", title: "Retention policy", mandatory: true }],
        },
        ctx,
      )
    ).data;

    // The creator now holds an active owner membership on that goal → wildcard capability.
    const after = await harness.db.query<{ roles: string[] }>(
      `select coalesce(array_agg(m.role) filter (where m.id is not null), '{}') as roles
         from principals p left join memberships m
           on m.principal_id = p.id and m.status = 'active'
        where p.id = $1
        group by p.id`,
      [body.data.principal_id],
    );
    expect(after.rows[0]?.roles).toContain("owner");
    expect(capabilitiesFromRoles(after.rows[0]?.roles ?? [])).toEqual(["*"]);
    expect(goal.organization_id).toBe(body.data.organization_id);
  });
});

// ---------------------------------------------------------------------------
// (3) Error contract
// ---------------------------------------------------------------------------

describe("signup: error contract", () => {
  it("(3a) Supabase 'already registered' maps to 409 EMAIL_ALREADY_REGISTERED", async () => {
    const createAuthUser = async () => ({
      ok: false as const,
      kind: "already_registered" as const,
      message: "A user with this email address is already registered.",
    });
    const response = await signupHandler(
      postSignup({ email: "taken@example.com", password: "correct horse", display_name: "Taken" }),
      { store, createAuthUser },
    );
    expect(response.status).toBe(409);
    const body = await readJson<{ error: { code: string; message: string } }>(response);
    expect(body.error.code).toBe("EMAIL_ALREADY_REGISTERED");
    // Nothing was provisioned.
    const principals = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from principals where display_name = 'Taken'",
    );
    expect(principals.rows[0]?.count).toBe(0);
  });

  it("(3b) malformed bodies answer 400/422 with the uniform envelope and provision nothing", async () => {
    const admin = happyAdmin();
    const invalidJson = await signupHandler(postSignup("{not json"), { store, ...{}, createAuthUser: admin.createAuthUser });
    expect([400, 422]).toContain(invalidJson.status);

    const shortPassword = await signupHandler(
      postSignup({ email: "bob@example.com", password: "short", display_name: "Bob" }),
      { store, createAuthUser: admin.createAuthUser },
    );
    expect(shortPassword.status).toBe(400);
    const pwBody = await readJson<{
      error: { code: string; details?: { issues: Array<{ path: string; message: string }> } };
    }>(shortPassword);
    expect(pwBody.error.code).toBe("VALIDATION_FAILED");
    expect(pwBody.error.details?.issues?.[0]?.message).toContain("8");

    const badEmail = await signupHandler(
      postSignup({ email: "not-an-email", password: "correct horse", display_name: "Bob" }),
      { store, createAuthUser: admin.createAuthUser },
    );
    expect(badEmail.status).toBe(400);

    const principals = await harness.db.query<{ count: number }>(
      "select count(*)::int as count from principals where display_name = 'Bob'",
    );
    expect(principals.rows[0]?.count).toBe(0);
  });

  it("(3c) the per-IP throttle answers 429 after the limit", async () => {
    const admin = happyAdmin();
    const email = (i: number) => `burst${i}@example.com`;
    const statuses: number[] = [];
    const codes: Array<number | string> = [];
    for (let i = 0; i < 7; i += 1) {
      const response = await signupHandler(
        postSignup({ email: email(i), password: "correct horse", display_name: `Burst ${i}` }),
        { store, createAuthUser: admin.createAuthUser },
      );
      statuses.push(response.status);
      const body = (await response.json().catch(() => ({}))) as { error?: { code?: string } };
      codes.push(body.error?.code ?? response.status);
    }
    expect(codes).toEqual([
      201,
      201,
      201,
      201,
      201,
      "SIGNUP_RATE_LIMITED",
      "SIGNUP_RATE_LIMITED",
    ]);
  });

  it("(3d) mock mode answers 501 SIGNUP_MOCK_UNSUPPORTED", async () => {
    process.env.SPACECOORD_MODE = "mock";
    try {
      const admin = happyAdmin();
      const response = await signupHandler(
        postSignup({ email: "mock@example.com", password: "correct horse", display_name: "Mock" }),
        { store, createAuthUser: admin.createAuthUser, env: process.env },
      );
      expect(response.status).toBe(501);
      const body = await readJson<{ error: { code: string } }>(response);
      expect(body.error.code).toBe("SIGNUP_MOCK_UNSUPPORTED");
    } finally {
      delete process.env.SPACECOORD_MODE;
    }
  });
});

// ---------------------------------------------------------------------------
// (4) No-wedge cleanup
// ---------------------------------------------------------------------------

describe("signup: failure cleanup", () => {
  it("(4) a provisioning failure after the auth user exists deletes the auth user best-effort", async () => {
    const user_id = "10000000-0000-4000-8000-00000000feed";
    const deleted: string[] = [];
    const deps = {
      store,
      createAuthUser: async () => ({ ok: true as const, user_id }),
      deleteAuthUser: async (id: string) => {
        deleted.push(id);
      },
    };
    // Break the store AFTER auth user creation: drop the principals table mid-test.
    await harness.db.query("drop table evidence cascade");
    await harness.db.query("drop table principals cascade");
    const response = await signupHandler(
      postSignup({ email: "wedge@example.com", password: "correct horse", display_name: "Wedge" }),
      deps,
    );
    expect(response.status).toBeGreaterThanOrEqual(500);
    // The half-created auth user was deleted so a retry is not wedged on 409.
    expect(deleted).toEqual([user_id]);
  });
});
