/**
 * Environment-driven configuration for SpaceCoord.
 *
 * Two modes, decided only from environment variables:
 *   - "mock": at least one required live-backend variable is missing. Nothing in the app talks
 *     to Supabase, Fireworks or QStash; the API serves an in-memory, clearly-labelled store and
 *     every screen shows the banner `MOCK MODE — no live backend configured`.
 *   - "live": every required live-backend variable is present.
 *
 * Honest-limits note: this scaffold ships the API contract, the mock store and the route
 * handlers. The Supabase-backed store is NOT implemented yet, so `liveBackendReady` is false
 * and the UI shows `LIVE_MODE_PENDING_BANNER` even when credentials are present. Flip
 * `LIVE_BACKEND_WIRED` only when the real store lands (and remove the banner with it).
 *
 * Secret values are never returned by `getConfig()` — only `*Configured` booleans — so the
 * object can be passed to client components safely.
 */

export const MOCK_MODE_BANNER = "MOCK MODE — no live backend configured";
export const LIVE_MODE_PENDING_BANNER =
  "LIVE ENV DETECTED — Supabase-backed store not wired in this scaffold";

/** Flip to true when the Supabase-backed store replaces lib/store/live-store.ts. */
export const LIVE_BACKEND_WIRED = false;

/**
 * Variables that must all be present before the app leaves mock mode.
 * Names match docs/implementation/01-technical-decisions.md §5 and 11-deployment §3; the QStash
 * token is optional until the queue is adopted (HANDOFF-ADDENDUM-v0.3 §2).
 */
export const REQUIRED_FOR_LIVE = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "FIREWORKS_API_KEY",
] as const;

export const DEFAULT_FIREWORKS_MODEL = "auto";
export const DEFAULT_FIREWORKS_BASE_URL = "https://api.fireworks.ai/inference/v1";
export const DEFAULT_APP_URL = "http://localhost:3000";

export type AppMode = "mock" | "live";

export interface AppConfig {
  mode: AppMode;
  isMock: boolean;
  /** Banner text the UI must display, or null only when a live, wired backend is configured. */
  banner: string | null;
  liveBackendReady: boolean;
  appUrl: string;
  supabaseUrl: string | null;
  supabaseAnonKeyConfigured: boolean;
  supabaseServiceRoleConfigured: boolean;
  fireworksKeyConfigured: boolean;
  fireworksModel: string;
  fireworksBaseUrl: string;
  qstashTokenConfigured: boolean;
  /** Required variable names that are absent (empty in mock mode). */
  missingForLive: string[];
}

function read(env: Record<string, string | undefined>, name: string): string | null {
  const raw = env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function getConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig {
  const supabaseUrl = read(env, "NEXT_PUBLIC_SUPABASE_URL");
  const supabaseAnon = read(env, "NEXT_PUBLIC_SUPABASE_ANON_KEY");
  const serviceRole = read(env, "SUPABASE_SERVICE_ROLE_KEY");
  const fireworksKey = read(env, "FIREWORKS_API_KEY");
  const qstashToken = read(env, "QSTASH_TOKEN");

  const missingForLive: string[] = [];
  if (!supabaseUrl) missingForLive.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!supabaseAnon) missingForLive.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (!serviceRole) missingForLive.push("SUPABASE_SERVICE_ROLE_KEY");
  if (!fireworksKey) missingForLive.push("FIREWORKS_API_KEY");

  // An explicit SPACECOORD_MODE=mock forces mock mode even when every variable is present
  // (useful for a local demo without a backend). It can never force live mode.
  const forcedMock = (read(env, "SPACECOORD_MODE") ?? "").toLowerCase() === "mock";
  const isMock = forcedMock || missingForLive.length > 0;
  const mode: AppMode = isMock ? "mock" : "live";
  const liveBackendReady = !isMock && LIVE_BACKEND_WIRED;

  return {
    mode,
    isMock,
    banner: isMock ? MOCK_MODE_BANNER : liveBackendReady ? null : LIVE_MODE_PENDING_BANNER,
    liveBackendReady,
    appUrl: trimTrailingSlash(read(env, "NEXT_PUBLIC_APP_URL") ?? DEFAULT_APP_URL),
    supabaseUrl: supabaseUrl ? trimTrailingSlash(supabaseUrl) : null,
    supabaseAnonKeyConfigured: supabaseAnon !== null,
    supabaseServiceRoleConfigured: serviceRole !== null,
    fireworksKeyConfigured: fireworksKey !== null,
    fireworksModel: read(env, "FIREWORKS_MODEL") ?? DEFAULT_FIREWORKS_MODEL,
    fireworksBaseUrl: trimTrailingSlash(
      read(env, "FIREWORKS_BASE_URL") ?? DEFAULT_FIREWORKS_BASE_URL,
    ),
    qstashTokenConfigured: qstashToken !== null,
    missingForLive: isMock ? missingForLive : [],
  };
}

export interface PublicConfigSummary {
  mode: AppMode;
  isMock: boolean;
  banner: string | null;
  appUrl: string;
  fireworksModel: string;
  missingForLive: string[];
}

/** Safe to pass from a server component into a client component: no credential values. */
export function publicConfigSummary(config: AppConfig): PublicConfigSummary {
  return {
    mode: config.mode,
    isMock: config.isMock,
    banner: config.banner,
    appUrl: config.appUrl,
    fireworksModel: config.fireworksModel,
    missingForLive: config.missingForLive,
  };
}
