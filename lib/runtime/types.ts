/**
 * Execution runtimes — the model-serving backends an agent execution can run on.
 *
 * An execution runtime is an OpenAI Chat Completions-compatible endpoint (base URL, key, model)
 * with an identity: `id` (stable, stored on executions.runtime_id), `provider` (stored on
 * executions.provider) and a human label. The runtime is what makes cross-runtime federation
 * possible: a goal can hold executions from more than one runtime, a mandate can restrict which
 * runtimes its agent may use (scope_json.allowed_runtimes), and the ledger, evidence checks,
 * verification and acceptance are runtime-agnostic.
 *
 * Adapters shipped:
 *   - fireworks-nexus    Fireworks Nexus router ("auto"); open-weight only on this account
 *   - openai-compatible  any OpenAI Chat Completions endpoint (vLLM, Ollama, Together, Groq,
 *                        OpenAI, an internal gateway) selected by env vars
 */

import type { FireworksClient } from "../fireworks/client";

export interface ExecutionRuntime {
  /** Stable runtime id recorded on executions.runtime_id (e.g. "fireworks-nexus"). */
  readonly id: string;
  /** Provider name recorded on executions.provider (e.g. "fireworks"). */
  readonly provider: string;
  /** Human label shown in the console and CLI. */
  readonly label: string;
  /** Requested model (e.g. "auto" for the Nexus router). */
  readonly model: string;
  /** Base URL of the OpenAI-compatible endpoint (never a secret). */
  readonly baseUrl: string;
  readonly chat: FireworksClient["chat"];
}

/** Public, secret-free description of a runtime (GET /api/v1/runtimes). */
export interface RuntimeDescriptor {
  id: string;
  provider: string;
  label: string;
  model: string;
  configured: boolean;
  is_default: boolean;
  /** Why a runtime is not selectable right now (e.g. missing env vars); null when configured. */
  note: string | null;
}

export class RuntimeConfigError extends Error {
  readonly code: "RUNTIME_UNKNOWN" | "RUNTIME_NOT_CONFIGURED";
  readonly httpStatus: number;
  readonly details: Record<string, unknown>;

  constructor(
    code: "RUNTIME_UNKNOWN" | "RUNTIME_NOT_CONFIGURED",
    message: string,
    httpStatus: number,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RuntimeConfigError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}
