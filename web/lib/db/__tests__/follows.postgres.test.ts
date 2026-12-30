import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";

// The follow limit under real concurrency, on a real Postgres (PGlite runs one
// statement at a time, so it can't race). Opt-in: set TEST_POSTGRES_URL to a
// throwaway local database, e.g.
//
//   docker run --rm -d --name tc-follows-pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:16-alpine
//   TEST_POSTGRES_URL=postgres://postgres:pw@127.0.0.1:55432/postgres corepack pnpm vitest run follows.postgres
//
// It applies the migrations and truncates follows, events and follow_counts.

vi.mock("server-only", () => ({}));

const url = process.env.TEST_POSTGRES_URL;
const isLocal = (u: string) => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(u).hostname);
if (url && !isLocal(url)) throw new Error("TEST_POSTGRES_URL must point at a local throwaway database");

const { addFollow, listFollows, removeFollow } = await import("@/lib/db/follows");
const { deletePersonData } = await import("@/lib/db/person");
const { MAX_FOLLOWS } = schema;
const migrationsFolder = path.resolve(__dirname, "../../../drizzle");

describe.skipIf(!url)("follow limit on Postgres (TEST_POSTGRES_URL)", () => {
  let pool: pg.Pool;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  async function countOf(fid: number): Promise<number | null> {
    const { rows } = await pool.query<{ count: number }>("SELECT count FROM follow_counts WHERE fid = $1", [fid]);
    return rows[0]?.count ?? null;
  }

  async function followMany(fid: number, n: number) {
    for (let i = 0; i < n; i++) expect((await addFollow(db, fid, `tag${i}`, `tag${i}`)).status).toBe("added");
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 25 });
    db = drizzle({ client: pool, schema });
    await migrate(db, { migrationsFolder });
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE follows, events, follow_counts`);
  });

  it("a follow that saw 99 in its snapshot is refused once the 100th commits, and writes nothing", async () => {
    await followMany(42, MAX_FOLLOWS - 1);

    // A: the 100th follow, held open in a transaction (it holds the counter row lock).
    const clientA = await pool.connect();
    try {
      await clientA.query("BEGIN");
      const dbA = drizzle({ client: clientA, schema });
      expect((await addFollow(dbA, 42, "hundredth", "hundredth")).status).toBe("added");

      // B: the 101st, on another connection. Its snapshot sees 99, so it passes
      // the fast-path check and waits on A's counter row lock.
      let settled = false;
      const b = addFollow(db, 42, "one-too-many", "one-too-many").finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);

      await clientA.query("COMMIT");
      expect(await b).toEqual({ status: "limit" });
    } finally {
      clientA.release();
    }

    const names = (await listFollows(db, 42)).map((f) => f.machineName);
    expect(names).toHaveLength(MAX_FOLLOWS);
    expect(names).toContain("hundredth");
    expect(names).not.toContain("one-too-many");
    expect(await countOf(42)).toBe(MAX_FOLLOWS);
  });

  it("when the 100th rolls back, the waiting follow is added", async () => {
    await followMany(42, MAX_FOLLOWS - 1);
    const clientA = await pool.connect();
    try {
      await clientA.query("BEGIN");
      await addFollow(drizzle({ client: clientA, schema }), 42, "rolled-back", "rolled-back");
      const b = addFollow(db, 42, "waiter", "waiter");
      await new Promise((resolve) => setTimeout(resolve, 200));
      await clientA.query("ROLLBACK");
      expect((await b).status).toBe("added");
    } finally {
      clientA.release();
    }
    expect(await listFollows(db, 42)).toHaveLength(MAX_FOLLOWS);
    expect(await countOf(42)).toBe(MAX_FOLLOWS);
  });

  it("20 concurrent follows at 90: exactly 10 are added", async () => {
    await followMany(42, MAX_FOLLOWS - 10);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => addFollow(db, 42, `race${i}`, `race${i}`)),
    );
    expect(results.filter((r) => r.status === "added")).toHaveLength(10);
    expect(results.filter((r) => r.status === "limit")).toHaveLength(10);
    expect(await listFollows(db, 42)).toHaveLength(MAX_FOLLOWS);
    expect(await countOf(42)).toBe(MAX_FOLLOWS);
  });

  it("deletePersonData racing a follow of a new tag: the surviving follow stays counted", async () => {
    await followMany(42, 3);
    const clientA = await pool.connect();
    try {
      // A: a follow of a new tag, held open (it holds the counter row lock).
      await clientA.query("BEGIN");
      expect((await addFollow(drizzle({ client: clientA, schema }), 42, "late", "late")).status).toBe("added");

      // The delete's snapshot doesn't see "late"; its counter update waits on A.
      let settled = false;
      const deletion = deletePersonData(db, 42).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);
      await clientA.query("COMMIT");
      expect(await deletion).toEqual({ follows: 3, events: 1 });
    } finally {
      clientA.release();
    }

    // "late" survived, and it is still counted.
    expect((await listFollows(db, 42)).map((f) => f.machineName)).toEqual(["late"]);
    expect(await countOf(42)).toBe(1);
    // Later writes keep them in step: unfollow works, the count reaches 0, not -1.
    expect(await removeFollow(db, 42, "late")).toBe(true);
    expect(await countOf(42)).toBe(0);
    await followMany(42, MAX_FOLLOWS);
    expect((await addFollow(db, 42, "one-too-many", "x")).status).toBe("limit");
  });

  it("two concurrent follows of the same tag: one row, counted once, one first_follow event", async () => {
    const results = await Promise.all([addFollow(db, 7, "base", "Base"), addFollow(db, 7, "base", "base")]);
    expect(results.map((r) => r.status).sort()).toEqual(["added", "exists"]);
    expect(await listFollows(db, 7)).toHaveLength(1);
    expect(await countOf(7)).toBe(1);
    const { rows } = await pool.query("SELECT 1 FROM events WHERE fid = 7 AND type = 'first_follow'");
    expect(rows).toHaveLength(1);
  });
});
