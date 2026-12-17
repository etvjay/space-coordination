/**
 * Fireworks inference API client for SpaceCoord.
 *
 * Runtime integration per docs/implementation/04-runtime-and-fireworks-integration.md:
 * - Base URL default: https://api.fireworks.ai/inference/v1
 * - Endpoint: POST /chat/completions
 * - Auth: Authorization: Bearer <FIREWORKS_API_KEY> (env only, never logged)
 * - Model: FIREWORKS_MODEL, default "auto" (the router model available on this account)
 * - Structured output: response_format { type: "json_schema", json_schema: { ..., strict: true } }
 *
 * The transport is injectable so unit tests make zero real API calls.
 * Retry policy: only transient network errors, HTTP 429 and 5xx, with bounded exponential
 * backoff + jitter inside a total time budget (default 60 s). Every transport attempt for one
 * logical call reuses the same Idempotency-Key so a retry cannot double-execute the work.
 */

export const DEFAULT_FIREWORKS_BASE_URL = "https://api.fireworks.ai/inference/v1";
export const DEFAULT_FIREWORKS_MODEL = "auto";
export const DEFAULT_TOTAL_BUDGET_MS = 60_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 45_000;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_BASE_BACKOFF_MS = 500;
export const DEFAULT_MAX_BACKOFF_MS = 8_000;

export type JsonSchema = Record<string, unknown>;

export interface JsonSchemaResponseFormat {
  type: "json_schema";
  json_schema: {
    name: string;
    schema: JsonSchema;
    /** Strict mode is always enabled by this client. */
    strict: true;
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface FireworksChatCompletionRequest {
  /** Defaults to the client's configured model (FIREWORKS_MODEL, default "auto"). */
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  response_format?: JsonSchemaResponseFormat;
  /** Optional caller-supplied key; generated once per logical call when omitted. */
  idempotencyKey?: string;
}

export interface FireworksHttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface FireworksHttpResponse {
  status: number;
  /** Header names may be any case; lookup is case-insensitive. */
  headers: Record<string, string>;
  bodyText: string;
}

export type FireworksTransport = (
  request: FireworksHttpRequest,
) => Promise<FireworksHttpResponse>;

export type FireworksErrorCode =
  | "FIREWORKS_MISSING_API_KEY"
  | "FIREWORKS_HTTP_ERROR"
  | "FIREWORKS_HTTP_RETRYABLE"
  | "FIREWORKS_NETWORK_ERROR"
  | "FIREWORKS_TIMEOUT"
  | "FIREWORKS_INVALID_RESPONSE"
  | "FIREWORKS_BUDGET_EXHAUSTED"
  | "FIREWORKS_CONFIG_INVALID";

export class FireworksError extends Error {
  readonly code: FireworksErrorCode;
  readonly retryable: boolean;
  readonly status: number | null;
  readonly attempts: number;
  readonly providerRequestId: string | null;

  constructor(input: {
    code: FireworksErrorCode;
    message: string;
    retryable: boolean;
    status?: number | null;
    attempts?: number;
    providerRequestId?: string | null;
    cause?: unknown;
  }) {
    super(input.message, input.cause === undefined ? undefined : { cause: input.cause });
    this.name = "FireworksError";
    this.code = input.code;
    this.retryable = input.retryable;
    this.status = input.status ?? null;
    this.attempts = input.attempts ?? 0;
    this.providerRequestId = input.providerRequestId ?? null;
  }
}

export class FireworksTransportError extends Error {
  readonly kind: "timeout" | "network";

  constructor(kind: "timeout" | "network", message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "FireworksTransportError";
    this.kind = kind;
  }
}

export interface FireworksUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  /** Provider-reported usage.cost when the response supplies it; never calculated from tokens. */
  costUsd: number | null;
  raw: Record<string, unknown> | null;
}

export interface FireworksChatResult {
  providerRequestId: string | null;
  /** Served model from x-firerouter-served-model response header (fallback: response body model). */
  servedModel: string | null;
  servedModelSource: "header" | "body" | "none";
  requestedModel: string;
  content: string;
  finishReason: string | null;
  usage: FireworksUsage;
  latencyMs: number;
  attempts: number;
  idempotencyKey: string;
}

export interface FireworksClientConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  totalBudgetMs?: number;
  requestTimeoutMs?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  transport?: FireworksTransport;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  now?: () => number;
}

