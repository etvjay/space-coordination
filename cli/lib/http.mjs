/**
 * HTTP client for the SpaceCoord public API. Pure global fetch (Node >= 20 undici), no
 * dependencies. Every mutating request carries:
 *
 *   - Authorization: Bearer <token>        (session; never a secret on the command line)
 *   - Idempotency-Key                      (fresh UUID per command by default, stable across
 *                                           in-process retries so a retry replays instead of
 *                                           double-spending — the server stores one command
 *                                           per key, lib/api/idempotency.ts)
 *   - x-request-id                         (echoed by the server; surfaced as telemetry)
 *
 * Retry policy follows the Fireworks SDK guidance: exponential backoff with jitter on
 * 429/5xx and network errors. Retrying a mutation is safe *because* the idempotency key is
 * reused across attempts: the server replays the recorded response rather than executing a
 * second command (the app owns idempotency end to end — the provider has none).
 */

import { randomUUID } from "node:crypto";
import { DomainError } from "./errors.mjs";

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function backoffMs(attempt) {
  const base = 500 * 2 ** (attempt - 1);
  return base + Math.floor(Math.random() * 250);
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return null;
}

/**
 * @param {{baseUrl: string, token?: string|null, timeoutMs?: number, fetchImpl?: typeof fetch,
 *          progress?: (msg: string) => void, defaultKey?: string}} options
 */
export function createClient(options) {
  const {
    baseUrl,
    token = null,
    timeoutMs = 120000,
    fetchImpl = globalThis.fetch,
    progress = () => {},
    defaultKey,
  } = options;

  if (typeof fetchImpl !== "function") {
    throw new Error("fetchImpl must be a function");
  }

  /**
   * @param {{method?: string, path: string, body?: unknown, formData?: FormData,
   *          auth?: boolean, idempotent?: boolean, key?: string}} request
   * @returns {Promise<{status: number, body: any, requestId: string|null, ms: number,
   *                    replayed: boolean, idempotencyKey: string|null}>}
   */
  async function request({
    method = "GET",
    path,
    body,
    formData,
    auth = true,
    idempotent = false,
    key,
  } = {}) {
    let retryKey = null;
    let lastNetworkError = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const requestId = randomUUID();
      const headers = { accept: "application/json", "x-request-id": requestId };
      if (auth && token) headers.authorization = `Bearer ${token}`;

      let payload;
      if (formData) {
        payload = formData; // undici sets the multipart boundary itself
      } else if (body !== undefined) {
        headers["content-type"] = "application/json";
        payload = JSON.stringify(body);
      }

      if (idempotent) {
        if (!retryKey) retryKey = key ?? defaultKey ?? randomUUID();
        headers["idempotency-key"] = retryKey;
      }

      progress(`→ ${method} ${path}${idempotent ? ` (idempotency-key=${retryKey})` : ""}`);
      const startedAt = Date.now();

      let response;
      try {
        response = await fetchImpl(`${baseUrl}${path}`, {
          method,
          headers,
          body: payload,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        lastNetworkError = error;
        if (attempt < MAX_ATTEMPTS) {
          progress(`! ${error.name ?? "Error"} on ${method} ${path}; retry ${attempt}/${MAX_ATTEMPTS - 1}`);
          await sleep(backoffMs(attempt));
          continue;
        }
        throw new DomainError(
          "NETWORK_ERROR",
          `Request failed after ${MAX_ATTEMPTS} attempts: ${error.message ?? error}`,
        );
      }

      const ms = Date.now() - startedAt;
      const text = await response.text();
      let parsed;
      try {
        parsed = text === "" ? null : JSON.parse(text);
      } catch {
        parsed = { raw: text };
      }

      const responseRequestId = getHeader(response.headers, "x-request-id") ?? requestId;
      progress(
        `← ${response.status} ${method} ${path} (${ms}ms, request_id=${responseRequestId})`,
      );

      if (RETRYABLE_STATUSES.has(response.status) && attempt < MAX_ATTEMPTS) {
        progress(`! HTTP ${response.status}; backoff then retry ${attempt}/${MAX_ATTEMPTS - 1}`);
        await sleep(backoffMs(attempt));
        continue;
      }

      if (!response.ok) {
        const err =
          parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object"
            ? parsed.error
            : null;
        throw new DomainError(
          err?.code ?? `HTTP_${response.status}`,
          err?.message ?? `HTTP ${response.status} from ${method} ${path}`,
          err?.details,
          response.status,
        );
      }

      return {
        status: response.status,
        body: parsed,
        requestId: responseRequestId,
        ms,
        replayed: getHeader(response.headers, "idempotent-replayed") === "true",
        idempotencyKey: idempotent ? retryKey : null,
      };
    }
    // Unreachable: the loop either returns or throws.
    throw new DomainError(
      "NETWORK_ERROR",
      `Request failed after ${MAX_ATTEMPTS} attempts: ${lastNetworkError?.message ?? "unknown error"}`,
    );
  }

  return { request, baseUrl, token };
}
