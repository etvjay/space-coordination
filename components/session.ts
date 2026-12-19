"use client";

/**
 * Browser session store for the SpaceCoord console.
 *
 * What it is: the access token a browser holds after a Supabase Auth password grant
 * (`POST {NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password`), kept in
 * sessionStorage under one key so it dies with the tab. `lib/auth.ts` verifies that same
 * token server-side (`GET /auth/v1/user`, then `principals.auth_user_id`), so nothing here
 * is trusted by the API — the store only decides which controls the UI offers.
 *
 * Honest limits:
 *   - sessionStorage is readable by any script on this origin (no httpOnly cookie); it is a
 *     deliberate buildathon trade-off so the static app needs no auth route.
 *   - There is no refresh-token exchange yet: an expired session shows "session expired"
 *     and the person signs in again. `expires_at` is checked before a token is attached.
 *   - Mock mode (no NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY in the build)
 *     has no Supabase Auth at all. `getSessionPrincipal` in lib/auth.ts resolves every
 *     request to the labelled simulated owner and ignores the bearer token, and the mock
 *     store's principal registry carries no emails or passwords. So in mock mode sign-in
 *     validates the input shape only, stores a clearly-labelled simulated session, and
 *     says so on the page — it never pretends a password was verified.
 */

import { useSyncExternalStore } from "react";

export const SESSION_STORAGE_KEY = "spacecoord.session.v1";

/** Non-JWT marker token for mock-mode sessions; the mock API ignores bearer tokens. */
export const MOCK_SESSION_TOKEN = "mock-simulated-session";

export type SessionMode = "live" | "mock";

export interface StoredSession {
  access_token: string;
  refresh_token: string | null;
  /** Supabase `expires_at` (epoch seconds), or null when the provider did not send one. */
  expires_at: number | null;
  email: string;
  mode: SessionMode;
  /** True for the mock-mode local session; never a real Supabase Auth session. */
  simulated: boolean;
}

/* ------------------------------------------------------------------------- *
 * Build-time Supabase Auth configuration (NEXT_PUBLIC_* is inlined by Next).
 * ------------------------------------------------------------------------- */

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
const SUPABASE_ANON_KEY = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "").trim();

/** "live" when this build can reach Supabase Auth, otherwise "mock". */
export function authMode(): SessionMode {
  return SUPABASE_URL !== "" && SUPABASE_ANON_KEY !== "" ? "live" : "mock";
}

export function supabaseAuthConfigured(): boolean {
  return authMode() === "live";
}

/** The Supabase Auth project URL for this build, or null in mock mode. Never a secret. */
export function supabaseAuthUrl(): string | null {
  return SUPABASE_URL === "" ? null : SUPABASE_URL;
}

/* ------------------------------------------------------------------------- *
 * Store: sessionStorage + a listener set (useSyncExternalStore snapshot is
 * cached by raw string so React sees a stable value between writes).
 * ------------------------------------------------------------------------- */

let snapshotRaw: string | null | undefined;
let snapshotValue: StoredSession | null = null;
const listeners = new Set<() => void>();

function parseSession(raw: string | null): StoredSession | null {
  if (raw === null || raw === "") return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSession> | null;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      typeof parsed.access_token !== "string" ||
      parsed.access_token === "" ||
      typeof parsed.email !== "string"
    ) {
      return null;
    }
    return {
      access_token: parsed.access_token,
      refresh_token: typeof parsed.refresh_token === "string" ? parsed.refresh_token : null,
      expires_at: typeof parsed.expires_at === "number" && Number.isFinite(parsed.expires_at)
        ? parsed.expires_at
        : null,
      email: parsed.email,
      mode: parsed.mode === "live" ? "live" : "mock",
      simulated: parsed.simulated === true,
    };
  } catch {
    return null;
  }
}

function readRaw(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): StoredSession | null {
  const raw = readRaw();
  if (raw === snapshotRaw) return snapshotValue;
  snapshotRaw = raw;
  snapshotValue = parseSession(raw);
  return snapshotValue;
}

function getServerSnapshot(): StoredSession | null {
  return null;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === SESSION_STORAGE_KEY) {
      snapshotRaw = undefined;
      emit();
    }
  });
}

/** The stored session as-is (may be expired). Safe on the server: returns null. */
export function readSession(): StoredSession | null {
  return getSnapshot();
}

export function saveSession(session: StoredSession): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage unavailable (private mode / quota) — the UI will keep asking to sign in.
  }
  snapshotRaw = undefined;
  emit();
}

export function clearSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
  snapshotRaw = undefined;
  emit();
}

/** Sign out: drops the local session. There is no server-side token revocation call. */
export function signOut(): void {
  clearSession();
}

