import fs from "node:fs";
import path from "node:path";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { MIGRATIONS_FOLDER, assertNotPushed, formatErrorChain, runMigrations } from "../migrate.js";

/** Pool stub whose to_regclass lookups resolve only for `existing` relations. */
function stubPool(existing: string[]) {
  const query = vi.fn(async (_text: string, params?: unknown[]) => {
    const name = params?.[0] as string;
    return { rows: [{ t: existing.includes(name) ? name : null }] };
  });
  return { pool: { query } as unknown as pg.Pool, query };
}

const JOURNAL = '"drizzle"."__drizzle_migrations"';

describe("migrate entry", () => {
  it("resolves the migrations folder next to src/ and dist/", () => {
    const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"));
    expect(journal.entries.length).toBeGreaterThan(0);
  });

  it("0004 adds the target-data columns to tag_jobs, all nullable (tagcaster-u4g)", () => {
    const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"));
    const entry = journal.entries.find((e: { idx: number }) => e.idx === 4);
    expect(entry).toBeDefined();
    const statements = fs
      .readFileSync(path.join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim());
    expect(statements).toEqual([
      'ALTER TABLE "tag_jobs" ADD COLUMN "author_username" text;',
      'ALTER TABLE "tag_jobs" ADD COLUMN "cast_text" text;',
      'ALTER TABLE "tag_jobs" ADD COLUMN "cast_timestamp" bigint;',
    ]);

    // The drizzle schema (what the app reads and writes) has the same three columns, nullable.
    const snapshot = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_FOLDER, "meta", "0004_snapshot.json"), "utf8"));
    const columns = snapshot.tables["public.tag_jobs"].columns;
    expect(columns.author_username).toMatchObject({ type: "text", notNull: false });
    expect(columns.cast_text).toMatchObject({ type: "text", notNull: false });
    expect(columns.cast_timestamp).toMatchObject({ type: "bigint", notNull: false });
  });

  it("accepts an empty database", async () => {
    await expect(assertNotPushed(stubPool([]).pool)).resolves.toBeUndefined();
  });

  it("accepts a migrated database (tag_jobs and journal)", async () => {
    await expect(assertNotPushed(stubPool(["public.tag_jobs", JOURNAL]).pool)).resolves.toBeUndefined();
  });

  it("refuses a pushed database (tag_jobs, no journal)", async () => {
    await expect(assertNotPushed(stubPool(["public.tag_jobs"]).pool)).rejects.toThrow(
      /tag_jobs exists but drizzle.__drizzle_migrations does not[\s\S]*empty database/,
    );
  });

  it("runMigrations refuses a pushed database before migrating", async () => {
    const { pool, query } = stubPool(["public.tag_jobs"]);
    await expect(runMigrations(pool, MIGRATIONS_FOLDER, () => {})).rejects.toThrow(/schema push/);
    // Only the two to_regclass lookups ran: no DDL, no journal creation.
    expect(query).toHaveBeenCalledTimes(2);
    for (const call of query.mock.calls) expect(call[0]).toMatch(/to_regclass/);
  });
});

describe("formatErrorChain", () => {
  const refused = (addr: string) =>
    Object.assign(new Error(`connect ECONNREFUSED ${addr}`), { code: "ECONNREFUSED" });

  it("walks .cause and AggregateError.errors with code and message per level", () => {
    const agg = new AggregateError([refused("::1:5434"), refused("127.0.0.1:5434")], "");
    const wrapped = new Error("Failed query: select 1", { cause: agg });
    wrapped.name = "DrizzleQueryError";
    expect(formatErrorChain(wrapped)).toEqual([
      "DrizzleQueryError: Failed query: select 1",
      "  AggregateError: (no message)",
      "    Error [ECONNREFUSED]: connect ECONNREFUSED ::1:5434",
      "    Error [ECONNREFUSED]: connect ECONNREFUSED 127.0.0.1:5434",
    ]);
  });

  it("handles non-Error values and cycles", () => {
    expect(formatErrorChain("boom")).toEqual(["boom"]);
    const a = new Error("a");
    a.cause = a;
    expect(formatErrorChain(a)).toEqual(["Error: a"]);
  });
});
