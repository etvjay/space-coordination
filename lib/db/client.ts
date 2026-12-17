/**
 * Database client seam for the live store.
 *
 * Runtime uses node-postgres (`pg`) with ONE lazily-created Pool per DATABASE_URL (no ORM).
 * Tests inject a PGlite-backed implementation of the same tiny interface so the integration
 * suite exercises the real migration with zero external services.
 *
 * RLS honesty note (supabase/migrations/001_initial_schema.sql):
 * RLS is enabled on all 21 tables with NO client/browser policies. The server connects with
 * DATABASE_URL, which in the intended Supabase setup is the table owner / postgres role.
 * PostgreSQL table owners bypass RLS unless FORCE ROW LEVEL SECURITY is set, so RLS here is a
 * second line of defence that blocks anon/authenticated client roles — it is NOT what enforces
 * tenant or role authorization for server writes. Explicit checks in the store and handlers
 * remain the first line. Never expose DATABASE_URL or the service-role key to the browser.
 */

import { Pool } from "pg";

export interface DbQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbExecutor {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<DbQueryResult<T>>;
}

export interface DbClient extends DbExecutor {
  /** Runs `work` inside BEGIN/COMMIT; rolls back on any thrown error. */
  transaction<T>(work: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const POOLS_KEY = Symbol.for("spacecoord.db.pools.v1");

function getPoolMap(): Map<string, DbClient> {
  const holder = globalThis as unknown as Record<symbol, Map<string, DbClient> | undefined>;
  let map = holder[POOLS_KEY] ?? (holder[POOLS_KEY] = new Map<string, DbClient>());
  // The symbol is shared across HMR reloads; guard against a stale non-Map value.
  if (!(map instanceof Map)) {
    map = new Map<string, DbClient>();
    holder[POOLS_KEY] = map;
  }
  return map;
}

function toResult<T>(result: {
  rows: unknown[];
  rowCount: number | null;
}): DbQueryResult<T> {
  return {
    rows: result.rows as T[],
    rowCount: result.rowCount ?? result.rows.length,
  };
}

/** Creates a pg-backed client. Construction is cheap; connections open on first query. */
export function createPgDbClient(connectionString: string): DbClient {
  const pool = new Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000,
    allowExitOnIdle: true,
    application_name: "spacecoord",
  });
  // An idle client error must not crash the process; surface only a safe code.
  pool.on("error", (error: Error & { code?: string }) => {
    console.error(`[db] idle client error code=${error.code ?? error.name}`);
  });

  const executorFor = (client: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>;
  }): DbExecutor => ({
    async query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const result = await client.query(sql, params ? [...params] : undefined);
      return toResult<T>(result);
    },
  });

  return {
    async query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const result = await pool.query(sql, params ? [...params] : undefined);
      return toResult<T>(result);
    },
    async transaction<T>(work: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await work(executorFor(client));
        await client.query("commit");
        return result;
      } catch (error) {
        try {
          await client.query("rollback");
        } catch {
          // Ignore rollback failure; the original error is more useful.
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

/** Returns the process-wide pg client for DATABASE_URL, or null when it is unset. */
export function getPgDbClientFromEnv(
  env: Record<string, string | undefined> = process.env,
): { client: DbClient | null; configured: boolean } {
  const raw = env.DATABASE_URL;
  const url = typeof raw === "string" ? raw.trim() : "";
  if (url === "") return { client: null, configured: false };
  const pools = getPoolMap();
  let client = pools.get(url);
  if (!client) {
    client = createPgDbClient(url);
    pools.set(url, client);
  }
  return { client, configured: true };
}

/** Closes every cached pool (tests / graceful shutdown). */
export async function closePgDbPools(): Promise<void> {
  const pools = getPoolMap();
  const clients = [...pools.values()];
  pools.clear();
  await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
}