/* ------------------------------------------------------------------------- *
 * Expiry + headers
 * ------------------------------------------------------------------------- */

/** True when the session has no token or its Supabase `expires_at` has passed. */
export function isSessionExpired(session: StoredSession | null): boolean {
  if (session === null) return true;
  if (session.expires_at === null) return false;
  // 5s of clock skew so a token is not attached a moment before it expires.
  return session.expires_at * 1000 <= Date.now() + 5000;
}

/** The Authorization header for a valid session, or {} when signed out/expired. */
export function sessionAuthHeaders(session: StoredSession | null): Record<string, string> {
  if (session === null || isSessionExpired(session)) return {};
  return { Authorization: `Bearer ${session.access_token}` };
}

export interface SessionState {
  session: StoredSession | null;
  /** True once a session exists but its expires_at has passed. */
  expired: boolean;
  /** False during server render and the hydration pass, true in the browser. */
  hydrated: boolean;
}

/** Reactive session state for client components. */
export function useSession(): SessionState {
  const session = useSyncExternalStore(subscribeSession, getSnapshot, getServerSnapshot);
  const hydrated = useSyncExternalStore(
    subscribeSession,
    () => true,
    () => false,
  );
  return { session, expired: session !== null && isSessionExpired(session), hydrated };
}

/* ------------------------------------------------------------------------- *
 * Sign-in: Supabase Auth password grant, or the labelled mock-mode session.
 * ------------------------------------------------------------------------- */

export type SignInResult =
  | { ok: true; session: StoredSession }
  | { ok: false; message: string };

interface SupabaseTokenPayload {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_at?: unknown;
  expires_in?: unknown;
  user?: { email?: unknown } | null;
}

interface SupabaseAuthErrorPayload {
  error?: unknown;
  error_description?: unknown;
  msg?: unknown;
  message?: unknown;
  code?: unknown;
}

/** Pull Supabase's own words out of an error body; never invent one. */
function readAuthErrorMessage(payload: unknown): string | null {
  if (payload === null || typeof payload !== "object") return null;
  const body = payload as SupabaseAuthErrorPayload;
  const description = typeof body.error_description === "string" ? body.error_description.trim() : "";
  if (description !== "") return description;
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (message !== "") return message;
  const msg = typeof body.msg === "string" ? body.msg.trim() : "";
  if (msg !== "") return msg;
  const error = typeof body.error === "string" ? body.error.trim() : "";
  return error === "" ? null : error;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Sign in with email + password.
 *
 * live: POST {NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=password with
 *       `apikey: NEXT_PUBLIC_SUPABASE_ANON_KEY` — the exact grant lib/auth.ts verifies.
 * mock: no Supabase project exists in this build; validate the input shape and store a
 *       labelled simulated session (any email/password works — the mock API ignores it).
 */
export async function signInWithPassword(
  emailInput: string,
  password: string,
): Promise<SignInResult> {
  const email = emailInput.trim();
  if (!EMAIL_PATTERN.test(email)) {
    return { ok: false, message: "Enter an email address (for example name@example.com)." };
  }
  if (password === "") {
    return { ok: false, message: "Enter a password." };
  }

  if (authMode() === "mock") {
    const session: StoredSession = {
      access_token: MOCK_SESSION_TOKEN,
      refresh_token: null,
      expires_at: null,
      email,
      mode: "mock",
      simulated: true,
    };
    saveSession(session);
    return { ok: true, session };
  }

  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password }),
      cache: "no-store",
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail =
        readAuthErrorMessage(payload) ?? `Supabase Auth rejected the sign-in (HTTP ${response.status}).`;
      return { ok: false, message: detail };
    }
    const body = (payload ?? {}) as SupabaseTokenPayload;
    if (typeof body.access_token !== "string" || body.access_token === "") {
      return { ok: false, message: "Supabase Auth returned no access token." };
    }
    let expiresAt: number | null = null;
    if (typeof body.expires_at === "number" && Number.isFinite(body.expires_at)) {
      expiresAt = body.expires_at;
    } else if (typeof body.expires_in === "number" && Number.isFinite(body.expires_in)) {
      expiresAt = Math.floor(Date.now() / 1000) + body.expires_in;
    }
    const userEmail =
      body.user && typeof body.user.email === "string" && body.user.email !== ""
        ? body.user.email
        : email;
    const session: StoredSession = {
      access_token: body.access_token,
      refresh_token: typeof body.refresh_token === "string" ? body.refresh_token : null,
      expires_at: expiresAt,
      email: userEmail,
      mode: "live",
      simulated: false,
    };
    saveSession(session);
    return { ok: true, session };
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : "network error";
    return { ok: false, message: `Could not reach Supabase Auth (${reason}).` };
  }
}
