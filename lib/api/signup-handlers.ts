/**
 * POST /api/v1/auth/signup — self-serve account creation.
 *
 * Two-phase provisioning, in order:
 *   1. Supabase Auth user via the ADMIN API (server-side service-role key, never exposed to
 *      the browser): POST {SUPABASE_URL}/auth/v1/admin/users with email_confirm: true. We
 *      pre-confirm because the buildathon deployment has no email-sending setup; the
 *      password grant on /signin then works immediately after signup.
 *   2. Store provisioning (live store only): one personal organization + one ACTIVE HUMAN
 *      principal bound to the new auth_user_id, with NO memberships. lib/auth.ts grants that
 *      principal exactly one bootstrap capability — goal.create — and live-store createGoal
 *      writes the creator's owner membership on their first Goal Space, which unlocks the
 *      full role capability set.
 *
 * Error contract (same envelope as every /api/v1 route):
 *   400 INVALID_JSON / EMPTY_BODY            — unreadable body
 *   422 VALIDATION_FAILED                    — email/password/display_name schema
 *   409 EMAIL_ALREADY_REGISTERED             — Supabase reports an existing user
 *   429 SIGNUP_RATE_LIMITED                  — best-effort in-memory per-IP throttle
 *   501 SIGNUP_MOCK_UNSUPPORTED              — mock mode has no Supabase Auth
 *   501 BACKEND_NOT_CONFIGURED               — service-role key missing or store lacks provisioning
 *   502 SIGNUP_PROVIDER_FAILED               — Supabase admin call failed otherwise
 *   500 INTERNAL_ERROR                       — provisioning failed after the auth user existed
 *                                              (the half-created auth user is deleted
 *                                              best-effort so a retry is not wedged)
 *
 * No tokens are returned: sign-in stays a separate, single-sourced step (password grant),
 * exactly what /signin performs.
 */

import { z as zod } from "zod";
import { getConfig } from "../config";
import { getStore } from "../store";
import {
  asAccountProvisioningStore,
  asAccountSecurityStore,
  StoreError,
  type AccountProvisioningStore,
  type SpaceCoordStore,
} from "../store/types";
import { emailDeliveryConfigured, type EmailSender } from "../email";
import {
  generateAuthToken,
  generateRecoveryCodes,
  hashSecret,
  issueVerificationLink,
  normalizeRecoveryCode,
} from "./account-handlers";
import {
  ERROR_CODES,
  errorResponse,
  formatZodIssues,
  getRequestId,
  jsonResponse,
  readJsonBody,
} from "./http";

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

export const signupRequestSchema = zod
  .object({
    email: zod
      .string()
      .trim()
      .min(3)
      .max(254)
      .regex(EMAIL_PATTERN, "must be a valid email address"),
    password: zod
      .string()
      .min(8, "must be at least 8 characters")
      .max(200),
    display_name: zod.string().trim().min(1).max(160),
  })
  .strict();

export type SignupRequest = zod.infer<typeof signupRequestSchema>;

// ---------------------------------------------------------------------------
// Supabase admin user creation (injectable for tests)
// ---------------------------------------------------------------------------

export type SupabaseAdminCreateResult =
  | { ok: true; user_id: string }
  | { ok: false; kind: "already_registered"; message: string }
  | { ok: false; kind: "misconfigured"; message: string }
  | { ok: false; kind: "provider_failed"; status: number; message: string };

type CreateAuthUser = (
  input: SignupRequest,
  env: Record<string, string | undefined>,
) => Promise<SupabaseAdminCreateResult>;

