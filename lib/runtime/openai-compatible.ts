import { createFireworksClient } from "../fireworks/client";
import { RuntimeConfigError, type ExecutionRuntime } from "./types";

export const OPENAI_COMPATIBLE_RUNTIME_ID = "openai-compatible";

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  provider: string;
  label: string;
}

const REQUIRED_ENV = [
  "SPACECOORD_RUNTIME_OPENAI_BASE_URL",
  "SPACECOORD_RUNTIME_OPENAI_API_KEY",
  "SPACECOORD_RUNTIME_OPENAI_MODEL",
] as const;

function read(env: Record<string, string | undefined>, name: string): string {
  return (env[name] ?? "").trim();
}

/** Reads the OpenAI-compatible runtime configuration from env; null when any required var is missing. */
export function loadOpenAiCompatibleConfig(
  env: Record<string, string | undefined> = process.env,
): { config: OpenAiCompatibleConfig; missing: string[] } {
  const missing = REQUIRED_ENV.filter((name) => read(env, name) === "");
  const config: OpenAiCompatibleConfig = {
    baseUrl: read(env, "SPACECOORD_RUNTIME_OPENAI_BASE_URL").replace(/\/+$/, ""),
    apiKey: read(env, "SPACECOORD_RUNTIME_OPENAI_API_KEY"),
    model: read(env, "SPACECOORD_RUNTIME_OPENAI_MODEL"),
    provider: read(env, "SPACECOORD_RUNTIME_OPENAI_PROVIDER") || "openai-compatible",
    label: read(env, "SPACECOORD_RUNTIME_OPENAI_LABEL") || "OpenAI-compatible runtime",
  };
  return { config, missing };
}

/**
 * A second runtime adapter: any OpenAI Chat Completions-compatible endpoint (vLLM, Ollama,
 * Together, Groq, OpenAI, an internal gateway). It reuses the same protocol client as the
 * Fireworks adapter (structured outputs via response_format json_schema, retries, 60 s budget)
 * pointed at a different base URL, key and model.
 */
export function createOpenAiCompatibleRuntime(
  env: Record<string, string | undefined> = process.env,
): ExecutionRuntime {
  const { config, missing } = loadOpenAiCompatibleConfig(env);
  if (missing.length > 0) {
    throw new RuntimeConfigError(
      "RUNTIME_NOT_CONFIGURED",
      `Runtime "${OPENAI_COMPATIBLE_RUNTIME_ID}" is not configured: set ${missing.join(", ")}.`,
      501,
      { runtime_id: OPENAI_COMPATIBLE_RUNTIME_ID, missing_env: missing },
    );
  }
  const client = createFireworksClient({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    model: config.model,
  });
  return {
    id: OPENAI_COMPATIBLE_RUNTIME_ID,
    provider: config.provider,
    label: config.label,
    model: client.model,
    baseUrl: client.baseUrl,
    chat: client.chat,
  };
}
