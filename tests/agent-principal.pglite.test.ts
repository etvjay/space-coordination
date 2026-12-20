/**
 * Agent-principal creation — the self-serve path a new owner needs before issuing a mandate.
 *
 * A stranger who signs up has no agent principal in their organization and no way to learn a
 * principal id. POST /api/v1/goals/{goalId}/agents (store.createAgentPrincipal) closes that gap:
 * the owner names an agent, the API creates an org-scoped agent principal and returns its id,
 * and that id is immediately usable as a mandate subject.
 *
 * Rules pinned here:
 *   - the owner creates an agent principal: row is principal_type='agent', same organization,
 *     auth_user_id null, and an agent_principal.created event is recorded on the goal;
 *   - the returned id is accepted as a mandate subject (createMandate succeeds);
 *   - a human principal id is still refused as a mandate subject (MANDATE_SUBJECT_MUST_BE_AGENT);
 *   - a space-scoped space_lead cannot create an agent principal (403 FORBIDDEN) — the
 *     principal is org-level, so only a goal-wide grant may mint one;
 *   - another tenant's goal answers 404 GOAL_NOT_FOUND;
 *   - replaying the same Idempotency-Key returns the same agent and writes no second row.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLiveStore } from "../lib/store/live-store";
import {
  asMembershipStore,
  StoreError,
  type CommandContext,
  type MembershipStore,
  type SpaceCoordStore,
} from "../lib/store/types";
import {
  createPgliteHarness,
  seedBasePrincipals,
  TEST_ORG_ID,
  TEST_OWNER_ID,
  type PgliteHarness,
} from "./helpers/pglite";

const GOAL_INPUT = {
  title: "Agent principal goal",
  objective: "Prove self-serve agent principal creation.",
  definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
};

const SPACE_INPUT = {
  name: "Agent space",
  purpose: "A Source Space inside the goal.",
  responsibility_statement: "Own this space's work.",
};

let harness: PgliteHarness;
let store: SpaceCoordStore;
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

async function addHuman(email: string): Promise<string> {
  const principalId = crypto.randomUUID();
  await harness.db.query(
    `insert into principals (id, organization_id, principal_type, display_name, auth_user_id, email, email_verified_at)
     values ($1, $2, 'human', $3, $4, $5, now())`,
    [principalId, TEST_ORG_ID, `Human ${email}`, crypto.randomUUID(), email],
  );
  return principalId;
}

async function buildGoal(): Promise<{ goalId: string; spaceId: string }> {
  const owner = ctx(TEST_OWNER_ID);
  const goal = (await store.createGoal(GOAL_INPUT, fresh(owner))).data;
  const space = (await store.createSourceSpace(goal.id, SPACE_INPUT, fresh(owner))).data;
  return { goalId: goal.id, spaceId: space.id };
}

beforeEach(async () => {
  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  store = createLiveStore(harness.db);
  membershipStore = asMembershipStore(store) as MembershipStore;
});

afterEach(async () => {
  await harness.close();
});

describe("agent principals: create and use as a mandate subject", () => {
  it("creates an org-scoped agent principal the owner can address in a mandate", async () => {
    const { goalId, spaceId } = await buildGoal();
    const owner = ctx(TEST_OWNER_ID);

    const created = await store.createAgentPrincipal(
      goalId,
      { display_name: "Vendor review analyst" },
      fresh(owner),
    );
    expect(created.data.principal_type).toBe("agent");
    expect(created.data.organization_id).toBe(TEST_ORG_ID);
    expect(created.data.display_name).toBe("Vendor review analyst");
    expect(created.data.status).toBe("active");
    expect(created.event.event_type).toBe("agent_principal.created");
    expect(created.event.goal_id).toBe(goalId);
    expect(created.event.aggregate_id).toBe(created.data.id);

    const row = await harness.db.query<{ principal_type: string; auth_user_id: string | null; status: string }>(
      "select principal_type, auth_user_id, status from principals where id = $1",
      [created.data.id],
    );
    expect(row.rows[0]).toEqual({ principal_type: "agent", auth_user_id: null, status: "active" });

    const mandate = await store.createMandate(
      goalId,
      spaceId,
      { subject_principal_id: created.data.id },
      fresh(owner),
    );
    expect(mandate.data.subject_principal_id).toBe(created.data.id);
  });

  it("still refuses a human principal as a mandate subject", async () => {
    const { goalId, spaceId } = await buildGoal();
    const humanId = await addHuman("human-subject@example.test");
    await expectStoreError(
      store.createMandate(
        goalId,
        spaceId,
        { subject_principal_id: humanId },
        fresh(ctx(TEST_OWNER_ID)),
      ),
      "MANDATE_SUBJECT_MUST_BE_AGENT",
      422,
    );
  });

  it("denies a space-scoped space_lead (agent principals are org-level)", async () => {
    const { goalId, spaceId } = await buildGoal();
    const leadId = await addHuman("lead@example.test");
    await membershipStore.grantMembership(
      goalId,
      { email: "lead@example.test", role: "space_lead", source_space_id: spaceId },
      fresh(ctx(TEST_OWNER_ID)),
    );
    await expectStoreError(
      store.createAgentPrincipal(goalId, { display_name: "Lead agent" }, fresh(ctx(leadId))),
      "FORBIDDEN",
      403,
    );
  });

  it("answers 404 for another tenant's goal", async () => {
    const { goalId } = await buildGoal();
    const otherOrg = crypto.randomUUID();
    const otherPrincipal = crypto.randomUUID();
    await harness.db.query(
      "insert into organizations (id, name, slug) values ($1, $2, $3)",
      [otherOrg, "Other org", `other-${otherOrg.slice(0, 8)}`],
    );
    await harness.db.query(
      `insert into principals (id, organization_id, principal_type, display_name, auth_user_id, email, email_verified_at)
       values ($1, $2, 'human', 'Other owner', $3, 'other-owner@example.test', now())`,
      [otherPrincipal, otherOrg, crypto.randomUUID()],
    );
    await expectStoreError(
      store.createAgentPrincipal(
        goalId,
        { display_name: "Cross-tenant agent" },
        fresh(ctx(otherPrincipal, otherOrg)),
      ),
      "GOAL_NOT_FOUND",
      404,
    );
  });

  it("replays the same Idempotency-Key without creating a second principal", async () => {
    const { goalId } = await buildGoal();
    const owner = ctx(TEST_OWNER_ID);
    const first = await store.createAgentPrincipal(goalId, { display_name: "Replay agent" }, fresh(owner));
    const replayCtx: CommandContext = {
      ...owner,
      idempotencyKey: crypto.randomUUID(),
      traceId: crypto.randomUUID(),
    };
    const second = await store.createAgentPrincipal(goalId, { display_name: "Replay agent" }, replayCtx);
    expect(second.data.id).not.toBe(first.data.id);

    const third = await store.createAgentPrincipal(goalId, { display_name: "Replay agent" }, replayCtx);
    expect(third.data.id).toBe(second.data.id);

    const count = await harness.db.query<{ n: number }>(
      "select count(*)::int as n from principals where principal_type = 'agent' and display_name = 'Replay agent'",
    );
    expect(count.rows[0]?.n).toBe(2);
  });
});
