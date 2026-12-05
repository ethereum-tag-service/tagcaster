/**
 * Tagcaster Database
 *
 * Drizzle ORM schema and connection management for tag_jobs table.
 */

import { type NodePgDatabase, drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { getComponentLogger } from "../utils/logger.js";

const logger = getComponentLogger("Database");

const { Pool } = pg;

/**
 * Lazy-initialized database connection pool.
 * Only created when first accessed, avoiding side effects at import time.
 */
let _pool: pg.Pool | null = null;
let _db: NodePgDatabase | null = null;
let _isClosing = false;

/**
 * Postgres connection settings from DB_* (the only source; there is no
 * DATABASE_URL). Shared by the app pool and the migration entry
 * (src/migrate.ts) so both always target the same database.
 */
export function dbConnectionConfig(): Pick<pg.PoolConfig, "host" | "port" | "user" | "password" | "database"> {
  return {
    host: process.env.DB_HOST || "localhost",
    port: Number.parseInt(process.env.DB_PORT || "5434", 10), // Tagcaster's Postgres uses 5434
    user: process.env.DB_USER || "tagcaster",
    password: process.env.DB_PASSWORD || "tagcaster",
    database: process.env.DB_NAME || "tagcaster",
  };
}

function getPool(): pg.Pool {
  if (_pool === null) {
    _pool = new Pool({
      ...dbConnectionConfig(),
      max: 10, // Maximum pool size
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000,
    });

    // Log connection events
    _pool.on("connect", () => {
      logger.debug("New database connection established");
    });

    _pool.on("error", (err) => {
      logger.error({ err }, "Unexpected database pool error");
    });

    logger.debug("Database connection pool initialized");
  }
  return _pool;
}

/**
 * Get the database instance (lazy initialization).
 */
export function getDb(): NodePgDatabase {
  if (_db === null) {
    _db = drizzle(getPool());
  }
  return _db;
}

/**
 * Legacy export for backward compatibility.
 * Note: This triggers lazy initialization on first access.
 */
export const db = new Proxy({} as NodePgDatabase, {
  get(_target, prop) {
    return Reflect.get(getDb(), prop);
  },
});

/**
 * Graceful shutdown helper - call this on process termination.
 * Safe to call multiple times (idempotent).
 */
export async function closeDatabase(): Promise<void> {
  if (_isClosing || _pool === null) {
    return;
  }
  _isClosing = true;

  logger.info("Closing database connection pool");
  await _pool.end();
  _pool = null;
  _db = null;
  _isClosing = false;
  logger.info("Database connection pool closed");
}
