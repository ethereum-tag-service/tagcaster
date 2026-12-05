/**
 * runMigrations against a real Postgres, one fresh database per case.
 * Opt-in: runs with TAGCASTER_FORK_TEST=1 (scripts/fork-test.sh provides the server).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN = process.env.TAGCASTER_FORK_TEST === "1";

describe.skipIf(!RUN)("runMigrations (real Postgres)", () => {
  let mod: typeof import("../migrate.js");
  let admin: pg.Pool;
  let migrationCount: number;
  const pools: pg.Pool[] = [];
  const names = ["mig_fresh", "mig_pushed", "mig_upgrade", "mig_upgrade_0005"];
  const base = () => ({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  const quiet = () => {};

  async function freshDb(name: string): Promise<pg.Pool> {
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.query(`CREATE DATABASE ${name}`);
    const pool = new pg.Pool({ ...base(), database: name, max: 2 });
    pools.push(pool);
    return pool;
  }

  const exists = async (pool: pg.Pool, rel: string) =>
    (await pool.query("SELECT to_regclass($1)::text AS t", [rel])).rows[0].t !== null;

  beforeAll(async () => {
    mod = await import("../migrate.js");
    admin = new pg.Pool({ ...base(), database: process.env.DB_NAME, max: 1 });
    migrationCount = JSON.parse(fs.readFileSync(path.join(mod.MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8")).entries.length;
  });

  afterAll(async () => {
    for (const p of pools) await p.end();
    for (const name of names) await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
  });

  it("empty database: applies every migration, then a rerun is a no-op", async () => {
    const pool = await freshDb("mig_fresh");
    expect(await mod.runMigrations(pool, undefined, quiet)).toEqual({ applied: migrationCount, total: migrationCount });
    expect(await mod.runMigrations(pool, undefined, quiet)).toEqual({ applied: 0, total: migrationCount });
    expect(await exists(pool, "public.tag_jobs")).toBe(true);
    expect(await exists(pool, "public.hub_cursor")).toBe(true);
  });

  it("database at 0003 with a queued job: 0004 adds the nullable target-data columns and keeps the row", async () => {
    // A migrations folder that stops at 0003, as deployed before tagcaster-u4g.
    const journal = JSON.parse(fs.readFileSync(path.join(mod.MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"));
    const before = fs.mkdtempSync(path.join(os.tmpdir(), "tagcaster-mig-"));
    fs.mkdirSync(path.join(before, "meta"));
    const entries = journal.entries.filter((e: { idx: number }) => e.idx <= 3);
    for (const e of entries) fs.copyFileSync(path.join(mod.MIGRATIONS_FOLDER, `${e.tag}.sql`), path.join(before, `${e.tag}.sql`));
    fs.writeFileSync(path.join(before, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));

    const pool = await freshDb("mig_upgrade");
    expect(await mod.runMigrations(pool, before, quiet)).toEqual({ applied: 4, total: 4 });
    await pool.query(
      `INSERT INTO tag_jobs (job_id, cast_hash, fid, target_uri, record_type, tags, tag_count)
       VALUES ('old', 'old', 1, 'https://warpcast.com/~/conversations/0xold', 'discovery', '["#a"]'::jsonb, 1)`,
    );

    expect(await mod.runMigrations(pool, undefined, quiet)).toEqual({
      applied: migrationCount - 4,
      total: migrationCount,
    });
    const { rows } = await pool.query(
      "SELECT status, author_username, cast_text, cast_timestamp FROM tag_jobs WHERE job_id = 'old'",
    );
    expect(rows).toEqual([{ status: "PENDING", author_username: null, cast_text: null, cast_timestamp: null }]);
    const cols = await pool.query(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_name = 'tag_jobs' AND column_name IN ('author_username', 'cast_text', 'cast_timestamp')
       ORDER BY column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "author_username", data_type: "text", is_nullable: "YES" },
      { column_name: "cast_text", data_type: "text", is_nullable: "YES" },
      { column_name: "cast_timestamp", data_type: "bigint", is_nullable: "YES" },
    ]);
  });

  it("database at 0004 with a queued job: 0005 adds the nullable not_before column and keeps the row claimable", async () => {
    // A migrations folder that stops at 0004, as deployed before tagcaster-mau.
    const journal = JSON.parse(fs.readFileSync(path.join(mod.MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"));
    const before = fs.mkdtempSync(path.join(os.tmpdir(), "tagcaster-mig-"));
    fs.mkdirSync(path.join(before, "meta"));
    const entries = journal.entries.filter((e: { idx: number }) => e.idx <= 4);
    for (const e of entries) fs.copyFileSync(path.join(mod.MIGRATIONS_FOLDER, `${e.tag}.sql`), path.join(before, `${e.tag}.sql`));
    fs.writeFileSync(path.join(before, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));

    const pool = await freshDb("mig_upgrade_0005");
    expect(await mod.runMigrations(pool, before, quiet)).toEqual({ applied: 5, total: 5 });
    await pool.query(
      `INSERT INTO tag_jobs (job_id, cast_hash, fid, target_uri, record_type, tags, tag_count)
       VALUES ('old', 'old', 1, 'https://warpcast.com/~/conversations/0xold', 'discovery', '["#a"]'::jsonb, 1)`,
    );

    expect(await mod.runMigrations(pool, undefined, quiet)).toEqual({
      applied: migrationCount - 5,
      total: migrationCount,
    });
    const cols = await pool.query(
      `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
       WHERE table_name = 'tag_jobs' AND column_name IN ('not_before', 'visibility_passed_at')
       ORDER BY column_name`,
    );
    expect(cols.rows).toEqual([
      { column_name: "not_before", data_type: "timestamp without time zone", is_nullable: "YES", column_default: null },
      {
        column_name: "visibility_passed_at",
        data_type: "timestamp without time zone",
        is_nullable: "YES",
        column_default: null,
      },
    ]);
    // The row queued before the migration has no deferral and passes the claim filter.
    const { rows } = await pool.query(
      `SELECT status, not_before FROM tag_jobs
       WHERE job_id = 'old' AND status = 'PENDING' AND batch_id IS NULL AND (not_before IS NULL OR not_before <= NOW())`,
    );
    expect(rows).toEqual([{ status: "PENDING", not_before: null }]);
  });

  it("pushed database (tag_jobs, no journal): refuses and changes nothing", async () => {
    const pool = await freshDb("mig_pushed");
    await pool.query("CREATE TABLE tag_jobs (job_id text PRIMARY KEY)");
    await expect(mod.runMigrations(pool, undefined, quiet)).rejects.toThrow(/schema push/);
    expect(await exists(pool, '"drizzle"."__drizzle_migrations"')).toBe(false);
    expect(await exists(pool, "public.hub_cursor")).toBe(false);
  });
});
