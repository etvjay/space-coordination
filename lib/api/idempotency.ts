/**
 * Idempotency for mutating commands (docs/implementation/03-api-and-command-contract.md §7).
 *
 * Scope: principal + operation + idempotency key. Same key + same request hash replays the
 * stored response; same key + different hash answers 409 IDEMPOTENCY_KEY_REUSED.
 *
 * This implementation is IN-MEMORY and therefore mock-mode only. The live store must persist
 * keys in the `idempotency_keys` table inside the same transaction as the domain mutation and
 * its event (see supabase/migrations/001_initial_schema.sql). Only successful (< 400) responses
 * are stored, so a rejected command can be retried after the caller fixes the request.
 */

const STORE_KEY = Symbol.for("spacecoord.idempotency.v1");
const TTL_MS = 24 * 60 * 60 * 1000;

interface IdempotencyEntry {
  requestHash: string;
  status: number;
  body: unknown;
  createdAt: number;
}

function getMap(): Map<string, IdempotencyEntry> {
  const holder = globalThis as unknown as Record<symbol, Map<string, IdempotencyEntry> | undefined>;
  let map = holder[STORE_KEY];
  if (!map) {
    map = new Map<string, IdempotencyEntry>();
    holder[STORE_KEY] = map;
  }
  return map;
}

export function resetIdempotencyStore(): void {
  getMap().clear();
}

export interface IdempotentRequest {
  principalId: string;
  operation: string;
  key: string;
  requestHash: string;
  now?: () => number;
}

export interface CommandHttpResult {
  status: number;
  body: unknown;
}

export type IdempotentOutcome =
  | { kind: "executed"; status: number; body: unknown }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict"; message: string };

/** Single source of truth for the 409 IDEMPOTENCY_KEY_REUSED message. */
export const IDEMPOTENCY_KEY_REUSED_MESSAGE =
  "Idempotency-Key was already used with a different request body for this operation.";

export type IdempotentPeek =
  | { kind: "miss" }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict"; message: string };

/**
 * Read-only lookup of a recorded idempotent outcome. Commands that run expensive or
 * state-dependent preconditions BEFORE their mutation (the public demo-run checks task
 * status, the running-execution guard and the daily budget first) use this to honour the
 * idempotency promise: a retry of an already-completed key must return the recorded
 * response, never a fresh 409/429 caused by the state the first call created.
 */
export function peekIdempotent(request: IdempotentRequest): IdempotentPeek {
  const map = getMap();
  const scopedKey = `${request.principalId}:${request.operation}:${request.key}`;
  const now = (request.now ?? Date.now)();
  const existing = map.get(scopedKey);
  if (!existing) return { kind: "miss" };
  if (now - existing.createdAt >= TTL_MS) {
    map.delete(scopedKey);
    return { kind: "miss" };
  }
  if (existing.requestHash !== request.requestHash) {
    return { kind: "conflict", message: IDEMPOTENCY_KEY_REUSED_MESSAGE };
  }
  return { kind: "replay", status: existing.status, body: existing.body };
}

export async function runIdempotent(
  request: IdempotentRequest,
  execute: () => Promise<CommandHttpResult>,
): Promise<IdempotentOutcome> {
  const map = getMap();
  const scopedKey = `${request.principalId}:${request.operation}:${request.key}`;
  const now = (request.now ?? Date.now)();

  const existing = map.get(scopedKey);
  if (existing) {
    if (now - existing.createdAt >= TTL_MS) {
      map.delete(scopedKey);
    } else if (existing.requestHash !== request.requestHash) {
      return { kind: "conflict", message: IDEMPOTENCY_KEY_REUSED_MESSAGE };
    } else {
      return { kind: "replay", status: existing.status, body: existing.body };
    }
  }

  const result = await execute();
  if (result.status < 400) {
    map.set(scopedKey, {
      requestHash: request.requestHash,
      status: result.status,
      body: result.body,
      createdAt: now,
    });
  }
  return { kind: "executed", status: result.status, body: result.body };
}
