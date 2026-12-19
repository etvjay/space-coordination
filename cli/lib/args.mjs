/**
 * Hand-rolled argv parser (no dependencies). Supports:
 *   --flag value | --flag=value | --flag (boolean) | repeatable flags | positionals | -- | -h/--help
 *
 * Strictness is deliberate: an unknown flag or a missing value is a UsageError (exit 2)
 * rather than a silent surprise — the same "fail loudly, exit stably" behavior operator
 * CLIs such as `droid exec` expose for CI use.
 */

import { UsageError } from "./errors.mjs";

/**
 * @param {string[]} argv
 * @param {{flags?: Record<string, {value?: boolean, repeat?: boolean, alias?: string}>, maxPositionals?: number}} spec
 */
export function parseArgs(argv, spec = {}) {
  const defs = spec.flags ?? {};
  const canonical = new Map();
  for (const [name, def] of Object.entries(defs)) {
    canonical.set(name, name);
    if (def.alias) canonical.set(def.alias, name);
  }

  /** @type {Record<string, unknown>} */
  const flags = {};
  /** @type {string[]} */
  const positionals = [];
  let help = false;

  const store = (name, value) => {
    const def = defs[name];
    if (def.repeat) {
      if (!Array.isArray(flags[name])) flags[name] = [];
      flags[name].push(value);
    } else {
      flags[name] = value;
    }
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h" || token === "--help") {
      help = true;
      continue;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const rawName = eq === -1 ? token.slice(2) : token.slice(2, eq);
    const inlineValue = eq === -1 ? undefined : token.slice(eq + 1);
    if (rawName === "") throw new UsageError(`empty option name in "${token}"`);
    const name = canonical.get(rawName);
    if (name === undefined) throw new UsageError(`unknown option --${rawName}`);
    const def = defs[name];
    if (def.value) {
      let value = inlineValue;
      if (value === undefined) {
        const next = argv[i + 1];
        if (next === undefined || (next.startsWith("-") && next.length > 1)) {
          throw new UsageError(`option --${rawName} requires a value`);
        }
        value = next;
        i += 1;
      }
      store(name, value);
    } else {
      if (inlineValue !== undefined) {
        throw new UsageError(`option --${rawName} does not take a value`);
      }
      store(name, true);
    }
  }

  const max = spec.maxPositionals ?? 0;
  if (positionals.length > max) {
    throw new UsageError(`unexpected argument "${positionals[max]}" (at most ${max} positional argument${max === 1 ? "" : "s"} expected)`);
  }

  return { flags, positionals, help };
}

/** Coerce and validate common flag types. */
export function requiredString(flags, name, label) {
  const value = flags[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new UsageError(`--${name} is required${label ? ` (${label})` : ""}`);
  }
  return value.trim();
}

export function optionalString(flags, name) {
  const value = flags[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export function requiredUuid(flags, name, label) {
  const value = requiredString(flags, name, label);
  if (!isUuid(value)) throw new UsageError(`--${name} must be a UUID${label ? ` (${label})` : ""}`);
  return value;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Same rule the API enforces on path params (lib/api/http.ts isUuid). */
export function isUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function assertUuid(value, label) {
  if (!isUuid(value)) throw new UsageError(`${label} must be a UUID (got "${value}")`);
  return value;
}

export function positiveInt(flags, name, fallback) {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new UsageError(`--${name} must be a positive integer (got "${raw}")`);
  }
  return parsed;
}
