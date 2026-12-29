import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";

// server-only throws outside the react-server condition; server-only.test.ts
// checks the guard itself.
vi.mock("server-only", () => ({}));

const { addFollow, deletePersonData, listFollows, removeFollow } = await import("@/lib/db/follows");

// In-process Postgres (PGlite, WASM): the real migrations, no network.
const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)).rows as T[];
}

async function eventsFor(fid: number) {
  return rows<{ type: string; tag: string | null; reference: string | null }>(
    sql`SELECT type, tag, reference FROM events WHERE fid = ${fid} ORDER BY id`,
  );
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE follows, events`);
});

describe("schema from migrations", () => {
  it("follows has exactly fid, machine_name, display, created_at (no chain column)", async () => {
    const cols = await rows<{ column_name: string; data_type: string; is_nullable: string }>(sql`
      SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'follows' ORDER BY ordinal_position
    `);
    expect(cols).toEqual([
      { column_name: "fid", data_type: "bigint", is_nullable: "NO" },
      { column_name: "machine_name", data_type: "text", is_nullable: "NO" },
      { column_name: "display", data_type: "text", is_nullable: "NO" },
      { column_name: "created_at", data_type: "timestamp with time zone", is_nullable: "NO" },
    ]);
  });

  it("events has id, fid, type, tag, created_at, reference", async () => {
    const cols = await rows<{ column_name: string; is_nullable: string }>(sql`
      SELECT column_name, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'events' ORDER BY ordinal_position
    `);
    expect(cols).toEqual([
      { column_name: "id", is_nullable: "NO" },
      { column_name: "fid", is_nullable: "NO" },
      { column_name: "type", is_nullable: "NO" },
      { column_name: "tag", is_nullable: "YES" },
      { column_name: "created_at", is_nullable: "NO" },
      { column_name: "reference", is_nullable: "YES" },
    ]);
  });

  it("a person and tag pair can exist only once (primary key)", async () => {
    await db.execute(sql`INSERT INTO follows (fid, machine_name, display) VALUES (1, 'art', 'Art')`);
    await expect(
      db.execute(sql`INSERT INTO follows (fid, machine_name, display) VALUES (1, 'art', 'ART')`),
    ).rejects.toThrow();
    await db.execute(sql`INSERT INTO follows (fid, machine_name, display) VALUES (2, 'art', 'Art')`);
  });

  it("first_follow can be recorded only once per fid; other event types repeat", async () => {
    await db.execute(sql`INSERT INTO events (fid, type) VALUES (1, 'first_follow')`);
    await expect(db.execute(sql`INSERT INTO events (fid, type) VALUES (1, 'first_follow')`)).rejects.toThrow();
    await db.execute(sql`INSERT INTO events (fid, type, tag) VALUES (1, 'other', 'art'), (1, 'other', 'art')`);
    await db.execute(sql`INSERT INTO events (fid, type) VALUES (2, 'first_follow')`);
  });

  it("created_at defaults to now", async () => {
    await addFollow(db, 1, "art", "Art");
    const [row] = await rows<{ fresh: boolean }>(
      sql`SELECT now() - created_at < interval '1 minute' AS fresh FROM follows`,
    );
    expect(row.fresh).toBe(true);
  });
});

describe("addFollow", () => {
  it("adds a follow and records first_follow with no tag", async () => {
    expect(await addFollow(db, 42, "art", "Art")).toEqual({ added: true, firstFollow: true });
    expect(await listFollows(db, 42)).toEqual([{ machineName: "art", display: "Art", createdAt: expect.any(Date) }]);
    expect(await eventsFor(42)).toEqual([{ type: "first_follow", tag: null, reference: null }]);
  });

  it("is idempotent for the same pair and keeps the first display", async () => {
    await addFollow(db, 42, "art", "Art");
    expect(await addFollow(db, 42, "art", "ART")).toEqual({ added: false, firstFollow: false });
    expect(await listFollows(db, 42)).toEqual([{ machineName: "art", display: "Art", createdAt: expect.any(Date) }]);
    expect(await eventsFor(42)).toHaveLength(1);
  });

  it("records first_follow only for the first tag", async () => {
    await addFollow(db, 42, "art", "Art");
    expect(await addFollow(db, 42, "music", "Music")).toEqual({ added: true, firstFollow: false });
    expect(await eventsFor(42)).toHaveLength(1);
  });

  it("keeps first_follow after the person unfollows everything, and does not record it again", async () => {
    await addFollow(db, 42, "art", "Art");
    expect(await removeFollow(db, 42, "art")).toBe(true);
    expect(await listFollows(db, 42)).toEqual([]);
    expect(await eventsFor(42)).toHaveLength(1);
    expect(await addFollow(db, 42, "art", "Art")).toEqual({ added: true, firstFollow: false });
    expect(await eventsFor(42)).toHaveLength(1);
  });

  it("keeps people separate", async () => {
    await addFollow(db, 1, "art", "Art");
    expect(await addFollow(db, 2, "art", "Art")).toEqual({ added: true, firstFollow: true });
  });

  it("rejects an invalid fid or empty tag", async () => {
    await expect(addFollow(db, 0, "art", "Art")).rejects.toThrow(/fid/);
    await expect(addFollow(db, 1.5, "art", "Art")).rejects.toThrow(/fid/);
    await expect(addFollow(db, 1, "", "")).rejects.toThrow(/machineName/);
  });
});

describe("removeFollow and listFollows", () => {
  it("returns false for a tag not followed", async () => {
    expect(await removeFollow(db, 42, "art")).toBe(false);
  });

  it("lists only the person's follows, oldest first", async () => {
    await db.execute(sql`
      INSERT INTO follows (fid, machine_name, display, created_at) VALUES
        (42, 'zebra', 'Zebra', '2026-01-01T00:00:00Z'),
        (42, 'art', 'Art', '2026-01-02T00:00:00Z'),
        (7, 'other', 'Other', '2026-01-01T00:00:00Z')
    `);
    expect((await listFollows(db, 42)).map((f) => f.machineName)).toEqual(["zebra", "art"]);
  });
});

describe("deletePersonData", () => {
  it("deletes the person's follows and events, and no one else's", async () => {
    await addFollow(db, 42, "art", "Art");
    await addFollow(db, 42, "music", "Music");
    await addFollow(db, 7, "art", "Art");
    expect(await deletePersonData(db, 42)).toEqual({ follows: 2, events: 1 });
    expect(await listFollows(db, 42)).toEqual([]);
    expect(await eventsFor(42)).toEqual([]);
    expect(await listFollows(db, 7)).toHaveLength(1);
    expect(await eventsFor(7)).toHaveLength(1);
  });

  it("is a no-op for an unknown person", async () => {
    expect(await deletePersonData(db, 99)).toEqual({ follows: 0, events: 0 });
  });
});
