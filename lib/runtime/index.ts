import { createFireworksNexusRuntime, FIREWORKS_NEXUS_RUNTIME_ID } from "./fireworks-nexus";
import {
  createOpenAiCompatibleRuntime,
  loadOpenAiCompatibleConfig,
  OPENAI_COMPATIBLE_RUNTIME_ID,
} from "./openai-compatible";
import { RuntimeConfigError, type ExecutionRuntime, type RuntimeDescriptor } from "./types";

export * from "./types";
export { FIREWORKS_NEXUS_RUNTIME_ID, OPENAI_COMPATIBLE_RUNTIME_ID };
export { createFireworksNexusRuntime } from "./fireworks-nexus";
export { createOpenAiCompatibleRuntime, loadOpenAiCompatibleConfig } from "./openai-compatible";

export const DEFAULT_RUNTIME_ID = FIREWORKS_NEXUS_RUNTIME_ID;
export const RUNTIME_IDS = [FIREWORKS_NEXUS_RUNTIME_ID, OPENAI_COMPATIBLE_RUNTIME_ID] as const;

function read(env: Record<string, string | undefined>, name: string): string {
  return (env[name] ?? "").trim();
}

/** The runtime id used when a caller does not name one: SPACECOORD_RUNTIME, else fireworks-nexus. */
export function defaultRuntimeId(env: Record<string, string | undefined> = process.env): string {
  return read(env, "SPACECOORD_RUNTIME") || DEFAULT_RUNTIME_ID;
}

/** Resolves a runtime adapter by id (or the default). Throws RuntimeConfigError when unknown/unconfigured. */
export function resolveExecutionRuntime(
  env: Record<string, string | undefined> = process.env,
  requestedId?: string,
): ExecutionRuntime {
  const id = (requestedId ?? "").trim() || defaultRuntimeId(env);
  if (id === FIREWORKS_NEXUS_RUNTIME_ID) return createFireworksNexusRuntime(env);
  if (id === OPENAI_COMPATIBLE_RUNTIME_ID) return createOpenAiCompatibleRuntime(env);
  throw new RuntimeConfigError("RUNTIME_UNKNOWN", `Unknown execution runtime "${id}".`, 422, {
    runtime_id: id,
    known_runtimes: [...RUNTIME_IDS],
  });
}

/** Secret-free list of the runtime adapters this deployment knows about (GET /api/v1/runtimes). */
export function listExecutionRuntimes(
  env: Record<string, string | undefined> = process.env,
): { default_runtime: string; runtimes: RuntimeDescriptor[] } {
  const defaultId = defaultRuntimeId(env);
  const fireworksConfigured = read(env, "FIREWORKS_API_KEY") !== "";
  const { config, missing } = loadOpenAiCompatibleConfig(env);
  return {
    default_runtime: defaultId,
    runtimes: [
      {
        id: FIREWORKS_NEXUS_RUNTIME_ID,
        provider: "fireworks",
        label: "Fireworks Nexus (auto router)",
        model: read(env, "FIREWORKS_MODEL") || "auto",
        configured: fireworksConfigured,
        is_default: defaultId === FIREWORKS_NEXUS_RUNTIME_ID,
        note: fireworksConfigured ? null : "FIREWORKS_API_KEY is not set on this deployment.",
      },
      {
        id: OPENAI_COMPATIBLE_RUNTIME_ID,
        provider: config.provider,
        label: config.label,
        model: config.model || "(not configured)",
        configured: missing.length === 0,
        is_default: defaultId === OPENAI_COMPATIBLE_RUNTIME_ID,
        note:
          missing.length === 0
            ? null
            : `Set ${missing.join(", ")} to enable this runtime. Base URL is ${
                config.baseUrl === "" ? "not set" : "set"
              }.`,
      },
    ],
  };
}
