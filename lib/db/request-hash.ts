/**
 * Deterministic request hashing for persisted idempotency keys.
 * Same algorithm as lib/api/http.ts `hashRequest` so handler-level and database-level
 * idempotency compare the same shape: `${operation}\n${stableStringify(value)}`.
 */

import { createHash } from "node:crypto";

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

export function hashOperationInput(operation: string, value: unknown): string {
  return createHash("sha256").update(`${operation}\n${stableStringify(value)}`).digest("hex");
}