export interface FireworksClient {
  readonly model: string;
  readonly baseUrl: string;
  readonly chat: {
    readonly completions: {
      create(request: FireworksChatCompletionRequest): Promise<FireworksChatResult>;
    };
  };
}

export function jsonSchemaResponseFormat(
  name: string,
  schema: JsonSchema,
): JsonSchemaResponseFormat {
  return {
    type: "json_schema",
    json_schema: {
      name,
      schema,
      strict: true,
    },
  };
}

export interface FireworksEnvConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

/** Reads configuration from env only. The key value is never logged or returned in results. */
export function loadFireworksConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): FireworksEnvConfig {
  const apiKey = (env.FIREWORKS_API_KEY ?? "").trim();
  const baseUrl =
    (env.FIREWORKS_BASE_URL ?? "").trim().replace(/\/+$/, "") ||
    DEFAULT_FIREWORKS_BASE_URL;
  const model = (env.FIREWORKS_MODEL ?? "").trim() || DEFAULT_FIREWORKS_MODEL;
  return { apiKey, baseUrl, model };
}

function getHeader(
  headers: Record<string, string>,
  name: string,
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

function isAbortLike(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError";
}

/**
 * Default transport backed by fetch. Throws FireworksTransportError on timeout/network
 * failure so the retry loop can classify it without inspecting provider bodies.
 */
export function createFetchTransport(
  fetchImpl: typeof fetch = fetch,
): FireworksTransport {
  return async (request: FireworksHttpRequest): Promise<FireworksHttpResponse> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: controller.signal,
      });
      const bodyText = await response.text();
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      return { status: response.status, headers, bodyText };
    } catch (error) {
      if (isAbortLike(error)) {
        throw new FireworksTransportError(
          "timeout",
          `Fireworks request timed out after ${request.timeoutMs} ms`,
          error,
        );
      }
      throw new FireworksTransportError(
        "network",
        "Fireworks request failed at the network layer",
        error,
      );
    } finally {
      clearTimeout(timer);
    }
  };
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function parseUsage(rawUsage: unknown): FireworksUsage {
  if (!rawUsage || typeof rawUsage !== "object" || Array.isArray(rawUsage)) {
    return {
      promptTokens: null,
      completionTokens: null,
      totalTokens: null,
      costUsd: null,
      raw: null,
    };
  }
  const usage = rawUsage as Record<string, unknown>;
  return {
    promptTokens: numberOrNull(usage.prompt_tokens),
    completionTokens: numberOrNull(usage.completion_tokens),
    totalTokens: numberOrNull(usage.total_tokens),
    costUsd: numberOrNull(usage.cost),
    raw: usage,
  };
}

interface ParsedEnvelope {
  providerRequestId: string | null;
  bodyModel: string | null;
  content: string;
  finishReason: string | null;
  usage: FireworksUsage;
}

function parseCompletionEnvelope(bodyText: string, status: number): ParsedEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch (error) {
    throw new FireworksError({
      code: "FIREWORKS_INVALID_RESPONSE",
      message: `Fireworks returned HTTP ${status} with a non-JSON response body`,
      retryable: false,
      status,
      cause: error,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new FireworksError({
      code: "FIREWORKS_INVALID_RESPONSE",
      message: "Fireworks response body is not a JSON object",
      retryable: false,
      status,
    });
  }
  const envelope = parsed as Record<string, unknown>;
  const choices = envelope.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new FireworksError({
      code: "FIREWORKS_INVALID_RESPONSE",
      message: "Fireworks response is missing choices[0]",
      retryable: false,
      status,
    });
  }
  const choice = choices[0] as Record<string, unknown> | null;
  if (!choice || typeof choice !== "object") {
    throw new FireworksError({
      code: "FIREWORKS_INVALID_RESPONSE",
      message: "Fireworks response choices[0] is not an object",
      retryable: false,
      status,
    });
  }
  const message = choice.message;
  if (!message || typeof message !== "object") {
    throw new FireworksError({
      code: "FIREWORKS_INVALID_RESPONSE",
      message: "Fireworks response choices[0].message is missing",
      retryable: false,
      status,
    });
  }
  const contentValue = (message as Record<string, unknown>).content;
  const content = typeof contentValue === "string" ? contentValue : "";
  const finishReasonValue = choice.finish_reason;
  const finishReason =
    typeof finishReasonValue === "string" ? finishReasonValue : null;
  const idValue = envelope.id;
  const modelValue = envelope.model;
  return {
    providerRequestId: typeof idValue === "string" && idValue ? idValue : null,
    bodyModel: typeof modelValue === "string" && modelValue ? modelValue : null,
    content,
    finishReason,
    usage: parseUsage(envelope.usage),
  };
}

