/**
 * Account security routes: password reset, password change, email verification, recovery
 * codes and the session descriptor the console reads.
 *
 *   POST /api/v1/auth/password/forgot   {email}                         → 202 (never enumerates)
 *   POST /api/v1/auth/password/reset    {token, password}               → 200
 *                                       {email, recovery_code, password} → 200
 *   POST /api/v1/auth/password/change   {current_password, new_password} → 200 (session)
 *   POST /api/v1/auth/recovery-codes    {current_password}              → 200 (session, new set)
 *   POST /api/v1/auth/email/verify      {token}                         → 200
 *   POST /api/v1/auth/email/resend      (session)                       → 202
 *   GET  /api/v1/auth/session           (session)                       → 200
 *
 * Tokens are 32 random bytes (base64url) delivered only in the link; the database stores
 * sha256 hex digests, single-use, 30-minute TTL. Recovery codes are 8 one-time XXXXX-XXXXX
 * codes shown once at signup (or on regeneration); only their sha256 digests are stored.
 * They are the zero-dependency reset path: they work on a deployment with no mail provider.
 *
 * Delivery is honest: when RESEND_API_KEY is unset the token is still created and the
 * response carries email_delivery_configured: false, so the UI can say so instead of
 * pretending an email went out.
 */

import { createHash, randomBytes } from "node:crypto";
import { z as zod } from "zod";
import { getSessionPrincipal, type SessionPrincipal } from "../auth";
import { getConfig } from "../config";
import { emailDeliveryConfigured, sendEmail as defaultSendEmail, type EmailSender } from "../email";
import { getStore } from "../store";
import {
  asAccountSecurityStore,
  StoreError,
  type AccountIdentityRecord,
  type AccountSecurityStore,
  type AuthTokenPurpose,
  type SpaceCoordStore,
} from "../store/types";
import {
  ERROR_CODES,
  errorResponse,
  formatZodIssues,
  getRequestId,
  jsonResponse,
  readJsonBody,
} from "./http";

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;
const PASSWORD_MIN = 8;
const TOKEN_TTL_MINUTES = 30;
const RECOVERY_CODE_COUNT = 8;

const passwordSchema = zod.string().min(PASSWORD_MIN, "must be at least 8 characters").max(200);
const emailSchema = zod.string().trim().min(3).max(254).regex(EMAIL_PATTERN, "must be a valid email address");

export const forgotPasswordSchema = zod.object({ email: emailSchema }).strict();

export const resetPasswordSchema = zod
  .object({
    token: zod.string().trim().min(20).max(200).optional(),
    email: emailSchema.optional(),
    recovery_code: zod.string().trim().min(8).max(40).optional(),
    password: passwordSchema,
  })
  .strict()
  .refine((value) => value.token !== undefined || (value.email !== undefined && value.recovery_code !== undefined), {
    message: "provide either token, or email with recovery_code",
  });

export const changePasswordSchema = zod
  .object({ current_password: zod.string().min(1).max(200), new_password: passwordSchema })
  .strict();

export const tokenBodySchema = zod.object({ token: zod.string().trim().min(20).max(200) }).strict();
export const currentPasswordSchema = zod.object({ current_password: zod.string().min(1).max(200) }).strict();

// ---------------------------------------------------------------------------
// Token + recovery-code primitives
// ---------------------------------------------------------------------------

