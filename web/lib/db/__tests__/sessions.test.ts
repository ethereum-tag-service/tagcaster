import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";

vi.mock("server-only", () => ({}));

const { createSession, findSessionFid, MAX_SESSIONS_PER_FID, SESSION_DAYS } = await import("@/lib/db/sessions");
const { deletePersonData } = await import("@/lib/db/person");

const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });

const DAY_MS = 86_400_000;
/** A distinct, valid token hash for test n. */
const hash = (n: number) => n.toString(16).padStart(64, "0");

async function dbNow(): Promise<number> {
  const result = await db.execute(sql`SELECT floor(extract(epoch FROM now()) * 1000)::float8 AS ms`);
  return Number((result.rows[0] as { ms: number }).ms);
}

async function hashesOf(fid: number): Promise<string[]> {
  const result = await db.execute(sql`SELECT token_hash FROM sessions WHERE fid = ${fid} ORDER BY token_hash`);
  return (result.rows as { token_hash: string }[]).map((r) => r.token_hash);
}

/** Inserts a session directly, with its expiry `offset` from the database's now() (an SQL interval). */
async function insertRaw(tokenHash: string, fid: number, offset: string, createdOffset = "0 seconds") {
  await db.execute(sql`
    INSERT INTO sessions (token_hash, fid, created_at, expires_at)
    VALUES (${tokenHash}, ${fid}, now() + ${createdOffset}::interval, now() + ${offset}::interval)
  `);
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE sessions, follows, events, follow_counts`);
});

describe("the sessions table (migration 0002)", () => {
  it("has the hash as primary key, the fid, created_at and expires_at, and indexes on fid and expires_at", async () => {
    const columns = await db.execute(sql`
      SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'sessions' ORDER BY ordinal_position
    `);
    expect(columns.rows).toEqual([
      { column_name: "token_hash", data_type: "text", is_nullable: "NO" },
      { column_name: "fid", data_type: "bigint", is_nullable: "NO" },
      { column_name: "created_at", data_type: "timestamp with time zone", is_nullable: "NO" },
      { column_name: "expires_at", data_type: "timestamp with time zone", is_nullable: "NO" },
    ]);
    const indexes = await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = 'sessions' ORDER BY indexname`);
    expect((indexes.rows as { indexname: string }[]).map((r) => r.indexname)).toEqual([
      "sessions_expires_at_idx",
      "sessions_fid_idx",
      "sessions_pkey",
    ]);
  });

  it("refuses a second row with the same hash", async () => {
    await createSession(db, 7, hash(1));
    await expect(createSession(db, 8, hash(1))).rejects.toThrow();
  });
});

describe("createSession", () => {
  it("stores the hash and fid, expiring 30 days from the database's now", async () => {
    const before = await dbNow();
    const { expiresAt } = await createSession(db, 42, hash(1));
    const after = await dbNow();
    expect(SESSION_DAYS).toBe(30);
    expect(expiresAt).toBeGreaterThanOrEqual(before + 30 * DAY_MS - 1);
    expect(expiresAt).toBeLessThanOrEqual(after + 30 * DAY_MS);
    expect(await hashesOf(42)).toEqual([hash(1)]);
  });

  it("deletes every expired session, everyone's, and keeps live ones", async () => {
    await insertRaw(hash(1), 7, "-1 second");
    await insertRaw(hash(2), 8, "-40 days");
    await insertRaw(hash(3), 8, "+1 day");
    await createSession(db, 9, hash(4));
    expect(await hashesOf(7)).toEqual([]);
    expect(await hashesOf(8)).toEqual([hash(3)]);
    expect(await hashesOf(9)).toEqual([hash(4)]);
  });

  it(`keeps at most ${MAX_SESSIONS_PER_FID} per person, the newest, and leaves other people's alone`, async () => {
    for (let i = 0; i < MAX_SESSIONS_PER_FID; i++) await insertRaw(hash(100 + i), 7, "+10 days", `-${MAX_SESSIONS_PER_FID - i} minutes`);
    await insertRaw(hash(500), 8, "+10 days", "-1 hour");
    await createSession(db, 7, hash(999));
    const kept = await hashesOf(7);
    expect(kept).toHaveLength(MAX_SESSIONS_PER_FID);
    expect(kept).not.toContain(hash(100)); // the oldest
    expect(kept).toContain(hash(101));
    expect(kept).toContain(hash(999));
    expect(await hashesOf(8)).toEqual([hash(500)]);
  });

  it("refuses a bad fid or hash without writing", async () => {
    await expect(createSession(db, 0, hash(1))).rejects.toThrow(/fid/);
    await expect(createSession(db, 1.5, hash(1))).rejects.toThrow(/fid/);
    await expect(createSession(db, 7, "tcs_not-a-hash")).rejects.toThrow(/hash/);
    await expect(createSession(db, 7, hash(1).toUpperCase().replace(/0/g, "A"))).rejects.toThrow(/hash/);
    expect(await hashesOf(7)).toEqual([]);
  });
});

describe("findSessionFid", () => {
  it("returns the fid of a live session", async () => {
    await createSession(db, 42, hash(1));
    await expect(findSessionFid(db, hash(1))).resolves.toBe(42);
  });

  it("returns null for an unknown hash", async () => {
    await createSession(db, 42, hash(1));
    await expect(findSessionFid(db, hash(2))).resolves.toBeNull();
  });

  it("expiry boundary: live one second before expires_at, gone at and after it (database clock)", async () => {
    await insertRaw(hash(1), 7, "+1 second");
    await insertRaw(hash(2), 7, "0 seconds");
    await insertRaw(hash(3), 7, "-1 millisecond");
    await expect(findSessionFid(db, hash(1))).resolves.toBe(7);
    await expect(findSessionFid(db, hash(2))).resolves.toBeNull();
    await expect(findSessionFid(db, hash(3))).resolves.toBeNull();
  });

  it("is not extended by use: a lookup leaves expires_at as it was", async () => {
    await createSession(db, 42, hash(1));
    const read = async () => (await db.execute(sql`SELECT expires_at::text AS e FROM sessions WHERE token_hash = ${hash(1)}`)).rows[0];
    const first = await read();
    await findSessionFid(db, hash(1));
    await findSessionFid(db, hash(1));
    expect(await read()).toEqual(first);
  });

  it("returns null after deletePersonData for the fid, and keeps other people's sessions", async () => {
    await createSession(db, 42, hash(1));
    await createSession(db, 42, hash(2));
    await createSession(db, 7, hash(3));
    await deletePersonData(db, 42);
    await expect(findSessionFid(db, hash(1))).resolves.toBeNull();
    await expect(findSessionFid(db, hash(2))).resolves.toBeNull();
    await expect(findSessionFid(db, hash(3))).resolves.toBe(7);
  });
});
