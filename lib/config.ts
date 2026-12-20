/**
 * Environment-driven configuration for SpaceCoord.
 *
 * Two modes, decided only from environment variables:
 *   - "mock": at least one required live-backend variable is missing. Nothing in the app talks
 *     to Supabase, Fireworks or QStash; the API serves an in-memory, clearly-labelled store and
 *     every screen shows the banner `MOCK MODE — no live backend configured`.
 *   - "live": every required live-backend variable is present.
 *
 * Honest-limits note: Phase 2 wires the Postgres-backed store (DATABASE_URL, `pg` Pool) and
 * document storage resolution. `LIVE_BACKEND_WIRED` is true, so a fully configured live
 * environment shows no mock banner. When DATABASE_URL is present but the database is
 * unreachable the live store fails closed with 503 — it never falls back to the mock store.
 * Session authentication resolves real Supabase Auth users (lib/auth.ts verifies the JWT via
 * /auth/v1/user); the shared demo credential is opt-in via SPACECOORD_DEMO_SESSION_TOKEN and
 * stays disabled unless that env var is explicitly set.
 *
 * Secret values are never returned by `getConfig()` — only `*Configured` booleans — so the
 * object can be passed to client components safely.
 */

export const MOCK_MODE_BANNER = "MOCK MODE — no live backend configured";
export const LIVE_MODE_PENDING_BANNER =
  "LIVE ENV DETECTED — Supabase-backed store not wired in this scaffold";

/** True: lib/store/live-store.ts is the real Postgres-backed implementation. */
export const LIVE_BACKEND_WIRED = true;

/**
 * Variables that must all be present before the app leaves mock mode.
 * Names match docs/implementation/01-technical-decisions.md §5 and 11-deployment §3;
 * DATABASE_URL is the direct Postgres connection used by the live store, and the QStash
 * token is optional until the queue is adopted (HANDOFF-ADDENDUM-v0.3 §2).
 */
export const REQUIRED_FOR_LIVE = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "FIREWORKS_API_KEY",
  "DATABASE_URL",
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
  /** True when DATABASE_URL is set. The value itself is never exposed. */
  databaseUrlConfigured: boolean;
  /** Private Supabase Storage bucket name, or null when unset. */
  supabaseStorageBucket: string | null;
  /** Env-configured directory for the labelled local-disk demo fallback, or null. */
  documentStorageDir: string | null;
  /** True when Supabase Storage OR the labelled disk fallback is configured. */
  storageConfigured: boolean;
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
  const databaseUrl = read(env, "DATABASE_URL");
  const storageBucket = read(env, "SUPABASE_STORAGE_BUCKET");
  const documentStorageDir = read(env, "SPACECOORD_DOCUMENT_DIR");

  const missingForLive: string[] = [];
  if (!supabaseUrl) missingForLive.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!supabaseAnon) missingForLive.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (!serviceRole) missingForLive.push("SUPABASE_SERVICE_ROLE_KEY");
  if (!fireworksKey) missingForLive.push("FIREWORKS_API_KEY");
  if (!databaseUrl) missingForLive.push("DATABASE_URL");

  // An explicit SPACECOORD_MODE=mock forces mock mode even when every variable is present
  // (useful for a local demo without a backend). It can never force live mode.
  const forcedMock = (read(env, "SPACECOORD_MODE") ?? "").toLowerCase() === "mock";
  const isMock = forcedMock || missingForLive.length > 0;
  const mode: AppMode = isMock ? "mock" : "live";
  const liveBackendReady = !isMock && LIVE_BACKEND_WIRED;
  const storageConfigured = Boolean(
    (supabaseUrl && serviceRole && storageBucket) || documentStorageDir,
  );

  return {
    mode,
    isMock,
    banner: isMock ? MOCK_MODE_BANNER : liveBackendReady ? null : LIVE_MODE_PENDING_BANNER,
    liveBackendReady,
    appUrl: trimTrailingSlash(read(env, "NEXT_PUBLIC_APP_URL") ?? DEFAULT_APP_URL),
    supabaseUrl: supabaseUrl ? trimTrailingSlash(supabaseUrl) : null,
    supabaseAnonKeyConfigured: supabaseAnon !== null,
    supabaseServiceRoleConfigured: serviceRole !== null,
    databaseUrlConfigured: databaseUrl !== null,
    supabaseStorageBucket: storageBucket,
    documentStorageDir,
    storageConfigured,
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
