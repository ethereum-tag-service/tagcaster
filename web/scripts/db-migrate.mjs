// Apply web/drizzle migrations to the website database (Neon).
//
//   corepack pnpm db:migrate
//
// Reads DATABASE_URL_UNPOOLED only (Neon's direct connection; migrations do
// not go through the pooler). Never prints the URL: the target is named by
// database name and a sha256 fingerprint of the host. Exits non-zero on any
// failure. Runbook: docs/RUNBOOK.md#website-database-migrations.

import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const migrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "drizzle");
const JOURNAL = '"drizzle"."__drizzle_migrations"';

async function journalCount(client) {
  const { rows } = await client.query("SELECT to_regclass($1)::text AS t", [JOURNAL]);
  if (rows[0]?.t == null) return 0;
  const count = await client.query(`SELECT count(*)::int AS n FROM ${JOURNAL}`);
  return count.rows[0].n;
}

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) {
    throw new Error("DATABASE_URL_UNPOOLED is not set. Load the target environment first (docs/RUNBOOK.md).");
  }
  const parsed = new URL(url);
  const hostFingerprint = createHash("sha256").update(parsed.hostname).digest("hex").slice(0, 12);
  console.log(`Target: database ${parsed.pathname.slice(1) || "(default)"} on host sha256:${hostFingerprint}`);

  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  await client.connect();
  try {
    const before = await journalCount(client);
    await migrate(drizzle(client), { migrationsFolder });
    const total = await journalCount(client);
    const applied = total - before;
    console.log(applied > 0 ? `Applied ${applied} migration(s); ${total} recorded` : `Schema is up to date (${total} migrations recorded)`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  // pg errors can carry connection details in nested fields; print name, code, message only.
  for (let e = err, depth = 0; e && depth < 5; e = e.cause, depth++) {
    console.error(`${depth === 0 ? "Migration failed" : "Caused by"}: ${e.name ?? "Error"}${e.code ? ` (${e.code})` : ""}: ${e.message}`);
  }
  process.exit(1);
});
