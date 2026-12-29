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
  db = drizzle({ client: neon(url), schema });
  return db;
}
