/**
 * Configuration resolution. Precedence (highest wins), mirroring the FACTORY_API_KEY-style
 * env-first CI convention from Factory's droid exec docs:
 *
 *   1. command-line flags (--url, --timeout, --token, --key)
 *   2. process environment (SPACECOORD_*)
 *   3. --env-file KEY=VALUE file (e.g. the repo's .env.local with NEXT_PUBLIC_SUPABASE_*)
 *   4. --config JSON file (url, supabase_url, supabase_anon_key, demo_token, auth_file, timeout_ms)
 *   5. defaults
 *
 * Secrets never appear in argv in the recommended setup: passwords/tokens come from env
 * files or the environment, and the saved session lives in ~/.spacecoord/auth.json (0600).
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { UsageError } from "./errors.mjs";

export const DEFAULT_URL = "https://space-coordination-chi.vercel.app";
export const DEFAULT_TIMEOUT_MS = 120000;
export const DEFAULT_AUTH_FILE = () => join(homedir(), ".spacecoord", "auth.json");

/**
 * Parse a simple KEY=VALUE env file (the Next.js .env.local format: comments with #,
 * optional `export ` prefix, optional single/double quotes). Returns a flat record.
 */
export function parseEnvFile(text, source) {
  /** @type {Record<string,string>} */
  const out = {};
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice("export ".length) : line;
    const eq = withoutExport.indexOf("=");
    if (eq === -1) {
      throw new UsageError(`${source}:${index + 1}: expected KEY=VALUE, got "${rawLine}"`);
    }
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key === "") {
      throw new UsageError(`${source}:${index + 1}: empty key in "${rawLine}"`);
    }
    out[key] = value;
  }
  return out;
}

function readTextFile(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new UsageError(`cannot read ${path}: ${error.code ?? error.message}`);
  }
}

/** @returns {Record<string, unknown>} */
function readJsonFile(path) {
  const text = readTextFile(path);
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected a JSON object");
    }
    return parsed;
  } catch (error) {
    throw new UsageError(`${path} is not a valid JSON config object: ${error.message}`);
  }
}

function resolvePath(path) {
  return isAbsolute(path) ? path : join(process.cwd(), path);
}

/**
 * @param {{flags: Record<string, unknown>, env?: Record<string, string|undefined>}} input
 */
export function resolveConfig({ flags, env = process.env }) {
  const configPath = typeof flags.config === "string" ? flags.config : undefined;
  const envFilePath = typeof flags["env-file"] === "string" ? flags["env-file"] : undefined;

  const fileConfig = configPath ? readJsonFile(resolvePath(configPath)) : {};
  const envFileValues = envFilePath
    ? parseEnvFile(readTextFile(resolvePath(envFilePath)), envFilePath)
    : {};

  // Effective environment: real env wins over the env-file (explicit beats ambient).
  const effectiveEnv = { ...envFileValues, ...env };

  const pick = (flagName, ...envNames) => {
    const fromFlag = flags[flagName];
    if (typeof fromFlag === "string" && fromFlag.trim() !== "") return fromFlag.trim();
    for (const name of envNames) {
      const value = effectiveEnv[name];
      if (typeof value === "string" && value.trim() !== "") return value.trim();
    }
    return undefined;
  };

  const url = (pick("url", "SPACECOORD_URL") ?? fileConfig.url ?? DEFAULT_URL).replace(/\/+$/, "");

  // The bearer token is attached to every request this CLI makes: never send it over
  // plaintext HTTP to a remote host (security audit F6). Plain http stays allowed for
  // localhost development only.
  const isLocalHttp = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(url);
  if (!/^https:\/\//i.test(url) && !isLocalHttp) {
    throw new UsageError(
      `url must be https:// (plain http is allowed only for localhost); got "${url}"`,
    );
  }

  const timeoutRaw =
    flags.timeout ?? effectiveEnv.SPACECOORD_TIMEOUT ?? fileConfig.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const timeoutMs = Number(timeoutRaw);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new UsageError(`timeout must be a positive integer (got "${String(timeoutRaw)}")`);
  }

  return {
    url,
    timeoutMs,
    idempotencyKey: typeof flags.key === "string" && flags.key.trim() !== "" ? flags.key.trim() : undefined,
    tokenOverride: pick("token", "SPACECOORD_TOKEN"),
    supabaseUrl: (pick(undefined, "SPACECOORD_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL") ??
      fileConfig.supabase_url ?? "").replace(/\/+$/, ""),
    supabaseAnonKey:
      pick(undefined, "SPACECOORD_SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY") ??
      fileConfig.supabase_anon_key ??
      "",
    demoToken: pick(undefined, "SPACECOORD_SUPABASE_DEMO_TOKEN", "SPACECOORD_DEMO_TOKEN") ?? fileConfig.demo_token,
    authFile:
      pick(undefined, "SPACECOORD_AUTH_FILE") ?? fileConfig.auth_file ?? DEFAULT_AUTH_FILE(),
  };
}
