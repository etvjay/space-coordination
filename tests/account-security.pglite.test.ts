/**
 * Account security — email verification gate, single-use tokens, recovery codes, and the
 * HTTP handlers for forgot / reset / change / verify / resend / session.
 *
 * Store-level tests run against the real migrations through pglite. Handler tests inject the
 * Supabase Auth admin calls (updatePassword / verifyPassword) and the mail transport, so no
 * network is touched and the assertions are about our contract:
 *   - a freshly provisioned (unverified) account can create ONE Goal Space, a second one
 *     answers 403 EMAIL_VERIFICATION_REQUIRED until the email is verified;
 *   - auth tokens are single-use and expire;
 *   - recovery codes are single-use, case/format tolerant, and bound to the email;
 *   - forgot-password answers 202 for unknown and known addresses alike;
 *   - reset works with an emailed token OR an email + recovery code;
 *   - change-password requires the current password (403 CURRENT_PASSWORD_INVALID otherwise).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  changePasswordHandler,
  forgotPasswordHandler,
  generateRecoveryCodes,
  hashSecret,
  issueRecoveryCodesHandler,
  normalizeRecoveryCode,
  resetAccountRateLimiter,
  resetPasswordHandler,
  resendVerificationHandler,
  sessionHandler,
  verifyEmailHandler,
  type UpdatePasswordFn,
  type VerifyPasswordFn,
} from "../lib/api/account-handlers";
import { signupHandler } from "../lib/api/signup-handlers";
import type { SessionPrincipal } from "../lib/auth";
import { createLiveStore } from "../lib/store/live-store";
import {
  asAccountProvisioningStore,
  asAccountSecurityStore,
  StoreError,
  type AccountProvisioningStore,
  type AccountSecurityStore,
  type CommandContext,
  type SpaceCoordStore,
} from "../lib/store/types";
import { createPgliteHarness, seedBasePrincipals, TEST_ORG_ID, TEST_OWNER_ID, type PgliteHarness } from "./helpers/pglite";

const LIVE_MODE_ENV: Record<string, string | undefined> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://unit-test.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "unit-test-anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role-key",
  FIREWORKS_API_KEY: "unit-test-fireworks-key",
  DATABASE_URL: "postgres://unit-test:unit-test@localhost:5432/unit_test",
  // Mail delivery configured (the transport is injected in these tests).
  RESEND_API_KEY: "unit-test-resend-key",
  EMAIL_FROM: "SpaceCoord <noreply@unit-test.example>",
};

const TOUCHED_ENV_KEYS = ["SPACECOORD_MODE", ...Object.keys(LIVE_MODE_ENV)];
let savedEnv: Record<string, string | undefined> = {};

let harness: PgliteHarness;
let store: SpaceCoordStore;
let accountStore: AccountProvisioningStore;
let securityStore: AccountSecurityStore;

function ctx(principalId: string, organizationId: string): CommandContext {
  return {
    principalId,
    organizationId,
    simulated: false,
    idempotencyKey: crypto.randomUUID(),
    traceId: crypto.randomUUID(),
  };
}

const GOAL_INPUT = {
  title: "Verification goal",
  objective: "Prove the email-verification gate.",
  definition_of_done: [{ id: "c1", title: "Criterion one", mandatory: true }],
};

async function provisionFresh(email: string) {
  return accountStore.provisionAccount({
    auth_user_id: crypto.randomUUID(),
    email,
    display_name: "Fresh Human",
  });
}

function principalFor(provisioned: { principal_id: string; organization_id: string }, email: string): SessionPrincipal {
  return {
    principalId: provisioned.principal_id,
    organizationId: provisioned.organization_id,
    principalType: "human",
    displayName: "Fresh Human",
    simulated: false,
    authenticated: true,
    capabilities: ["goal.create"],
    grants: [],
    email,
  } as SessionPrincipal & { email: string };
}

function jsonRequest(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  savedEnv = {};
  for (const key of TOUCHED_ENV_KEYS) savedEnv[key] = process.env[key];
  delete process.env.SPACECOORD_MODE;
  for (const [key, value] of Object.entries(LIVE_MODE_ENV)) process.env[key] = value;
  resetAccountRateLimiter();

  harness = await createPgliteHarness();
  await seedBasePrincipals(harness.db);
  store = createLiveStore(harness.db);
  accountStore = asAccountProvisioningStore(store) as AccountProvisioningStore;
  securityStore = asAccountSecurityStore(store) as AccountSecurityStore;
});

afterEach(async () => {
  for (const key of TOUCHED_ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await harness.close();
});

describe("account security: store", () => {
  it("stores the signup email, gates the second Goal Space, and unlocks it on verification", async () => {
    const provisioned = await provisionFresh("fresh@example.test");
    const identity = await securityStore.findAccountByEmail("fresh@example.test");
    expect(identity).not.toBeNull();
    expect(identity!.principal_id).toBe(provisioned.principal_id);
    expect(identity!.email_verified_at).toBeNull();
    expect(await securityStore.findAccountByEmail("FRESH@example.test")).not.toBeNull();

    const fresh = ctx(provisioned.principal_id, provisioned.organization_id);
    const first = await store.createGoal(GOAL_INPUT, fresh);
    expect(first.data.organization_id).toBe(provisioned.organization_id);

    // Second Goal Space before verification: 403 EMAIL_VERIFICATION_REQUIRED.
    await expect(store.createGoal(GOAL_INPUT, { ...fresh, idempotencyKey: crypto.randomUUID() })).rejects.toMatchObject({
      code: "EMAIL_VERIFICATION_REQUIRED",
      httpStatus: 403,
    });

    // Verification token: single use, then the gate opens.
    const token = "verify-token-0123456789abcdef";
    await securityStore.createAuthToken({
      principal_id: provisioned.principal_id,
      organization_id: provisioned.organization_id,
      purpose: "email_verification",
      token_hash: hashSecret(token),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    const owner = await securityStore.consumeAuthToken("email_verification", hashSecret(token));
    expect(owner).toEqual({
      principal_id: provisioned.principal_id,
      organization_id: provisioned.organization_id,
    });
    // Replay: null.
    expect(await securityStore.consumeAuthToken("email_verification", hashSecret(token))).toBeNull();
    // Wrong purpose: null.
    const token2 = "verify-token-0123456789abcde2";
    await securityStore.createAuthToken({
      principal_id: provisioned.principal_id,
      organization_id: provisioned.organization_id,
      purpose: "email_verification",
      token_hash: hashSecret(token2),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(await securityStore.consumeAuthToken("password_reset", hashSecret(token2))).toBeNull();

    expect(await securityStore.markEmailVerified(owner!.principal_id, owner!.organization_id)).toBe(true);
    expect(await securityStore.markEmailVerified(owner!.principal_id, owner!.organization_id)).toBe(false);

    const second = await store.createGoal(GOAL_INPUT, { ...fresh, idempotencyKey: crypto.randomUUID() });
    expect(second.data.organization_id).toBe(provisioned.organization_id);
    expect(await securityStore.countOwnedGoals(provisioned.principal_id, provisioned.organization_id)).toBe(2);
  });

  it("expires tokens and consumes recovery codes exactly once", async () => {
    const provisioned = await provisionFresh("codes@example.test");
    const expired = "expired-token-0123456789abcdef";
    await securityStore.createAuthToken({
      principal_id: provisioned.principal_id,
      organization_id: provisioned.organization_id,
      purpose: "password_reset",
      token_hash: hashSecret(expired),
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    expect(await securityStore.consumeAuthToken("password_reset", hashSecret(expired))).toBeNull();

    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    await securityStore.replaceRecoveryCodes(
      provisioned.principal_id,
      provisioned.organization_id,
      codes.map((code) => hashSecret(normalizeRecoveryCode(code))),
    );
    // Lowercase, no dash: normalized to the same code.
    const owner = await securityStore.consumeRecoveryCode(
      "codes@example.test",
      hashSecret(normalizeRecoveryCode(codes[0]!.toLowerCase().replace("-", ""))),
    );
    expect(owner).toEqual({
      principal_id: provisioned.principal_id,
      organization_id: provisioned.organization_id,
    });
    // Same code again: consumed.
    expect(
      await securityStore.consumeRecoveryCode("codes@example.test", hashSecret(normalizeRecoveryCode(codes[0]!))),
    ).toBeNull();
    // A code with the wrong email: null.
    expect(
      await securityStore.consumeRecoveryCode("other@example.test", hashSecret(normalizeRecoveryCode(codes[1]!))),
    ).toBeNull();
    // Replacing codes invalidates the old set.
    const next = generateRecoveryCodes();
    await securityStore.replaceRecoveryCodes(
      provisionedPrincipal(provisioned),
      provisioned.organization_id,
      next.map((code) => hashSecret(normalizeRecoveryCode(code))),
    );
    expect(
      await securityStore.consumeRecoveryCode("codes@example.test", hashSecret(normalizeRecoveryCode(codes[2]!))),
    ).toBeNull();
    expect(
      await securityStore.consumeRecoveryCode("codes@example.test", hashSecret(normalizeRecoveryCode(next[0]!))),
    ).not.toBeNull();
  });
});

function provisionedPrincipal(provisioned: { principal_id: string }): string {
  return provisioned.principal_id;
}

describe("account security: HTTP handlers", () => {
  it("forgot-password answers 202 for unknown and known addresses and only mails a real one", async () => {
    const provisioned = await provisionFresh("known@example.test");
    const sent: string[] = [];
    const sendEmail = async (message: { to: string; subject: string; text: string }) => {
      sent.push(`${message.to}|${message.subject}`);
      return { delivered: true as const, provider: "resend" as const, id: "email-1" };
    };

    const unknown = await forgotPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/forgot", { email: "ghost@example.test" }),
      { store, env: LIVE_MODE_ENV, sendEmail },
    );
    expect(unknown.status).toBe(202);
    const unknownBody = (await unknown.json()) as { data: { accepted: boolean; email_delivery_configured: boolean } };
    expect(unknownBody.data).toEqual({ accepted: true, email_delivery_configured: true });
    expect(sent).toHaveLength(0);

    const known = await forgotPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/forgot", { email: "known@example.test" }),
      { store, env: LIVE_MODE_ENV, sendEmail },
    );
    expect(known.status).toBe(202);
    expect(await known.json()).toMatchObject({ data: { accepted: true, email_delivery_configured: true } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("known@example.test|Reset your SpaceCoord password");

    // Without a mail provider the answer is honest about it and no mail is attempted.
    const unconfigured = await forgotPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/forgot", { email: "known@example.test" }),
      { store, env: { ...LIVE_MODE_ENV, RESEND_API_KEY: "" }, sendEmail },
    );
    expect(unconfigured.status).toBe(202);
    expect(await unconfigured.json()).toMatchObject({ data: { email_delivery_configured: false } });
    expect(sent).toHaveLength(1);

    // Bad body: 400 VALIDATION_FAILED.
    const bad = await forgotPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/forgot", { email: "not-an-email" }),
      { store, env: LIVE_MODE_ENV, sendEmail },
    );
    expect(bad.status).toBe(400);
    expect(provisioned.principal_id).toBeTruthy();
  });

  it("reset-password works with a token and with a recovery code, and rejects bad secrets", async () => {
    const provisioned = await provisionFresh("reset@example.test");
    const authUserId = (await securityStore.getAccountIdentity(provisioned.principal_id, provisioned.organization_id))!
      .auth_user_id;
    const updates: Array<{ id: string; password: string }> = [];
    const updatePassword: UpdatePasswordFn = async (id, password) => {
      updates.push({ id, password });
      return { ok: true };
    };

    // 1. Emailed token path.
    const token = "reset-token-0123456789abcdef";
    await securityStore.createAuthToken({
      principal_id: provisioned.principal_id,
      organization_id: provisioned.organization_id,
      purpose: "password_reset",
      token_hash: hashSecret(token),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    const withToken = await resetPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/reset", { token, password: "new-password-1" }),
      { store, env: LIVE_MODE_ENV, updatePassword },
    );
    expect(withToken.status).toBe(200);
    expect(await withToken.json()).toMatchObject({ data: { reset: true, method: "token" } });
    expect(updates).toEqual([{ id: authUserId!, password: "new-password-1" }]);

    // Replaying the token: 400 AUTH_TOKEN_INVALID.
    const replay = await resetPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/reset", { token, password: "new-password-2" }),
      { store, env: LIVE_MODE_ENV, updatePassword },
    );
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: { code: "AUTH_TOKEN_INVALID" } });

    // 2. Recovery-code path.
    const codes = generateRecoveryCodes();
    await securityStore.replaceRecoveryCodes(
      provisioned.principal_id,
      provisioned.organization_id,
      codes.map((code) => hashSecret(normalizeRecoveryCode(code))),
    );
    const withCode = await resetPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/reset", {
        email: "reset@example.test",
        recovery_code: codes[0]!.toLowerCase(),
        password: "new-password-3",
      }),
      { store, env: LIVE_MODE_ENV, updatePassword },
    );
    expect(withCode.status).toBe(200);
    expect(await withCode.json()).toMatchObject({ data: { reset: true, method: "recovery_code" } });
    expect(updates).toHaveLength(2);

    const badCode = await resetPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/reset", {
        email: "reset@example.test",
        recovery_code: codes[0]!,
        password: "new-password-4",
      }),
      { store, env: LIVE_MODE_ENV, updatePassword },
    );
    expect(badCode.status).toBe(400);
    expect(await badCode.json()).toMatchObject({ error: { code: "RECOVERY_CODE_INVALID" } });

    // 3. Short password: schema rejection before any token is touched.
    const weak = await resetPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/reset", { email: "reset@example.test", recovery_code: codes[1]!, password: "short" }),
      { store, env: LIVE_MODE_ENV, updatePassword },
    );
    expect(weak.status).toBe(400);
    expect(updates).toHaveLength(2);
  });

  it("change-password and recovery-code re-issue require the current password", async () => {
    const provisioned = await provisionFresh("change@example.test");
    const principal = principalFor(provisioned, "change@example.test");
    const updates: string[] = [];
    const updatePassword: UpdatePasswordFn = async (_id, password) => {
      updates.push(password);
      return { ok: true };
    };
    const verifyPassword: VerifyPasswordFn = async (_email, password) =>
      password === "current-password"
        ? { ok: true }
        : { ok: false, kind: "invalid", status: 400, message: "invalid credentials" };

    const wrong = await changePasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/change", {
        current_password: "wrong-password",
        new_password: "new-password-1",
      }),
      { store, env: LIVE_MODE_ENV, principal, updatePassword, verifyPassword },
    );
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ error: { code: "CURRENT_PASSWORD_INVALID" } });
    expect(updates).toHaveLength(0);

    const ok = await changePasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/change", {
        current_password: "current-password",
        new_password: "new-password-1",
      }),
      { store, env: LIVE_MODE_ENV, principal, updatePassword, verifyPassword },
    );
    expect(ok.status).toBe(200);
    expect(updates).toEqual(["new-password-1"]);

    const reissue = await issueRecoveryCodesHandler(
      jsonRequest("http://localhost/api/v1/auth/recovery-codes", { current_password: "current-password" }),
      { store, env: LIVE_MODE_ENV, principal, verifyPassword },
    );
    expect(reissue.status).toBe(200);
    const body = (await reissue.json()) as { data: { recovery_codes: string[]; count: number } };
    expect(body.data.count).toBe(8);
    expect(body.data.recovery_codes).toHaveLength(8);
    // The new set works for a reset.
    const reset = await resetPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/reset", {
        email: "change@example.test",
        recovery_code: body.data.recovery_codes[3]!,
        password: "new-password-9",
      }),
      { store, env: LIVE_MODE_ENV, updatePassword },
    );
    expect(reset.status).toBe(200);
  });

  it("verify-email, resend and the session descriptor", async () => {
    const provisioned = await provisionFresh("verify@example.test");
    const principal = principalFor(provisioned, "verify@example.test");
    const sent: string[] = [];
    const sendEmail = async (message: { to: string }) => {
      sent.push(message.to);
      return { delivered: true as const, provider: "resend" as const, id: "email-2" };
    };

    // Resend before verification: 202 and one mail.
    const resend = await resendVerificationHandler(
      new Request("http://localhost/api/v1/auth/email/resend", { method: "POST" }),
      { store, env: LIVE_MODE_ENV, principal, sendEmail },
    );
    expect(resend.status).toBe(202);
    expect(await resend.json()).toMatchObject({ data: { accepted: true, email_sent: true } });
    expect(sent).toEqual(["verify@example.test"]);

    // Session descriptor before verification.
    const before = await sessionHandler(new Request("http://localhost/api/v1/auth/session"), {
      store,
      env: LIVE_MODE_ENV,
      principal,
    });
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      data: {
        principal_id: provisioned.principal_id,
        organization_id: provisioned.organization_id,
        email: "verify@example.test",
        email_verified: false,
        owned_goals: 0,
      },
    });

    // Verify with a token: 200, then the descriptor flips and resend answers 409.
    const token = "verify-token-0123456789abcdef";
    await securityStore.createAuthToken({
      principal_id: provisioned.principal_id,
      organization_id: provisioned.organization_id,
      purpose: "email_verification",
      token_hash: hashSecret(token),
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    const verified = await verifyEmailHandler(
      jsonRequest("http://localhost/api/v1/auth/email/verify", { token }),
      { store, env: LIVE_MODE_ENV },
    );
    expect(verified.status).toBe(200);
    expect(await verified.json()).toMatchObject({ data: { verified: true, already_verified: false } });

    const after = await sessionHandler(new Request("http://localhost/api/v1/auth/session"), {
      store,
      env: LIVE_MODE_ENV,
      principal,
    });
    expect(await after.json()).toMatchObject({ data: { email_verified: true } });

    const resendAgain = await resendVerificationHandler(
      new Request("http://localhost/api/v1/auth/email/resend", { method: "POST" }),
      { store, env: LIVE_MODE_ENV, principal, sendEmail },
    );
    expect(resendAgain.status).toBe(409);
    expect(await resendAgain.json()).toMatchObject({ error: { code: "EMAIL_ALREADY_VERIFIED" } });

    // Bad token: 400.
    const badToken = await verifyEmailHandler(
      jsonRequest("http://localhost/api/v1/auth/email/verify", { token: "unknown-token-0123456789abcd" }),
      { store, env: LIVE_MODE_ENV },
    );
    expect(badToken.status).toBe(400);
    expect(await badToken.json()).toMatchObject({ error: { code: "AUTH_TOKEN_INVALID" } });

    // Unauthenticated session: 401.
    const anonymous = await sessionHandler(new Request("http://localhost/api/v1/auth/session"), {
      store,
      env: LIVE_MODE_ENV,
      principal: null,
    });
    expect(anonymous.status).toBe(401);
  });

  it("signup returns one-time recovery codes and the verification email status", async () => {
    const sent: string[] = [];
    const response = await signupHandler(
      jsonRequest("http://localhost/api/v1/auth/signup", {
        email: "signup-codes@example.test",
        password: "password-123",
        display_name: "Signup Codes",
      }),
      {
        store,
        env: LIVE_MODE_ENV,
        createAuthUser: async () => ({ ok: true, user_id: crypto.randomUUID() }),
        sendEmail: async (message) => {
          sent.push(message.subject);
          return { delivered: true, provider: "resend", id: "email-3" };
        },
      },
    );
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      data: { recovery_codes: string[] | null; verification_email: string; principal_id: string; organization_id: string };
    };
    expect(body.data.recovery_codes).toHaveLength(8);
    expect(body.data.verification_email).toBe("sent");
    expect(sent).toEqual(["Verify your SpaceCoord email address"]);

    // A code from the signup response resets the password.
    const updates: string[] = [];
    const reset = await resetPasswordHandler(
      jsonRequest("http://localhost/api/v1/auth/password/reset", {
        email: "signup-codes@example.test",
        recovery_code: body.data.recovery_codes![0]!,
        password: "another-password-1",
      }),
      {
        store,
        env: LIVE_MODE_ENV,
        updatePassword: async (_id, password) => {
          updates.push(password);
          return { ok: true };
        },
      },
    );
    expect(reset.status).toBe(200);
    expect(updates).toEqual(["another-password-1"]);
    // And the signup email is stored unverified on the principal.
    const identity = await securityStore.findAccountByEmail("signup-codes@example.test");
    expect(identity?.principal_id).toBe(body.data.principal_id);
    expect(identity?.email_verified_at).toBeNull();
  });
});
