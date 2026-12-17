/**
 * Database-backed idempotency keys (docs/implementation/03 §7, 08 §4).
 *
 * `beginIdempotent` inserts the key inside the SAME transaction as the domain mutation and
 * event. A failed mutation rolls the key back, so the caller may retry after fixing the
 * request. A committed key with the same request hash replays the stored response; a
 * different hash is a 409 conflict. This gives cross-instance idempotency on top of the
 * handler's in-memory fast path.
 */

import type { DbExecutor } from "./client";

export type BeginIdempotencyResult =
  | { kind: "proceed"; id: string }
  | { kind: "replay"; response: unknown }
  | { kind: "conflict"; reason: "hash_mismatch" | "no_response" };

export interface IdempotencyArgs {
  principalId: string;
  operation: string;
  key: string;
  requestHash: string;
}

export async function beginIdempotent(
  tx: DbExecutor,
  args: IdempotencyArgs,
): Promise<BeginIdempotencyResult> {
  const inserted = await tx.query<{ id: string }>(
    `insert into idempotency_keys (principal_id, operation, idempotency_key, request_hash)
     values ($1, $2, $3, $4)
     on conflict (principal_id, operation, idempotency_key) do nothing
     returning id`,
    [args.principalId, args.operation, args.key, args.requestHash],
  );
  const insertedRow = inserted.rows[0];
  if (insertedRow) {
    return { kind: "proceed", id: insertedRow.id };
  }

  const existing = await tx.query<{
    id: string;
    request_hash: string;
    response_body: unknown;
  }>(
    `select id, request_hash, response_body
       from idempotency_keys
      where principal_id = $1 and operation = $2 and idempotency_key = $3
      for update`,
    [args.principalId, args.operation, args.key],
  );
  const row = existing.rows[0];
  if (!row) {
    // The conflicting row vanished between statements (expired cleanup). Retry the insert.
    const retry = await tx.query<{ id: string }>(
      `insert into idempotency_keys (principal_id, operation, idempotency_key, request_hash)
       values ($1, $2, $3, $4)
       returning id`,
      [args.principalId, args.operation, args.key, args.requestHash],
    );
    const retryRow = retry.rows[0];
    if (retryRow) return { kind: "proceed", id: retryRow.id };
    return { kind: "conflict", reason: "no_response" };
  }
  if (row.request_hash !== args.requestHash) {
    return { kind: "conflict", reason: "hash_mismatch" };
  }
  if (row.response_body === null || row.response_body === undefined) {
    return { kind: "conflict", reason: "no_response" };
  }
  return { kind: "replay", response: row.response_body };
}

export async function completeIdempotent(
  tx: DbExecutor,
  id: string,
  status: number,
  body: unknown,
): Promise<void> {
  await tx.query(
    `update idempotency_keys
        set response_status = $2, response_body = $3::jsonb
      where id = $1`,
    [id, status, JSON.stringify(body)],
  );
}