export function hashSecret(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateAuthToken(): string {
  return randomBytes(32).toString("base64url");
}

// 32 unambiguous characters; 256 % 32 === 0 so `byte % 32` is uniform.
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    let raw = "";
    for (const byte of randomBytes(10)) raw += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    codes.add(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return [...codes];
}

export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// ---------------------------------------------------------------------------
// Supabase Auth admin / password-grant helpers (injectable for tests)
// ---------------------------------------------------------------------------

export type UpdatePasswordResult =
  | { ok: true }
  | { ok: false; kind: "misconfigured" | "provider_failed"; status: number; message: string };

export type VerifyPasswordResult =
  | { ok: true }
  | { ok: false; kind: "invalid" | "misconfigured" | "provider_failed"; status: number; message: string };

export type UpdatePasswordFn = (
  authUserId: string,
  password: string,
  env: Record<string, string | undefined>,
) => Promise<UpdatePasswordResult>;

export type VerifyPasswordFn = (
  email: string,
  password: string,
  env: Record<string, string | undefined>,
) => Promise<VerifyPasswordResult>;

function supabaseUrl(env: Record<string, string | undefined>): string {
  return (env["NEXT_PUBLIC_SUPABASE_URL"] ?? "").trim().replace(/\/+$/, "");
}

const updatePasswordDefault: UpdatePasswordFn = async (authUserId, password, env) => {
  const url = supabaseUrl(env);
  const serviceRoleKey = (env["SUPABASE_SERVICE_ROLE_KEY"] ?? "").trim();
  if (url === "" || serviceRoleKey === "") {
    return {
      ok: false,
      kind: "misconfigured",
      status: 0,
      message: "Password updates need NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
    };
  }
  let response: Response;
  try {
    response = await fetch(`${url}/auth/v1/admin/users/${encodeURIComponent(authUserId)}`, {
      method: "PUT",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ password }),
      cache: "no-store",
    });
  } catch (error) {
    return {
      ok: false,
      kind: "provider_failed",
      status: 0,
      message: error instanceof Error ? error.message : "network error",
    };
  }
  if (response.ok) return { ok: true };
  const payload: unknown = await response.json().catch(() => null);
  const detail =
    (payload as { message?: unknown; msg?: unknown } | null)?.message ??
    (payload as { msg?: unknown } | null)?.msg;
  return {
    ok: false,
    kind: "provider_failed",
    status: response.status,
    message: typeof detail === "string" ? detail : `provider status ${response.status}`,
  };
};

const verifyPasswordDefault: VerifyPasswordFn = async (email, password, env) => {
  const url = supabaseUrl(env);
  const anonKey = (env["NEXT_PUBLIC_SUPABASE_ANON_KEY"] ?? "").trim();
  if (url === "" || anonKey === "") {
    return {
      ok: false,
      kind: "misconfigured",
      status: 0,
      message: "Password verification needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.",
    };
  }
  let response: Response;
  try {
    response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      cache: "no-store",
    });
  } catch (error) {
    return {
      ok: false,
      kind: "provider_failed",
      status: 0,
      message: error instanceof Error ? error.message : "network error",
    };
  }
  if (response.ok) return { ok: true };
  if (response.status === 400 || response.status === 401) {
    return { ok: false, kind: "invalid", status: response.status, message: "invalid credentials" };
  }
  const payload: unknown = await response.json().catch(() => null);
  const detail =
    (payload as { msg?: unknown; message?: unknown } | null)?.msg ??
    (payload as { message?: unknown } | null)?.message;
  return {
    ok: false,
    kind: "provider_failed",
    status: response.status,
    message: typeof detail === "string" ? detail : `provider status ${response.status}`,
  };
};

// ---------------------------------------------------------------------------
// Best-effort in-memory throttle for the unauthenticated recovery endpoints
// ---------------------------------------------------------------------------

const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const attempts = new Map<string, { count: number; resetAt: number }>();

