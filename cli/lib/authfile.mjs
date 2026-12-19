/**
 * Session credential storage and Supabase Auth login.
 *
 * The app has no sign-in UI by design: a human obtains a Supabase Auth access token
 * directly (lib/auth.ts verifies the JWT against {SUPABASE_URL}/auth/v1/user with the anon
 * key) and presents it as a Bearer token. This module performs the password grant so an
 * operator never has to hand-roll that call, and persists the result in
 * ~/.spacecoord/auth.json (chmod 600) — never in argv, never in shell history.
 */

import { existsSync, readFileSync } from "node:fs";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DomainError, UsageError } from "./errors.mjs";

/**
 * Reads the saved session. Returns null when absent; a corrupt file is a DomainError so
 * the operator knows to re-login rather than silently losing auth.
 * @returns {Record<string, unknown>|null}
 */
export function readAuthFile(path) {
  if (!existsSync(path)) return null;
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new DomainError("AUTH_FILE_UNREADABLE", `Cannot read ${path}: ${error.message}`);
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected an object");
    }
    return parsed;
  } catch (error) {
    throw new DomainError("AUTH_FILE_CORRUPT", `${path} is not valid JSON: ${error.message}`);
  }
}

/** @param {Record<string, unknown>} data */
export function writeAuthFile(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best-effort hardening (some filesystems refuse chmod); the file was created 0600.
  }
}

export function clearAuthFile(path) {
  if (existsSync(path)) rmSync(path);
}

/**
 * Supabase password grant: POST {url}/auth/v1/token?grant_type=password with the anon key
 * as `apikey` (same verification path the app uses). Returns the normalized session.
 */
export async function loginWithPassword({ email, password, supabaseUrl, anonKey, fetchImpl = globalThis.fetch }) {
  if (!supabaseUrl || !anonKey) {
    throw new UsageError(
      "Supabase credentials are required for password login: set SPACECOORD_SUPABASE_URL and " +
        "SPACECOORD_SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_* via --env-file .env.local, or a --config file)",
    );
  }
  let response;
  try {
    response = await fetchImpl(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anonKey, "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    throw new DomainError("NETWORK_ERROR", `Supabase auth request failed: ${error.message ?? error}`);
  }
  let body;
  try {
    body = await response.json();
  } catch {
    body = { raw: await response.text().catch(() => "") };
  }
  if (!response.ok) {
    const message =
      (body && typeof body === "object" &&
        (body.error_description ?? (body.error && body.error.message) ?? body.msg)) ??
      `HTTP ${response.status}`;
    throw new DomainError("AUTH_LOGIN_FAILED", `Supabase login failed: ${String(message)}`, undefined, response.status);
  }
  if (!body || typeof body.access_token !== "string") {
    throw new DomainError("AUTH_LOGIN_FAILED", "Supabase returned no access_token");
  }
  const expiresAt =
    typeof body.expires_at === "number"
      ? body.expires_at
      : typeof body.expires_in === "number"
        ? Math.floor(Date.now() / 1000) + body.expires_in
        : null;
  return {
    access_token: body.access_token,
    refresh_token: typeof body.refresh_token === "string" ? body.refresh_token : null,
    expires_at: expiresAt,
    email: (body.user && typeof body.user.email === "string" ? body.user.email : email) ?? email,
    kind: "supabase_password",
    saved_at: new Date().toISOString(),
  };
}

/** GET {url}/auth/v1/user — the exact verification the app performs per request. */
export async function verifySupabaseUser({ token, supabaseUrl, anonKey, fetchImpl = globalThis.fetch }) {
  let response;
  try {
    response = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
      method: "GET",
      headers: { apikey: anonKey, authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    return { ok: false, reason: `network error: ${error.message ?? error}` };
  }
  if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
  let body;
  try {
    body = await response.json();
  } catch {
    return { ok: false, reason: "malformed response" };
  }
  if (!body || typeof body.id !== "string") return { ok: false, reason: "malformed response" };
  return { ok: true, user: { id: body.id, email: typeof body.email === "string" ? body.email : null } };
}

/** Decode a JWS compact serialization payload locally (no network, no secret leakage). */
export function decodeJwtPayload(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0 || !/^[A-Za-z0-9_-]+$/.test(part))) {
    return null;
  }
  try {
    const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(normalized, "base64").toString("utf8");
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

/** True when the token is JWT-shaped (same structural prefilter as lib/auth.ts). */
export function isJwtShaped(token) {
  return decodeJwtPayload(token) !== null;
}

export function expiresAtOfSession(session) {
  if (typeof session.expires_at === "number") return session.expires_at;
  const payload = decodeJwtPayload(String(session.access_token ?? ""));
  return payload && typeof payload.exp === "number" ? payload.exp : null;
}
