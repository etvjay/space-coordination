/**
 * PGlite harness for integration tests: applies the real supabase/migrations/001 schema to
 * an in-process Postgres (PGlite) and exposes the same tiny DbClient interface used by the
 * live store. Zero external services.
 *
 * Boot cost note: instantiating PGlite compiles the Postgres WASM module, which takes tens
 * of seconds on this (often CPU-starved, shared) host. Tests therefore share ONE booted
 * instance per process, stored on globalThis so it survives per-file module isolation.
 * Every createPgliteHarness() gives the caller a pristine database by truncating all
 * migration-001 tables with RESTART IDENTITY (constraints, triggers, RLS policies and
 * identity sequences like domain_events.event_seq are untouched and reset to fresh state),
 * so callers see exactly the same semantics as a freshly migrated instance. close() is a
 * no-op for the shared instance; the vitest "pglite" project runs these files serially in a
 * single fork so only one instance ever exists at a time.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { DbClient, DbExecutor, DbQueryResult } from "../../lib/db/client";

export const MIGRATIONS_DIR = path.resolve(process.cwd(), "supabase/migrations");

/** Kept for backwards compatibility: the first migration file. */
export const MIGRATION_SQL_PATH = path.join(MIGRATIONS_DIR, "001_initial_schema.sql");

export const TEST_ORG_ID = "00000000-0000-4000-8000-000000000001";
export const TEST_OWNER_ID = "00000000-0000-4000-8000-000000000011";
export const TEST_AGENT_ID = "00000000-0000-4000-8000-000000000012";
export const TEST_AUTH_USER_ID = "00000000-0000-4000-8000-000000000099";

interface QueryTarget {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: unknown[]; affectedRows?: number }>;
}

function executorFor(target: QueryTarget): DbExecutor {
  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<DbQueryResult<T>> {
      const result = await target.query(sql, params ? [...params] : undefined);
      return {
        rows: result.rows as T[],
        rowCount: result.affectedRows ?? result.rows.length,
      };
    },
  };
}

// Every table created by migration 001, in one TRUNCATE ... RESTART IDENTITY CASCADE.
const MIGRATION_TABLES = [
  "organizations",
  "principals",
  "goal_spaces",
  "source_spaces",
  "memberships",
  "mandates",
  "tasks",
  "artifacts",
  "artifact_versions",
  "documents",
  "document_pages",
  "executions",
  "coordination_requests",
  "coordination_responses",
  "dependencies",
  "evidence",
  "verification_runs",
  "acceptance_decisions",
  "domain_events",
  "event_outbox",
  "idempotency_keys",
  "auth_tokens",
  "recovery_codes",
] as const;

const TRUNCATE_SQL = `truncate table ${MIGRATION_TABLES.join(", ")} restart identity cascade`;

const SHARED_HARNESS_KEY = Symbol.for("spacecoord.tests.pglite.shared.v1");

function getSharedPglite(): PGlite | undefined {
  const holder = globalThis as unknown as Record<symbol, PGlite | undefined>;
  const value = holder[SHARED_HARNESS_KEY];
  // Guard against a stale non-PGlite value surviving across HMR-style reloads.
  return value instanceof PGlite ? value : undefined;
}

function setSharedPglite(pglite: PGlite | undefined): void {
  (globalThis as unknown as Record<symbol, PGlite | undefined>)[SHARED_HARNESS_KEY] = pglite;
}

async function bootPglite(): Promise<PGlite> {
  const pglite = new PGlite();
  // Apply every migration in supabase/migrations in lexical order, mirroring how the
  // intended Supabase deployment applies them (001, 002, ...). PGlite has no pgcrypto
  // contrib module; gen_random_uuid() is core since PG13.
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const raw = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const sql = raw.replace(/^create extension if not exists pgcrypto;$/m, "");
    await pglite.exec(sql);
  }
  return pglite;
}

export interface PgliteHarness {
  db: DbClient;
  pglite: PGlite;
  close(): Promise<void>;
}

export async function createPgliteHarness(): Promise<PgliteHarness> {
  let pglite = getSharedPglite();
  if (!pglite || pglite.closed) {
    pglite = await bootPglite();
    setSharedPglite(pglite);
  } else {
    try {
      await pglite.exec(TRUNCATE_SQL);
    } catch (error) {
      // The shared instance is unusable (e.g. someone closed it or broke the cluster):
      // boot a fresh one so this harness still gets a pristine database.
      console.error(
        `[pglite-harness] shared instance reset failed (${error instanceof Error ? error.name : "UnknownError"}); rebooting`,
      );
      setSharedPglite(undefined);
      pglite = await bootPglite();
      setSharedPglite(pglite);
    }
  }

  const rootExecutor = executorFor(pglite as unknown as QueryTarget);
  const db: DbClient = {
    query: rootExecutor.query,
    async transaction<T>(work: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return pglite.transaction(async (tx) => work(executorFor(tx as unknown as QueryTarget)));
    },
    async close() {
      // Intentionally NOT closing the shared instance: it is reset (truncated) by the
      // next createPgliteHarness call, avoiding another expensive WASM boot.
    },
  };
  return { db, pglite, close: db.close };
}

/** Seeds the tenant + human owner + agent principal required by FK constraints. */
export async function seedBasePrincipals(db: DbClient): Promise<void> {
  await db.query(
    "insert into organizations (id, name, slug) values ($1, $2, $3)",
    [TEST_ORG_ID, "Demo Org", "demo-org"],
  );
  // The fixture owner is a verified human (email_verified_at set): tests that create more
  // than one Goal Space with the same owner exercise the email-verification gate separately.
  await db.query(
    `insert into principals (id, organization_id, principal_type, display_name, auth_user_id, email, email_verified_at)
     values ($1, $2, 'human', 'Demo Owner', $3, 'demo-owner@example.test', now())`,
    [TEST_OWNER_ID, TEST_ORG_ID, TEST_AUTH_USER_ID],
  );
  await db.query(
    `insert into principals (id, organization_id, principal_type, display_name)
     values ($1, $2, 'agent', 'Due Diligence Agent')`,
    [TEST_AGENT_ID, TEST_ORG_ID],
  );
}
