import { createFireworksClientFromEnv } from "../fireworks/client";
import type { ExecutionRuntime } from "./types";

export const FIREWORKS_NEXUS_RUNTIME_ID = "fireworks-nexus";

/**
 * The Fireworks Nexus runtime: the OpenAI-compatible Fireworks endpoint with the Nexus router
 * ("auto"), which picks an open-weight serving model per call and reports the served model in
 * the x-firerouter-served-model header.
 */
export function createFireworksNexusRuntime(
  env: Record<string, string | undefined> = process.env,
): ExecutionRuntime {
  const client = createFireworksClientFromEnv(env);
  return {
    id: FIREWORKS_NEXUS_RUNTIME_ID,
    provider: "fireworks",
    label: "Fireworks Nexus (auto router)",
    model: client.model,
    baseUrl: client.baseUrl,
    chat: client.chat,
  };
}