export function resetAccountRateLimiter(): void {
  attempts.clear();
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function withinRateLimit(scope: string, request: Request, now: number): boolean {
  const ip = `${scope}:${clientIp(request)}`;
  const entry = attempts.get(ip);
  if (entry === undefined || entry.resetAt <= now) {
    attempts.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT) return false;
  entry.count += 1;
  return true;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

export interface AccountHandlerDeps {
  store?: SpaceCoordStore;
  env?: Record<string, string | undefined>;
  now?: () => number;
  sendEmail?: EmailSender;
  updatePassword?: UpdatePasswordFn;
  verifyPassword?: VerifyPasswordFn;
  /** Injected session for tests; otherwise the Bearer token is verified. */
  principal?: SessionPrincipal | null;
}

interface Resolved {
  store: SpaceCoordStore;
  accountStore: AccountSecurityStore | null;
  env: Record<string, string | undefined>;
  requestId: string;
}

function resolve(request: Request, deps: AccountHandlerDeps): Resolved {
  const store = deps.store ?? getStore();
  return {
    store,
    accountStore: asAccountSecurityStore(store),
    env: deps.env ?? process.env,
    requestId: getRequestId(request),
  };
}

function backendNotConfigured(resolved: Resolved): Response {
  return errorResponse(
    501,
    "BACKEND_NOT_CONFIGURED",
    "The configured store backend does not implement account security (AccountSecurityStore); this route needs the Postgres live store.",
    resolved.requestId,
    { store_kind: resolved.store.kind },
  );
}

function mockUnsupported(resolved: Resolved): Response | null {
  if (!getConfig().isMock) return null;
  return errorResponse(
    501,
    "ACCOUNT_MOCK_UNSUPPORTED",
    "Account security needs the live Supabase Auth deployment; this build runs in mock mode.",
    resolved.requestId,
  );
}

function storeError(error: unknown, requestId: string): Response {
  if (error instanceof StoreError) {
    return errorResponse(error.httpStatus, error.code, error.message, requestId, error.details);
  }
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[api] account route unexpected error request_id=${requestId}: ${message}`);
  return errorResponse(500, ERROR_CODES.INTERNAL_ERROR, "Unexpected server error.", requestId);
}

function originOf(request: Request, env: Record<string, string | undefined>): string {
  const configured = (env["APP_BASE_URL"] ?? "").trim().replace(/\/+$/, "");
  if (configured !== "") return configured;
  try {
    return new URL(request.url).origin;
  } catch {
    return "";
  }
}

async function requireSession(
  request: Request,
  deps: AccountHandlerDeps,
  requestId: string,
): Promise<SessionPrincipal | null> {
  if (deps.principal !== undefined) return deps.principal;
  return getSessionPrincipal(request);
}

export interface VerificationLinkInput {
  accountStore: AccountSecurityStore;
  identity: AccountIdentityRecord;
  origin: string;
  env: Record<string, string | undefined>;
  sendEmail?: EmailSender;
  now?: () => number;
  requestId: string;
}

/**
 * Creates a single-use email_verification token for the identity and, when delivery is
 * configured, emails the link. Returns { sent: false } when delivery is not configured
 * (the token still exists; the UI reports delivery is off rather than claiming success).
 */
export async function issueVerificationLink(input: VerificationLinkInput): Promise<{ sent: boolean }> {
  const token = generateAuthToken();
  const expiresAt = new Date((input.now ?? Date.now)() + TOKEN_TTL_MINUTES * 60 * 1000).toISOString();
  await input.accountStore.createAuthToken({
    principal_id: input.identity.principal_id,
    organization_id: input.identity.organization_id,
    purpose: "email_verification" as AuthTokenPurpose,
    token_hash: hashSecret(token),
    expires_at: expiresAt,
  });
  if (!emailDeliveryConfigured(input.env) || input.identity.email === null) return { sent: false };
  const link = `${input.origin}/verify-email?token=${encodeURIComponent(token)}`;
  const delivery = await (input.sendEmail ?? defaultSendEmail)(
    {
      to: input.identity.email,
      subject: "Verify your SpaceCoord email address",
      text: [
        `Hi ${input.identity.display_name},`,
        "",
        "Confirm this address to unlock more than one Goal Space:",
        link,
        "",
        `The link works once and expires in ${TOKEN_TTL_MINUTES} minutes.`,
        "If you did not create a SpaceCoord account, ignore this email.",
      ].join("\n"),
    },
    input.env,
  );
  if (!delivery.delivered) {
    console.error(
      `[api] verification email delivery failed request_id=${input.requestId} provider=${delivery.provider}`,
    );
  }
  return { sent: delivery.delivered };
}

async function issueVerificationEmail(
  resolved: Resolved,
  identity: AccountIdentityRecord,
  request: Request,
  deps: AccountHandlerDeps,
): Promise<{ sent: boolean }> {
  if (resolved.accountStore === null) return { sent: false };
  return issueVerificationLink({
    accountStore: resolved.accountStore,
    identity,
    origin: originOf(request, resolved.env),
    env: resolved.env,
    sendEmail: deps.sendEmail,
    now: deps.now,
    requestId: resolved.requestId,
  });
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/password/forgot
// ---------------------------------------------------------------------------

export async function forgotPasswordHandler(
  request: Request,
  deps: AccountHandlerDeps = {},
): Promise<Response> {
  const resolved = resolve(request, deps);
  const { requestId, env } = resolved;
  const body = await readJsonBody(request);
  if (!body.ok) return errorResponse(400, body.code, body.message, requestId);
  const parsed = forgotPasswordSchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(400, ERROR_CODES.VALIDATION_FAILED, "Request body failed schema validation.", requestId, {
      issues: formatZodIssues(parsed.error),
    });
  }
  const mock = mockUnsupported(resolved);
  if (mock) return mock;
  if (resolved.accountStore === null) return backendNotConfigured(resolved);
  if (!withinRateLimit("forgot", request, (deps.now ?? Date.now)())) {
    return errorResponse(429, ERROR_CODES.ACCOUNT_RATE_LIMITED, "Too many recovery attempts; try again later.", requestId, {
      limit: RATE_LIMIT,
      window_minutes: RATE_WINDOW_MS / 60000,
    });
  }

  const deliveryConfigured = emailDeliveryConfigured(env);
  try {
    const identity = await resolved.accountStore.findAccountByEmail(parsed.data.email);
    if (identity !== null && identity.auth_user_id !== null && deliveryConfigured) {
      const token = generateAuthToken();
      const expiresAt = new Date((deps.now ?? Date.now)() + TOKEN_TTL_MINUTES * 60 * 1000).toISOString();
      await resolved.accountStore.createAuthToken({
        principal_id: identity.principal_id,
        organization_id: identity.organization_id,
        purpose: "password_reset",
        token_hash: hashSecret(token),
        expires_at: expiresAt,
      });
      const link = `${originOf(request, env)}/reset-password?token=${encodeURIComponent(token)}`;
      const delivery = await (deps.sendEmail ?? defaultSendEmail)(
        {
          to: identity.email ?? parsed.data.email,
          subject: "Reset your SpaceCoord password",
          text: [
            `Hi ${identity.display_name},`,
            "",
            "Use this link to choose a new password:",
            link,
            "",
            `The link works once and expires in ${TOKEN_TTL_MINUTES} minutes.`,
            "If you did not ask for a reset, ignore this email; your password is unchanged.",
            "No email? Sign in with your password and use one of your recovery codes instead.",
          ].join("\n"),
        },
        env,
      );
      if (!delivery.delivered) {
        console.error(`[api] reset email delivery failed request_id=${requestId} provider=${delivery.provider}`);
      }
    }
    // Constant answer: whether the address exists, and whether delivery is configured, are
    // not disclosed beyond the deployment-level flag below.
    return jsonResponse(
      { data: { accepted: true, email_delivery_configured: deliveryConfigured }, request_id: requestId },
      202,
      requestId,
    );
  } catch (error) {
    return storeError(error, requestId);
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/password/reset
// ---------------------------------------------------------------------------

export async function resetPasswordHandler(
  request: Request,
  deps: AccountHandlerDeps = {},
): Promise<Response> {
  const resolved = resolve(request, deps);
  const { requestId, env } = resolved;
  const body = await readJsonBody(request);
  if (!body.ok) return errorResponse(400, body.code, body.message, requestId);
  const parsed = resetPasswordSchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(400, ERROR_CODES.VALIDATION_FAILED, "Request body failed schema validation.", requestId, {
      issues: formatZodIssues(parsed.error),
    });
  }
  const mock = mockUnsupported(resolved);
  if (mock) return mock;
  const accountStore = resolved.accountStore;
  if (accountStore === null) return backendNotConfigured(resolved);
  if (!withinRateLimit("reset", request, (deps.now ?? Date.now)())) {
    return errorResponse(429, ERROR_CODES.ACCOUNT_RATE_LIMITED, "Too many recovery attempts; try again later.", requestId, {
      limit: RATE_LIMIT,
      window_minutes: RATE_WINDOW_MS / 60000,
    });
  }

  try {
    let owner: { principal_id: string; organization_id: string } | null = null;
    let method: "token" | "recovery_code" = "token";
    if (parsed.data.token !== undefined) {
      owner = await accountStore.consumeAuthToken("password_reset", hashSecret(parsed.data.token));
      if (owner === null) {
        return errorResponse(
          400,
          ERROR_CODES.AUTH_TOKEN_INVALID,
          "This reset link is invalid, already used or expired. Request a new one, or use a recovery code.",
          requestId,
        );
      }
    } else {
      method = "recovery_code";
      owner = await accountStore.consumeRecoveryCode(
        parsed.data.email ?? "",
        hashSecret(normalizeRecoveryCode(parsed.data.recovery_code ?? "")),
      );
      if (owner === null) {
        return errorResponse(
          400,
          ERROR_CODES.RECOVERY_CODE_INVALID,
          "That email and recovery code do not match an unused code.",
          requestId,
        );
      }
    }

    const identity = await accountStore.getAccountIdentity(owner.principal_id, owner.organization_id);
    if (identity === null || identity.auth_user_id === null) {
      return errorResponse(
        409,
        ERROR_CODES.AUTH_TOKEN_INVALID,
        "This account has no password credential bound to it.",
        requestId,
      );
    }
    const updated = await (deps.updatePassword ?? updatePasswordDefault)(
      identity.auth_user_id,
      parsed.data.password,
      env,
    );
    if (!updated.ok) {
      if (updated.kind === "misconfigured") {
        return errorResponse(501, "BACKEND_NOT_CONFIGURED", updated.message, requestId);
      }
      return errorResponse(
        502,
        ERROR_CODES.PASSWORD_UPDATE_FAILED,
        "The password could not be updated in Supabase Auth.",
        requestId,
        { provider_status: updated.status },
      );
    }
    return jsonResponse({ data: { reset: true, method }, request_id: requestId }, 200, requestId);
  } catch (error) {
    return storeError(error, requestId);
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/password/change (session)
// ---------------------------------------------------------------------------

export async function changePasswordHandler(
  request: Request,
  deps: AccountHandlerDeps = {},
): Promise<Response> {
  const resolved = resolve(request, deps);
  const { requestId, env } = resolved;
  const principal = await requireSession(request, deps, requestId);
  if (principal === null) {
    return errorResponse(401, ERROR_CODES.UNAUTHENTICATED, "A valid session token is required.", requestId);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return errorResponse(400, body.code, body.message, requestId);
  const parsed = changePasswordSchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(400, ERROR_CODES.VALIDATION_FAILED, "Request body failed schema validation.", requestId, {
      issues: formatZodIssues(parsed.error),
    });
  }
  const mock = mockUnsupported(resolved);
  if (mock) return mock;
  const accountStore = resolved.accountStore;
  if (accountStore === null) return backendNotConfigured(resolved);

  try {
    const identity = await accountStore.getAccountIdentity(principal.principalId, principal.organizationId);
    if (identity === null || identity.auth_user_id === null || identity.email === null) {
      return errorResponse(409, "ACCOUNT_NO_PASSWORD", "This principal has no password credential.", requestId);
    }
    const verified = await (deps.verifyPassword ?? verifyPasswordDefault)(
      identity.email,
      parsed.data.current_password,
      env,
    );
    if (!verified.ok) {
      if (verified.kind === "invalid") {
        return errorResponse(403, ERROR_CODES.CURRENT_PASSWORD_INVALID, "The current password is not correct.", requestId);
      }
      if (verified.kind === "misconfigured") {
        return errorResponse(501, "BACKEND_NOT_CONFIGURED", verified.message, requestId);
      }
      return errorResponse(502, ERROR_CODES.PASSWORD_UPDATE_FAILED, "Password verification failed upstream.", requestId, {
        provider_status: verified.status,
      });
    }
    const updated = await (deps.updatePassword ?? updatePasswordDefault)(
      identity.auth_user_id,
      parsed.data.new_password,
      env,
    );
    if (!updated.ok) {
      if (updated.kind === "misconfigured") {
        return errorResponse(501, "BACKEND_NOT_CONFIGURED", updated.message, requestId);
      }
      return errorResponse(502, ERROR_CODES.PASSWORD_UPDATE_FAILED, "The password could not be updated.", requestId, {
        provider_status: updated.status,
      });
    }
    return jsonResponse({ data: { changed: true }, request_id: requestId }, 200, requestId);
  } catch (error) {
    return storeError(error, requestId);
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/recovery-codes (session, re-issue)
// ---------------------------------------------------------------------------

export async function issueRecoveryCodesHandler(
  request: Request,
  deps: AccountHandlerDeps = {},
): Promise<Response> {
  const resolved = resolve(request, deps);
  const { requestId, env } = resolved;
  const principal = await requireSession(request, deps, requestId);
  if (principal === null) {
    return errorResponse(401, ERROR_CODES.UNAUTHENTICATED, "A valid session token is required.", requestId);
  }
  const body = await readJsonBody(request);
  if (!body.ok) return errorResponse(400, body.code, body.message, requestId);
  const parsed = currentPasswordSchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(400, ERROR_CODES.VALIDATION_FAILED, "Request body failed schema validation.", requestId, {
      issues: formatZodIssues(parsed.error),
    });
  }
  const mock = mockUnsupported(resolved);
  if (mock) return mock;
  const accountStore = resolved.accountStore;
  if (accountStore === null) return backendNotConfigured(resolved);

  try {
    const identity = await accountStore.getAccountIdentity(principal.principalId, principal.organizationId);
    if (identity === null || identity.auth_user_id === null || identity.email === null) {
      return errorResponse(409, "ACCOUNT_NO_PASSWORD", "This principal has no password credential.", requestId);
    }
    const verified = await (deps.verifyPassword ?? verifyPasswordDefault)(
      identity.email,
      parsed.data.current_password,
      env,
    );
    if (!verified.ok) {
      if (verified.kind === "invalid") {
        return errorResponse(403, ERROR_CODES.CURRENT_PASSWORD_INVALID, "The current password is not correct.", requestId);
      }
      if (verified.kind === "misconfigured") {
        return errorResponse(501, "BACKEND_NOT_CONFIGURED", verified.message, requestId);
      }
      return errorResponse(502, ERROR_CODES.PASSWORD_UPDATE_FAILED, "Password verification failed upstream.", requestId, {
        provider_status: verified.status,
      });
    }
    const codes = generateRecoveryCodes();
    await accountStore.replaceRecoveryCodes(
      principal.principalId,
      principal.organizationId,
      codes.map((code) => hashSecret(normalizeRecoveryCode(code))),
    );
    return jsonResponse(
      {
        data: {
          recovery_codes: codes,
          count: codes.length,
          note: "These replace any earlier recovery codes and are shown once. Store them offline.",
        },
        request_id: requestId,
      },
      200,
      requestId,
    );
  } catch (error) {
    return storeError(error, requestId);
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/email/verify
// ---------------------------------------------------------------------------

export async function verifyEmailHandler(
  request: Request,
  deps: AccountHandlerDeps = {},
): Promise<Response> {
  const resolved = resolve(request, deps);
  const { requestId } = resolved;
  const body = await readJsonBody(request);
  if (!body.ok) return errorResponse(400, body.code, body.message, requestId);
  const parsed = tokenBodySchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(400, ERROR_CODES.VALIDATION_FAILED, "Request body failed schema validation.", requestId, {
      issues: formatZodIssues(parsed.error),
    });
  }
  const mock = mockUnsupported(resolved);
  if (mock) return mock;
  const accountStore = resolved.accountStore;
  if (accountStore === null) return backendNotConfigured(resolved);
  try {
    const owner = await accountStore.consumeAuthToken("email_verification", hashSecret(parsed.data.token));
    if (owner === null) {
      return errorResponse(
        400,
        ERROR_CODES.AUTH_TOKEN_INVALID,
        "This verification link is invalid, already used or expired. Sign in and request a new one.",
        requestId,
      );
    }
    const transitioned = await accountStore.markEmailVerified(owner.principal_id, owner.organization_id);
    return jsonResponse(
      { data: { verified: true, already_verified: !transitioned }, request_id: requestId },
      200,
      requestId,
    );
  } catch (error) {
    return storeError(error, requestId);
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/email/resend (session)
// ---------------------------------------------------------------------------

export async function resendVerificationHandler(
  request: Request,
  deps: AccountHandlerDeps = {},
): Promise<Response> {
  const resolved = resolve(request, deps);
  const { requestId } = resolved;
  const principal = await requireSession(request, deps, requestId);
  if (principal === null) {
    return errorResponse(401, ERROR_CODES.UNAUTHENTICATED, "A valid session token is required.", requestId);
  }
  const mock = mockUnsupported(resolved);
  if (mock) return mock;
  const accountStore = resolved.accountStore;
  if (accountStore === null) return backendNotConfigured(resolved);
  if (!withinRateLimit("resend", request, (deps.now ?? Date.now)())) {
    return errorResponse(429, ERROR_CODES.ACCOUNT_RATE_LIMITED, "Too many recovery attempts; try again later.", requestId, {
      limit: RATE_LIMIT,
      window_minutes: RATE_WINDOW_MS / 60000,
    });
  }
  try {
    const identity = await accountStore.getAccountIdentity(principal.principalId, principal.organizationId);
    if (identity === null) {
      return errorResponse(404, "PRINCIPAL_NOT_FOUND", "Account not found.", requestId);
    }
    if (identity.email_verified_at !== null) {
      return errorResponse(409, ERROR_CODES.EMAIL_ALREADY_VERIFIED, "This email address is already verified.", requestId);
    }
    const issued = await issueVerificationEmail(resolved, identity, request, deps);
    return jsonResponse(
      {
        data: { accepted: true, email_sent: issued.sent, email_delivery_configured: emailDeliveryConfigured(resolved.env) },
        request_id: requestId,
      },
      202,
      requestId,
    );
  } catch (error) {
    return storeError(error, requestId);
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/auth/session (session descriptor for the console)
// ---------------------------------------------------------------------------

export async function sessionHandler(
  request: Request,
  deps: AccountHandlerDeps = {},
): Promise<Response> {
  const resolved = resolve(request, deps);
  const { requestId } = resolved;
  const principal = await requireSession(request, deps, requestId);
  if (principal === null) {
    return errorResponse(401, ERROR_CODES.UNAUTHENTICATED, "A valid session token is required.", requestId);
  }
  try {
    const identity =
      resolved.accountStore === null
        ? null
        : await resolved.accountStore.getAccountIdentity(principal.principalId, principal.organizationId);
    const ownedGoals =
      resolved.accountStore === null
        ? null
        : await resolved.accountStore.countOwnedGoals(principal.principalId, principal.organizationId);
    return jsonResponse(
      {
        data: {
          principal_id: principal.principalId,
          organization_id: principal.organizationId,
          principal_type: principal.principalType,
          display_name: principal.displayName,
          email: identity?.email ?? null,
          email_verified: identity?.email_verified_at !== null && identity !== null,
          capabilities: [...principal.capabilities],
          grants: (principal.grants ?? []).map((grant) => ({
            goal_id: grant.goalId,
            source_space_id: grant.sourceSpaceId,
            role: grant.role,
          })),
          owned_goals: ownedGoals,
          simulated: principal.simulated,
        },
        request_id: requestId,
      },
      200,
      requestId,
    );
  } catch (error) {
    return storeError(error, requestId);
  }
}
