/**
 * HTTP plumbing shared by the /api/v1 route handlers: request ids, response envelopes,
 * JSON body parsing, idempotency-key parsing and deterministic request hashing.
 *
 * Response shapes follow docs/implementation/03-api-and-command-contract.md §5:
 *   success: { data, event?: { event_id, event_seq }, request_id }
 *   error:   { error: { code, message, details? }, request_id }
 */

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import type { ZodError } from "zod";
import { idempotencyKeySchema } from "../validation/schemas";

export const ERROR_CODES = {
  INVALID_JSON: "INVALID_JSON",
  EMPTY_BODY: "EMPTY_BODY",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  INVALID_PATH_PARAM: "INVALID_PATH_PARAM",
  IDEMPOTENCY_KEY_REQUIRED: "IDEMPOTENCY_KEY_REQUIRED",
  IDEMPOTENCY_KEY_INVALID: "IDEMPOTENCY_KEY_INVALID",
  IDEMPOTENCY_KEY_REUSED: "IDEMPOTENCY_KEY_REUSED",
  UNAUTHENTICATED: "UNAUTHENTICATED",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  INTERNAL_ERROR: "INTERNAL_ERROR",
  // Self-serve sign-up (POST /api/v1/auth/signup)
  EMAIL_ALREADY_REGISTERED: "EMAIL_ALREADY_REGISTERED",
  SIGNUP_RATE_LIMITED: "SIGNUP_RATE_LIMITED",
  SIGNUP_MOCK_UNSUPPORTED: "SIGNUP_MOCK_UNSUPPORTED",
  SIGNUP_PROVIDER_FAILED: "SIGNUP_PROVIDER_FAILED",
  // Account security (password reset, email verification)
  EMAIL_VERIFICATION_REQUIRED: "EMAIL_VERIFICATION_REQUIRED",
  AUTH_TOKEN_INVALID: "AUTH_TOKEN_INVALID",
  RECOVERY_CODE_INVALID: "RECOVERY_CODE_INVALID",
  EMAIL_ALREADY_VERIFIED: "EMAIL_ALREADY_VERIFIED",
  CURRENT_PASSWORD_INVALID: "CURRENT_PASSWORD_INVALID",
  PASSWORD_UPDATE_FAILED: "PASSWORD_UPDATE_FAILED",
  ACCOUNT_RATE_LIMITED: "ACCOUNT_RATE_LIMITED",
  ACCOUNT_MOCK_UNSUPPORTED: "ACCOUNT_MOCK_UNSUPPORTED",
} as const;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** Uses a caller-supplied valid x-request-id, otherwise generates one. */
export function getRequestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  if (supplied && isUuid(supplied)) return supplied;
  return crypto.randomUUID();
}

export function jsonResponse(
  body: unknown,
  status: number,
  requestId: string,
  extraHeaders?: Record<string, string>,
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      "x-request-id": requestId,
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  requestId: string,
  details?: Record<string, unknown>,
): NextResponse {
  return jsonResponse(
    {
      error: {
        code,
        message,
        ...(details === undefined ? {} : { details }),
      },
      request_id: requestId,
    },
    status,
    requestId,
  );
}

export type JsonBodyResult =
  | { ok: true; value: unknown }
  | { ok: false; code: "INVALID_JSON" | "EMPTY_BODY"; message: string };

export async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Request body could not be read." };
  }
  if (text.trim() === "") {
    return { ok: false, code: "EMPTY_BODY", message: "Request body is required." };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, code: "INVALID_JSON", message: "Request body is not valid JSON." };
  }
}

export type IdempotencyKeyResult =
  | { ok: true; key: string }
  | { ok: false; code: "IDEMPOTENCY_KEY_REQUIRED" | "IDEMPOTENCY_KEY_INVALID"; message: string };

/** Every mutating command requires an Idempotency-Key header (openapi components.parameters). */
export function readIdempotencyKey(request: Request): IdempotencyKeyResult {
  const raw = request.headers.get("idempotency-key");
  if (raw === null || raw.trim() === "") {
    return {
      ok: false,
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "Idempotency-Key header is required for mutating commands.",
    };
  }
  const parsed = idempotencyKeySchema.safeParse(raw.trim());
  if (!parsed.success) {
    return {
      ok: false,
      code: "IDEMPOTENCY_KEY_INVALID",
      message: "Idempotency-Key header is invalid (8-128 visible ASCII characters).",
    };
  }
  return { ok: true, key: parsed.data };
}

export interface ValidationIssue {
  path: string;
  message: string;
  code: string;
}

export function formatZodIssues(error: ZodError, max = 20): ValidationIssue[] {
  return error.issues.slice(0, max).map((issue) => ({
    path: issue.path.length === 0 ? "(root)" : issue.path.join("."),
    message: issue.message,
    code: issue.code,
  }));
}

/** Deterministic JSON: object keys sorted, undefined omitted. Arrays keep their order. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

/** Stable hash of operation + normalized request body, used for idempotency comparisons. */
export function hashRequest(operation: string, value: unknown): string {
  return createHash("sha256").update(`${operation}\n${stableStringify(value)}`).digest("hex");
}