function computeBackoffMs(
  attempt: number,
  baseBackoffMs: number,
  maxBackoffMs: number,
  random: () => number,
): number {
  const exponential = Math.min(
    maxBackoffMs,
    baseBackoffMs * 2 ** Math.max(0, attempt - 1),
  );
  const jitterFactor = 0.5 + 0.5 * Math.min(1, Math.max(0, random()));
  return Math.max(0, Math.round(exponential * jitterFactor));
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyTransportFailure(error: unknown): {
  code: FireworksErrorCode;
  retryable: boolean;
  message: string;
} {
  if (error instanceof FireworksError) {
    return { code: error.code, retryable: error.retryable, message: error.message };
  }
  if (error instanceof FireworksTransportError) {
    if (error.kind === "timeout") {
      return {
        code: "FIREWORKS_TIMEOUT",
        retryable: true,
        message: error.message,
      };
    }
    return {
      code: "FIREWORKS_NETWORK_ERROR",
      retryable: true,
      message: "Fireworks request failed at the network layer",
    };
  }
  if (isAbortLike(error)) {
    return {
      code: "FIREWORKS_TIMEOUT",
      retryable: true,
      message: "Fireworks request timed out",
    };
  }
  return {
    code: "FIREWORKS_NETWORK_ERROR",
    retryable: true,
    message: "Fireworks request failed at the transport layer",
  };
}

export function createFireworksClient(
  config: FireworksClientConfig = {},
): FireworksClient {
  const apiKey = (config.apiKey ?? "").trim();
  const baseUrl = (config.baseUrl ?? DEFAULT_FIREWORKS_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const model = (config.model ?? "").trim() || DEFAULT_FIREWORKS_MODEL;
  const totalBudgetMs = config.totalBudgetMs ?? DEFAULT_TOTAL_BUDGET_MS;
  const requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxAttempts = Math.max(1, config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const baseBackoffMs = config.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const maxBackoffMs = config.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const transport =
    config.transport ?? createFetchTransport(config.fetchImpl ?? fetch);
  const sleep = config.sleep ?? defaultSleep;
  const random = config.random ?? Math.random;
  const now = config.now ?? (() => Date.now());

  async function create(
    request: FireworksChatCompletionRequest,
  ): Promise<FireworksChatResult> {
    if (!apiKey) {
      throw new FireworksError({
        code: "FIREWORKS_MISSING_API_KEY",
        message:
          "FIREWORKS_API_KEY is not configured; refusing to make a Fireworks request",
        retryable: false,
        attempts: 0,
      });
    }
    if (request.response_format && request.response_format.type !== "json_schema") {
      throw new FireworksError({
        code: "FIREWORKS_CONFIG_INVALID",
        message: "Only response_format type json_schema is supported",
        retryable: false,
        attempts: 0,
      });
    }
    const responseFormat = request.response_format
      ? {
          type: "json_schema" as const,
          json_schema: {
            name: request.response_format.json_schema.name,
            schema: request.response_format.json_schema.schema,
            strict: true as const,
          },
        }
      : undefined;

    const requestedModel = (request.model ?? "").trim() || model;
    const idempotencyKey = request.idempotencyKey ?? crypto.randomUUID();
    const payload: Record<string, unknown> = {
      model: requestedModel,
      messages: request.messages,
    };
    if (request.temperature !== undefined) payload.temperature = request.temperature;
    if (request.max_tokens !== undefined) payload.max_tokens = request.max_tokens;
    if (responseFormat) payload.response_format = responseFormat;

    const body = JSON.stringify(payload);
    const url = `${baseUrl}/chat/completions`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      "Idempotency-Key": idempotencyKey,
    };

    const startedAt = now();
    const deadline = startedAt + totalBudgetMs;
    let lastError: FireworksError | null = null;
    let attemptsMade = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const remainingBeforeAttempt = deadline - now();
      if (remainingBeforeAttempt <= 0) {
        break;
      }
      const attemptTimeoutMs = Math.max(
        1,
        Math.min(requestTimeoutMs, remainingBeforeAttempt),
      );
      attemptsMade = attempt;
      try {
        const response = await transport({
          url,
          method: "POST",
          headers,
          body,
          timeoutMs: attemptTimeoutMs,
        });
        if (response.status >= 200 && response.status < 300) {
          const envelope = parseCompletionEnvelope(response.bodyText, response.status);
          const headerServedModel = getHeader(
            response.headers,
            "x-firerouter-served-model",
          )?.trim();
          const fallbackRequestId =
            getHeader(response.headers, "x-request-id") ??
            getHeader(response.headers, "x-fireworks-request-id");
          const servedModel = headerServedModel || envelope.bodyModel;
          const servedModelSource = headerServedModel
            ? "header"
            : envelope.bodyModel
              ? "body"
              : "none";
          const latencyMs = Math.max(0, Math.round(now() - startedAt));
          return {
            providerRequestId:
              envelope.providerRequestId ??
              (fallbackRequestId && fallbackRequestId.trim()
                ? fallbackRequestId.trim()
                : null),
            servedModel,
            servedModelSource,
            requestedModel,
            content: envelope.content,
            finishReason: envelope.finishReason,
            usage: envelope.usage,
            latencyMs,
            attempts: attempt,
            idempotencyKey,
          };
        }

        const retryable = response.status === 429 || response.status >= 500;
        const error = new FireworksError({
          code: retryable ? "FIREWORKS_HTTP_RETRYABLE" : "FIREWORKS_HTTP_ERROR",
          message: `Fireworks returned HTTP ${response.status}`,
          retryable,
          status: response.status,
          attempts: attempt,
        });
        if (!retryable || attempt >= maxAttempts) {
          throw error;
        }
        lastError = error;
      } catch (error) {
        if (error instanceof FireworksError) {
          if (!error.retryable || attempt >= maxAttempts) {
            throw new FireworksError({
              code: error.code,
              message: error.message,
              retryable: error.retryable,
              status: error.status,
              attempts: error.attempts || attempt,
              providerRequestId: error.providerRequestId,
              cause: error.cause,
            });
          }
          lastError = error;
        } else {
          const classified = classifyTransportFailure(error);
          const wrapped = new FireworksError({
            code: classified.code,
            message: classified.message,
            retryable: classified.retryable,
            attempts: attempt,
            cause: error,
          });
          if (!classified.retryable || attempt >= maxAttempts) {
            throw wrapped;
          }
          lastError = wrapped;
        }
      }

      // Back off before the next attempt only if it fits inside the remaining budget.
      const backoffMs = computeBackoffMs(
        attempt,
        baseBackoffMs,
        maxBackoffMs,
        random,
      );
      const remainingAfterFailure = deadline - now();
      if (remainingAfterFailure <= 0) {
        break;
      }
      if (backoffMs >= remainingAfterFailure) {
        break;
      }
      await sleep(backoffMs);
      if (deadline - now() <= 0) {
        break;
      }
    }

    if (lastError) {
      throw new FireworksError({
        code: lastError.code,
        message: lastError.message,
        retryable: lastError.retryable,
        status: lastError.status,
        attempts: attemptsMade,
        providerRequestId: lastError.providerRequestId,
        cause: lastError.cause,
      });
    }
    throw new FireworksError({
      code: "FIREWORKS_BUDGET_EXHAUSTED",
      message: `Fireworks call exceeded the ${totalBudgetMs} ms total budget before a response`,
      retryable: false,
      attempts: attemptsMade,
    });
  }

  return {
    model,
    baseUrl,
    chat: {
      completions: {
        create,
      },
    },
  };
}

export function createFireworksClientFromEnv(
  env: Record<string, string | undefined> = process.env,
  overrides: Partial<FireworksClientConfig> = {},
): FireworksClient {
  const fromEnv = loadFireworksConfigFromEnv(env);
  return createFireworksClient({
    apiKey: fromEnv.apiKey,
    baseUrl: fromEnv.baseUrl,
    model: fromEnv.model,
    ...overrides,
  });
}
