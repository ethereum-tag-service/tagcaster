import "server-only";

import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

// The website's Postgres (Neon, Vercel Marketplace). Created on first use, so
// a page that never calls getDb() needs no DATABASE_URL, and `next build`
// runs without it.
//
// Neon's HTTP driver: one HTTPS request per statement, no connection to keep
// open between serverless invocations. It has no interactive transactions, so
// each data-access function in ./follows is a single statement.

/** Any drizzle Postgres database with the website schema. Tests pass PGlite. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

let db: Db | undefined;

/** The database from DATABASE_URL (Neon's pooled URL). Throws when it is unset. */
export function getDb(): Db {
  if (db) return db;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  // neon() parses the URL on the first query, and its error for a malformed
  // one quotes the whole connection string, password included. Check it here
  // with the same rules and throw a fixed message with no cause instead.
  if (!isPostgresUrl(url)) throw new Error("DATABASE_URL is not a valid Postgres URL");
  db = drizzle({ client: neon(url), schema });
  return db;
}

/** postgres:// or postgresql:// with a user, a host and a database: what neon() accepts. */
export function isPostgresUrl(url: string): boolean {
  let parsed: URL;
  try {
    const protocol = new URL(url).protocol;
    if (protocol !== "postgres:" && protocol !== "postgresql:") return false;
    parsed = new URL(`http:${url.slice(protocol.length)}`);
  } catch {
    return false;
  }
  const { username, hostname, pathname } = parsed;
  return Boolean(username) && Boolean(hostname) && hostname !== "-" && pathname.length > 1;
}
