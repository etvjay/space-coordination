/**
 * Membership management — grant / revoke / list through the live store against the real
 * migrations. Complements tests/space-authorization.pglite.test.ts (which seeds memberships
 * with SQL): here the memberships are created through the API surface the console uses, so
 * the escalation rules, duplicate handling, tenant scoping and immediate revocation are
 * exercised end to end at the store boundary.
 *
 * Rules pinned here:
 *   - a goal-wide owner grants a Source-Space-scoped role; the grantee then writes only in
 *     that Source Space (403 FORBIDDEN elsewhere);
 *   - no escalation: a space-scoped space_lead cannot grant goal-wide roles, cannot grant
 *     the owner role, and cannot revoke an owner membership (403 FORBIDDEN);
 *   - a space_lead can grant a lower role inside their own Source Space (contributor);
 *   - duplicate active grant → 409 MEMBERSHIP_ALREADY_EXISTS; unknown email in the org →
 *     404 PRINCIPAL_NOT_FOUND; another tenant's goal → 404 GOAL_NOT_FOUND;
 *   - the last goal-wide owner cannot be revoked (409 FORBIDDEN, reason last_owner);
 *   - revoking a membership takes effect on the grantee's next command;
 *   - listMemberships returns the roster, tenant-scoped.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLiveStore } from "../lib/store/live-store";
import {
  asMembershipStore,
  asExecutionStore,
  StoreError,
  type CommandContext,
  type ExecutionStore,
  type MembershipStore,
  type SpaceCoordStore,
} from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_AGENT_ID,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";

const GOAL_INPUT = {
  title: "Membership goal",
  objective: "Prove the membership management surface.",
  definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
};

const SPACE_INPUT = {
  name: "Membership space",
  purpose: "A Source Space inside the goal.",
  responsibility_statement: "Own this space's work.",
};

let harness: PgliteHarness;
let store: SpaceCoordStore;
let execStore: ExecutionStore;
let membershipStore: MembershipStore;

function ctx(principalId: string, organizationId: string = TEST_ORG_ID): CommandContext {
  return {
    principalId,
    organizationId,
    simulated: false,
    idempotencyKey: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  };
}

function fresh(context: CommandContext): CommandContext {
  return { ...context, idempotencyKey: crypto.randomUUID(), traceId: crypto.randomUUID() };
}

async function expectStoreError(promise: Promise<unknown>, code: string, httpStatus: number) {
  await expect(promise).rejects.toBeInstanceOf(StoreError);
  try {
    await promise;
  } catch (error) {
    const storeError = error as StoreError;
    expect(storeError.code).toBe(code);
    expect(storeError.httpStatus).toBe(httpStatus);
    return storeError;
  }
  throw new Error("expected rejection");
}

async function addHuman(email: string, organizationId: string = TEST_ORG_ID): Promise<string> {
  const principalId = crypto.randomUUID();
  await harness.db.query(
    `insert into principals (id, organization_id, principal_type, display_name, auth_user_id, email, email_verified_at)
     values ($1, $2, 'human', $3, $4, $5, now())`,
    [principalId, organizationId, `Human ${email}`, crypto.randomUUID(), email],
  );
  return principalId;
}

interface World {
  goalId: string;
  space1: string;
  space2: string;
  mandate1: string;
  mandate2: string;
}

async function buildWorld(): Promise<World> {
  const owner = ctx(TEST_OWNER_ID);
  const goal = (await store.createGoal(GOAL_INPUT, fresh(owner))).data;
  const space1 = (await store.createSourceSpace(goal.id, { ...SPACE_INPUT, name: "Space 1" }, fresh(owner))).data;
  const space2 = (await store.createSourceSpace(goal.id, { ...SPACE_INPUT, name: "Space 2" }, fresh(owner))).data;
  const mandate1 = (
    await store.createMandate(goal.id, space1.id, { subject_principal_id: TEST_AGENT_ID }, fresh(owner))
  ).data;
  const mandate2 = (
    await store.createMandate(goal.id, space2.id, { subject_principal_id: TEST_AGENT_ID }, fresh(owner))
  ).data;
  return {
    goalId: goal.id,
    space1: space1.id,
    space2: space2.id,
    mandate1: mandate1.id,
    mandate2: mandate2.id,
  };
}

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  store = createLiveStore(harness.db);
  execStore = asExecutionStore(store) as ExecutionStore;
  membershipStore = asMembershipStore(store) as MembershipStore;
  expect(membershipStore).not.toBeNull();
});

afterEach(async () => {
  await harness.close();
});

describe("memberships: grant, scope and revocation", () => {
  it("grants a Source-Space-scoped role and confines the grantee to that space", async () => {
    const world = await buildWorld();
    const leadId = await addHuman("lead@example.test");
    const owner = ctx(TEST_OWNER_ID);

    const granted = await membershipStore.grantMembership(
      world.goalId,
      { email: "lead@example.test", role: "space_lead", source_space_id: world.space1 },
      fresh(owner),
    );
    expect(granted.data.principal_id).toBe(leadId);
    expect(granted.data.role).toBe("space_lead");
    expect(granted.data.source_space_id).toBe(world.space1);
    expect(granted.data.status).toBe("active");
    expect(granted.data.email).toBe("lead@example.test");

    const lead = ctx(leadId);
    // Inside the granted space: allowed.
    const task = await store.createTask(
      world.goalId,
      world.space1,
      { title: "Lead task", mandate_id: world.mandate1 },
      fresh(lead),
    );
    expect(task.data.source_space_id).toBe(world.space1);

    // Sibling space of the same goal: 403 (not 404 — the caller can see the goal).
    const error = await expectStoreError(
      store.createTask(world.goalId, world.space2, { title: "Other space", mandate_id: world.mandate2 }, fresh(lead)),
      "FORBIDDEN",
      403,
    );
    expect(error.details).toMatchObject({ capability: "task.create", source_space_id: world.space2 });

    // Goal-wide command: needs a goal-wide membership.
    await expectStoreError(
      store.createSourceSpace(world.goalId, { ...SPACE_INPUT, name: "Third space" }, fresh(lead)),
      "FORBIDDEN",
      403,
    );

    // The roster lists the owner membership and the new grant.
    const roster = await membershipStore.listMemberships(world.goalId, TEST_ORG_ID);
    expect(roster.map((m) => `${m.role}:${m.source_space_id === null ? "goal" : "space"}`).sort()).toEqual([
      "owner:goal",
      "space_lead:space",
    ]);
  });

  it("refuses privilege escalation and protects the last goal-wide owner", async () => {
    const world = await buildWorld();
    const leadId = await addHuman("lead2@example.test");
    const contributorId = await addHuman("contributor@example.test");
    const owner = ctx(TEST_OWNER_ID);
    await membershipStore.grantMembership(
      world.goalId,
      { email: "lead2@example.test", role: "space_lead", source_space_id: world.space1 },
      fresh(owner),
    );
    const lead = ctx(leadId);

    // Goal-wide grant from a space-scoped member: no coverage for the whole goal.
    await expectStoreError(
      membershipStore.grantMembership(
        world.goalId,
        { email: "contributor@example.test", role: "contributor", source_space_id: null },
        fresh(lead),
      ),
      "FORBIDDEN",
      403,
    );

    // Granting the owner role (wildcard capabilities) from a space_lead: escalation.
    const escalation = await expectStoreError(
      membershipStore.grantMembership(
        world.goalId,
        { email: "contributor@example.test", role: "owner", source_space_id: world.space1 },
        fresh(lead),
      ),
      "FORBIDDEN",
      403,
    );
    expect(escalation.details).toMatchObject({ reason: "role_escalation", role: "owner" });

    // A lower role inside the lead's own space: allowed.
    const lower = await membershipStore.grantMembership(
      world.goalId,
      { email: "contributor@example.test", role: "contributor", source_space_id: world.space1 },
      fresh(lead),
    );
    expect(lower.data.principal_id).toBe(contributorId);
    expect(lower.data.granted_by_principal_id).toBe(leadId);

    // The contributor cannot grant anything (no member.grant capability).
    await expectStoreError(
      membershipStore.grantMembership(
        world.goalId,
        { email: "lead2@example.test", role: "observer", source_space_id: world.space1 },
        fresh(ctx(contributorId)),
      ),
      "FORBIDDEN",
      403,
    );

    // A space_lead cannot revoke the goal-wide owner membership.
    const roster = await membershipStore.listMemberships(world.goalId, TEST_ORG_ID);
    const ownerMembership = roster.find((m) => m.role === "owner" && m.source_space_id === null);
    expect(ownerMembership).toBeDefined();
    await expectStoreError(
      membershipStore.revokeMembership(ownerMembership!.id, fresh(lead)),
      "FORBIDDEN",
      403,
    );

    // The owner cannot revoke the last goal-wide owner either.
    const lastOwner = await expectStoreError(
      membershipStore.revokeMembership(ownerMembership!.id, fresh(owner)),
      "FORBIDDEN",
      409,
    );
    expect(lastOwner.details).toMatchObject({ reason: "last_owner" });
  });

  it("answers 409 on duplicates, 404 across tenants, and revocation applies immediately", async () => {
    const world = await buildWorld();
    const leadId = await addHuman("lead3@example.test");
    const owner = ctx(TEST_OWNER_ID);

    // Unknown email inside the organization.
    await expectStoreError(
      membershipStore.grantMembership(
        world.goalId,
        { email: "nobody@example.test", role: "observer", source_space_id: world.space1 },
        fresh(owner),
      ),
      "PRINCIPAL_NOT_FOUND",
      404,
    );

    // A principal of another organization is not visible: 404, never 403.
    await harness.db.query("insert into organizations (id, name, slug) values ($1, $2, $3)", [
      "20000000-0000-4000-8000-000000000002",
      "Other Org",
      "other-org",
    ]);
    await addHuman("stranger@example.test", "20000000-0000-4000-8000-000000000002");
    await expectStoreError(
      membershipStore.grantMembership(
        world.goalId,
        { email: "stranger@example.test", role: "observer", source_space_id: world.space1 },
        fresh(owner),
      ),
      "PRINCIPAL_NOT_FOUND",
      404,
    );

    // Another tenant's caller cannot grant on this goal: 404 GOAL_NOT_FOUND.
    const stranger = await harness.db.query<{ id: string }>(
      "select id from principals where email = 'stranger@example.test'",
    );
    await expectStoreError(
      membershipStore.grantMembership(
        world.goalId,
        { email: "lead3@example.test", role: "observer", source_space_id: world.space1 },
        fresh(ctx(stranger.rows[0]!.id, "20000000-0000-4000-8000-000000000002")),
      ),
      "GOAL_NOT_FOUND",
      404,
    );

    const grant = await membershipStore.grantMembership(
      world.goalId,
      { email: "lead3@example.test", role: "space_lead", source_space_id: world.space1 },
      fresh(owner),
    );
    // Duplicate active grant at the same scope.
    await expectStoreError(
      membershipStore.grantMembership(
        world.goalId,
        { email: "lead3@example.test", role: "space_lead", source_space_id: world.space1 },
        fresh(owner),
      ),
      "MEMBERSHIP_ALREADY_EXISTS",
      409,
    );

    // Positive control: the new space_lead writes inside its space.
    const before = await store.createTask(
      world.goalId,
      world.space1,
      { title: "Before revoke", mandate_id: world.mandate1 },
      fresh(ctx(leadId)),
    );
    expect(before.data.source_space_id).toBe(world.space1);

    // Revocation takes effect on the very next command (no caching).
    const revoked = await membershipStore.revokeMembership(grant.data.id, fresh(owner));
    expect(revoked.data.status).toBe("revoked");
    expect(revoked.data.revoked_at).not.toBeNull();
    await expectStoreError(
      store.createTask(
        world.goalId,
        world.space1,
        { title: "After revoke", mandate_id: world.mandate1 },
        fresh(ctx(leadId)),
      ),
      "FORBIDDEN",
      403,
    );
    await expectStoreError(membershipStore.revokeMembership(grant.data.id, fresh(owner)), "MEMBERSHIP_ALREADY_REVOKED", 409);

    // Cross-tenant read of the roster: 404.
    await expectStoreError(
      membershipStore.listMemberships(world.goalId, "20000000-0000-4000-8000-000000000002"),
      "GOAL_NOT_FOUND",
      404,
    );
  });
});