async function createAuthUserDefault(
  input: SignupRequest,
  env: Record<string, string | undefined>,
): Promise<SupabaseAdminCreateResult> {
  const url = (env["NEXT_PUBLIC_SUPABASE_URL"] ?? "").trim().replace(/\/+$/, "");
  const serviceRoleKey = (env["SUPABASE_SERVICE_ROLE_KEY"] ?? "").trim();
  if (url === "" || serviceRoleKey === "") {
    return {
      ok: false,
      kind: "misconfigured",
      message:
        "Sign-up needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the server.",
    };
  }
  let response: Response;
  try {
    response = await fetch(`${url}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: input.email,
        password: input.password,
        email_confirm: true,
        user_metadata: { display_name: input.display_name },
      }),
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
  const payload: unknown = await response.json().catch(() => null);
  const message =
    (payload as { message?: unknown; msg?: unknown; error_description?: unknown })?.message ??
    (payload as { msg?: unknown })?.msg ??
    (payload as { error_description?: unknown })?.error_description;
  if (!response.ok) {
    const text = typeof message === "string" ? message.toLowerCase() : "";
    if (response.status === 422 && text.includes("already")) {
      return {
        ok: false,
        kind: "already_registered",
        message: "A user with this email address is already registered.",
      };
    }
    return {
      ok: false,
      kind: "provider_failed",
      status: response.status,
      message: typeof message === "string" ? message : `Supabase admin call failed (HTTP ${response.status}).`,
    };
  }
  const userId = (payload as { id?: unknown })?.id;
  if (typeof userId !== "string" || userId === "") {
    return {
      ok: false,
      kind: "provider_failed",
      status: response.status,
      message: "Supabase admin call returned no user id.",
    };
  }
  return { ok: true, user_id: userId };
}

/** Best-effort cleanup: delete a half-provisioned auth user so a retry is not wedged. */
async function deleteAuthUserDefault(
  authUserId: string,
  env: Record<string, string | undefined>,
): Promise<void> {
  const url = (env["NEXT_PUBLIC_SUPABASE_URL"] ?? "").trim().replace(/\/+$/, "");
  const serviceRoleKey = (env["SUPABASE_SERVICE_ROLE_KEY"] ?? "").trim();
  if (url === "" || serviceRoleKey === "") return;
  try {
    await fetch(`${url}/auth/v1/admin/users/${authUserId}`, {
      method: "DELETE",
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
      cache: "no-store",
    });
  } catch {
    // Best-effort only: the caller already holds the original error.
  }
}

// ---------------------------------------------------------------------------
// Best-effort per-IP rate limiter (in-memory; serverless instances are separate,
// so this throttles bursts per instance — Supabase's own signup limits are the backstop)
// ---------------------------------------------------------------------------

const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT = 5;
const signupAttempts = new Map<string, number[]>();

/** Test seam: clears the in-memory throttle state. */
export function resetSignupRateLimiter(): void {
  signupAttempts.clear();
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null && forwarded.trim() !== "") {
    const first = forwarded.split(",")[0];
    return first === undefined ? "unknown" : first.trim();
  }
  return "unknown";
}

function withinRateLimit(ip: string, now: number): boolean {
  const attempts = (signupAttempts.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (attempts.length >= RATE_LIMIT) {
    signupAttempts.set(ip, attempts);
    return false;
  }
  attempts.push(now);
  signupAttempts.set(ip, attempts);
  return true;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export interface SignupHandlerDeps {
  store?: SpaceCoordStore;
  sendEmail?: EmailSender;
  createAuthUser?: CreateAuthUser;
  deleteAuthUser?: (authUserId: string, env: Record<string, string | undefined>) => Promise<void>;
  env?: Record<string, string | undefined>;
  now?: () => number;
}

function toErrorHttpResult(error: unknown, requestId: string) {
  if (error instanceof StoreError) {
    return {
      status: error.httpStatus,
      body: {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        request_id: requestId,
      },
    };
  }
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`[api] signup unexpected error request_id=${requestId}: ${message}`);
  return {
    status: 500,
    body: {
      error: { code: ERROR_CODES.INTERNAL_ERROR, message: "Unexpected server error." },
      request_id: requestId,
    },
  };
}

export async function signupHandler(
  request: Request,
  deps: SignupHandlerDeps = {},
): Promise<Response> {
  const requestId = getRequestId(request);
  const env = deps.env ?? process.env;

  // 1. Body + schema.
  const body = await readJsonBody(request);
  if (!body.ok) {
    return errorResponse(400, body.code, body.message, requestId);
  }
  const parsed = signupRequestSchema.safeParse(body.value);
  if (!parsed.success) {
    return errorResponse(400, ERROR_CODES.VALIDATION_FAILED, "Request body failed schema validation.", requestId, {
      issues: formatZodIssues(parsed.error),
    });
  }

  // 2. Mock mode has no Supabase Auth to create accounts in.
  if (getConfig().isMock) {
    return errorResponse(
      501,
      ERROR_CODES.SIGNUP_MOCK_UNSUPPORTED,
      "Sign-up needs the live Supabase Auth deployment; this build runs in mock mode.",
      requestId,
    );
  }

  // 3. Best-effort throttle.
  if (!withinRateLimit(clientIp(request), (deps.now ?? Date.now)())) {
    return errorResponse(
      429,
      ERROR_CODES.SIGNUP_RATE_LIMITED,
      "Too many sign-up attempts from this address; try again later.",
      requestId,
      { limit: RATE_LIMIT, window_minutes: 60 },
    );
  }

  // 4. Supabase Auth user (admin API, server-side key).
  const createAuthUser = deps.createAuthUser ?? createAuthUserDefault;
  const auth = await createAuthUser(parsed.data, env);
  if (!auth.ok) {
    if (auth.kind === "already_registered") {
      return errorResponse(
        409,
        ERROR_CODES.EMAIL_ALREADY_REGISTERED,
        "An account with this email already exists. Sign in instead.",
        requestId,
      );
    }
    if (auth.kind === "misconfigured") {
      return errorResponse(501, "BACKEND_NOT_CONFIGURED", auth.message, requestId);
    }
    return errorResponse(
      502,
      ERROR_CODES.SIGNUP_PROVIDER_FAILED,
      "Creating the account in Supabase Auth failed; nothing was provisioned.",
      requestId,
      { provider_status: auth.status, provider_message: auth.message },
    );
  }

  // 5. Store provisioning: organization + human principal for the new auth user.
  const store: SpaceCoordStore = deps.store ?? getStore();
  const accountStore: AccountProvisioningStore | null = asAccountProvisioningStore(store);
  if (accountStore === null) {
    return errorResponse(
      501,
      "BACKEND_NOT_CONFIGURED",
      "The configured store backend does not implement account provisioning (AccountProvisioningStore); sign-up needs the Postgres live store.",
      requestId,
      { store_kind: store.kind },
    );
  }
  try {
    const provisioned = await accountStore.provisionAccount({
      auth_user_id: auth.user_id,
      email: parsed.data.email,
      display_name: parsed.data.display_name,
    });

    // Account security bootstrap (best effort: a failure here never undoes a provisioned
    // account, it only means the caller must re-issue codes from the console).
    let recoveryCodes: string[] | null = null;
    let verificationEmail: "sent" | "failed" | "unconfigured" = "unconfigured";
    const securityStore = asAccountSecurityStore(store);
    if (securityStore !== null) {
      try {
        recoveryCodes = generateRecoveryCodes();
        await securityStore.replaceRecoveryCodes(
          provisioned.principal_id,
          provisioned.organization_id,
          recoveryCodes.map((code) => hashSecret(normalizeRecoveryCode(code))),
        );
        const issued = await issueVerificationLink({
          accountStore: securityStore,
          identity: {
            principal_id: provisioned.principal_id,
            organization_id: provisioned.organization_id,
            auth_user_id: auth.user_id,
            email: parsed.data.email.trim().toLowerCase(),
            display_name: parsed.data.display_name,
            email_verified_at: null,
          },
          origin: (env["APP_BASE_URL"] ?? "").trim().replace(/\/+$/, "") || new URL(request.url).origin,
          env,
          sendEmail: deps.sendEmail,
          now: deps.now,
          requestId,
        });
        verificationEmail = issued.sent ? "sent" : emailDeliveryConfigured(env) ? "failed" : "unconfigured";
      } catch (error) {
        const message = error instanceof Error ? error.message : "unknown error";
        console.error(`[api] signup security bootstrap failed request_id=${requestId}: ${message}`);
      }
    }
    return jsonResponse(
      {
        data: {
          principal_id: provisioned.principal_id,
          organization_id: provisioned.organization_id,
          workspace_name: `${parsed.data.display_name}'s workspace`,
          email: parsed.data.email,
          created: provisioned.created,
          recovery_codes: recoveryCodes,
          recovery_note:
            "One-time recovery codes for password reset: store them offline now, they are not shown again. Each code works once.",
          verification_email: verificationEmail,
          next: "Sign in with the same email and password to start authoring.",
        },
        request_id: requestId,
      },
      201,
      requestId,
    );
  } catch (error) {
    // The auth user exists but provisioning failed. Delete it best-effort so the caller can
    // retry cleanly instead of being wedged on EMAIL_ALREADY_REGISTERED with no principal.
    const deleteAuthUser = deps.deleteAuthUser ?? deleteAuthUserDefault;
    await deleteAuthUser(auth.user_id, env);
    const mapped = toErrorHttpResult(error, requestId);
    return jsonResponse(mapped.body, mapped.status, requestId);
  }
}
