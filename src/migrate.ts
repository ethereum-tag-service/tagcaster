/**
 * Apply drizzle/migrations to the Tagcaster database (DB_* settings, see
 * src/db/index.ts) with drizzle-orm's node-postgres migrator.
 *
 * Library only; the command-line entry is src/migrate-cli.ts:
 *   node dist/migrate-cli.js      # Fly release_command (runtime image)
 *   corepack pnpm db:migrate      # local, via tsx
 *
 * Guard: a database whose schema came from `drizzle-kit push` (or the old
 * scripts/db-push.ts) has public.tag_jobs but no drizzle.__drizzle_migrations
 * journal. The migrator would re-run 0000 against it. This entry refuses such
 * a database before migrating and changes nothing. Point DB_* at an empty
 * database instead.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { dbConnectionConfig } from "./db/index.js";

/** drizzle-orm's default journal location. */
const JOURNAL_TABLE = '"drizzle"."__drizzle_migrations"';

/** dist/migrate.js and src/migrate.ts both sit one level below the app root. */
export const MIGRATIONS_FOLDER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "drizzle", "migrations");

async function regclassExists(pool: pg.Pool, name: string): Promise<boolean> {
  const { rows } = await pool.query<{ t: string | null }>("SELECT to_regclass($1)::text AS t", [name]);
  return rows[0]?.t != null;
}

async function journalCount(pool: pg.Pool): Promise<number> {
  if (!(await regclassExists(pool, JOURNAL_TABLE))) return 0;
  const { rows } = await pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${JOURNAL_TABLE}`);
  return Number(rows[0].n);
}

/** Throws if the database has Tagcaster tables but no migration journal (schema created by push). */
export async function assertNotPushed(pool: pg.Pool): Promise<void> {
  if ((await regclassExists(pool, "public.tag_jobs")) && !(await regclassExists(pool, JOURNAL_TABLE))) {
    throw new Error(
      [
        "public.tag_jobs exists but drizzle.__drizzle_migrations does not: this database was created by schema push, not migrations.",
        "Nothing was changed. Point DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME at an empty database and rerun.",
      ].join("\n"),
    );
  }
}

export interface MigrationResult {
  /** Migrations applied by this run. */
  applied: number;
  /** Journal rows after the run. */
  total: number;
}

/** Apply pending migrations. Throws on any failure. */
export async function runMigrations(
  pool: pg.Pool,
  migrationsFolder = MIGRATIONS_FOLDER,
  log: (line: string) => void = (line) => console.log(line),
): Promise<MigrationResult> {
  await assertNotPushed(pool);
  const before = await journalCount(pool);
  await migrate(drizzle(pool), { migrationsFolder });
  const total = await journalCount(pool);
  const applied = total - before;
  log(applied > 0 ? `Applied ${applied} migration(s); ${total} recorded` : `Schema is up to date (${total} migrations recorded)`);
  return { applied, total };
}

/** Open a pool from the app's DB_* config, migrate, close. Throws on any failure. */
export async function migrateFromEnv(): Promise<MigrationResult> {
  const pool = new pg.Pool({ ...dbConnectionConfig(), max: 1, connectionTimeoutMillis: 10_000 });
  try {
    return await runMigrations(pool);
  } finally {
    await pool.end();
  }
}

/**
 * One line per level of an error chain: `.cause` and AggregateError `.errors`
 * (drizzle wraps query errors in DrizzleQueryError; a refused connection to a
 * multi-address host is an AggregateError with an empty message). Prints only
 * name, code and message, never the error object, so no config value is dumped.
 */
export function formatErrorChain(error: unknown): string[] {
  const lines: string[] = [];
  const seen = new Set<unknown>();
  const walk = (err: unknown, depth: number) => {
    const indent = "  ".repeat(depth);
    if (seen.has(err)) return;
    seen.add(err);
    if (!(err instanceof Error)) {
      lines.push(`${indent}${String(err)}`);
      return;
    }
    const code = (err as { code?: unknown }).code;
    lines.push(`${indent}${err.name}${code ? ` [${String(code)}]` : ""}: ${err.message || "(no message)"}`);
    if (err instanceof AggregateError) for (const inner of err.errors) walk(inner, depth + 1);
    if (err.cause !== undefined) walk(err.cause, depth + 1);
  };
  walk(error, 0);
  return lines;
}
