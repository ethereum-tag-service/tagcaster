import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const webDir = path.resolve(__dirname, "../../..");
const migrationsDir = path.join(webDir, "drizzle");

const sqlFiles = readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

describe("web/drizzle migrations", () => {
  it("every SQL file is in the journal, in order", () => {
    const journal = JSON.parse(readFileSync(path.join(migrationsDir, "meta", "_journal.json"), "utf8")) as {
      dialect: string;
      entries: { idx: number; tag: string }[];
    };
    expect(journal.dialect).toBe("postgresql");
    expect(journal.entries.map((e) => `${e.tag}.sql`)).toEqual(sqlFiles);
    expect(journal.entries.map((e) => e.idx)).toEqual(sqlFiles.map((_, i) => i));
  });

  // Additive only, so the previous deployment still runs on the migrated
  // schema and a rollback is a promotion, not a down-migration.
  it.each(sqlFiles)("%s is additive (no DROP, RENAME, TRUNCATE, or column type change)", (file) => {
    const text = readFileSync(path.join(migrationsDir, file), "utf8");
    expect(text).not.toMatch(/\bDROP\b/i);
    expect(text).not.toMatch(/\bRENAME\b/i);
    expect(text).not.toMatch(/\bTRUNCATE\b/i);
    expect(text).not.toMatch(/\bALTER\s+COLUMN\b[^;]*\bTYPE\b/i);
    expect(text).not.toMatch(/\bSET\s+NOT\s+NULL\b/i);
  });
});

describe("db:migrate script", () => {
  it("refuses to run without DATABASE_URL_UNPOOLED and ignores DATABASE_URL", () => {
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: "postgres://user:pw@example.invalid/db" };
    delete env.DATABASE_URL_UNPOOLED;
    const run = spawnSync(process.execPath, [path.join(webDir, "scripts", "db-migrate.mjs")], {
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/DATABASE_URL_UNPOOLED is not set/);
    expect(run.stdout + run.stderr).not.toContain("pw@");
  });
});
