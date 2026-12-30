import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";

vi.mock("server-only", () => ({}));

const { deletePersonData } = await import("@/lib/db/person");

// Deleting a person's data must clear every table that holds a Farcaster ID. The list below is the test's: one seed
// row per table for a fid. The first test compares it with the migrated schema, so a migration that adds a table with
// a fid column fails here until that table is seeded below and cleared by deletePersonData (lib/db/person.ts).

const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });

/** A row for `fid` in each table that holds person data. */
const SEEDS: Record<string, (fid: number) => SQL> = {
  follows: (fid) => sql`INSERT INTO follows (fid, machine_name, display) VALUES (${fid}, 'art', 'Art')`,
  follow_counts: (fid) => sql`INSERT INTO follow_counts (fid, count) VALUES (${fid}, 1)`,
  events: (fid) => sql`INSERT INTO events (fid, type) VALUES (${fid}, 'first_follow')`,
  sessions: (fid) =>
    sql`INSERT INTO sessions (token_hash, fid, expires_at) VALUES (${fid.toString(16).padStart(64, "0")}, ${fid}, now() + interval '30 days')`,
};

async function rows<T>(query: SQL): Promise<T[]> {
  return (await db.execute(query)).rows as T[];
}

async function countFor(table: string, fid: number): Promise<number> {
  const [row] = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE fid = ${fid}`);
  return row.n;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

describe("deletePersonData covers every table with a fid", () => {
  it("the tables holding a fid column are exactly the ones seeded here", async () => {
    const found = await rows<{ table_name: string; column_name: string }>(sql`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND (column_name = 'fid' OR column_name LIKE '%\\_fid' OR column_name LIKE 'fid\\_%')
      ORDER BY table_name
    `);
    // Every person column is named fid; a differently named one (author_fid, say) also needs a test here.
    expect(found.every((c) => c.column_name === "fid")).toBe(true);
    expect(found.map((c) => c.table_name).sort()).toEqual(Object.keys(SEEDS).sort());
  });

  it("leaves no row for the person in any of them, and keeps everyone else's", async () => {
    for (const seed of Object.values(SEEDS)) {
      await db.execute(seed(42));
      await db.execute(seed(7));
    }
    for (const table of Object.keys(SEEDS)) expect(await countFor(table, 42)).toBe(1);

    expect(await deletePersonData(db, 42)).toEqual({ follows: 1, events: 1 });

    for (const table of Object.keys(SEEDS)) {
      expect({ table, rows: await countFor(table, 42) }).toEqual({ table, rows: 0 });
      expect({ table, rows: await countFor(table, 7) }).toEqual({ table, rows: 1 });
    }
  });

  it("refuses an invalid fid", async () => {
    await expect(deletePersonData(db, 0)).rejects.toThrow(/Invalid fid/);
    await expect(deletePersonData(db, 1.5)).rejects.toThrow(/Invalid fid/);
  });
});
