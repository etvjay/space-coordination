/**
 * Apply a migration file to the live database (operator script).
 *
 *   node scripts/apply-migration.mjs supabase/migrations/003_account_security.sql
 *
 * Reads DATABASE_URL from the environment or a --env-file (KEY=VALUE). The migration files are
 * written idempotently (if not exists / create or replace) so re-running is safe.
 */
import { readFileSync } from "node:fs";
import { Client } from "pg";

function loadEnvFile(path) {
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith("--"));
const envFileIndex = args.indexOf("--env-file");
const env = { ...(envFileIndex >= 0 ? loadEnvFile(args[envFileIndex + 1]) : {}), ...process.env };
const connectionString = env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is required (env or --env-file)");
  process.exit(2);
}
if (!file) {
  console.error("usage: node scripts/apply-migration.mjs <file.sql> [--env-file path]");
  process.exit(2);
}

const sql = readFileSync(file, "utf8");
const client = new Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query("begin");
  await client.query(sql);
  await client.query("commit");
  console.log(`applied ${file} (${sql.length} bytes)`);
} catch (error) {
  await client.query("rollback").catch(() => {});
  console.error(`migration failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
