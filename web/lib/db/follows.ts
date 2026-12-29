import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";
import { EVENT_FIRST_FOLLOW, events, follows } from "@/db/schema";
import type { Db } from "./index";

// Follow storage. Each function is one SQL statement, so it is atomic on any
// driver, Neon's HTTP driver included (no interactive transactions there).
// Callers pass the database: getDb() in the app, PGlite in tests.

export interface FollowRow {
  machineName: string;
  display: string;
  createdAt: Date;
}

export interface AddFollowResult {
  /** False when the person already followed this tag (nothing changed). */
  added: boolean;
  /** True when this was the person's first follow of any tag. */
  firstFollow: boolean;
}

export interface DeletePersonDataResult {
  follows: number;
  events: number;
}

function assertFid(fid: number): void {
  if (!Number.isSafeInteger(fid) || fid <= 0) throw new Error(`Invalid fid: ${fid}`);
}

function assertMachineName(machineName: string): void {
  if (machineName.length === 0) throw new Error("machineName is empty");
}

function rowsOf<T>(result: unknown): T[] {
  return (result as { rows: T[] }).rows;
}

/**
 * Follow a tag. Idempotent: following a tag already followed changes nothing,
 * display included. A person's first follow of any tag also records one
 * `first_follow` event (fid and time, no tag) in the same statement; the
 * partial unique index keeps it to one per fid, also under concurrent calls.
 */
export async function addFollow(db: Db, fid: number, machineName: string, display: string): Promise<AddFollowResult> {
  assertFid(fid);
  assertMachineName(machineName);
  const result = await db.execute(sql`
    WITH new_follow AS (
      INSERT INTO ${follows} (fid, machine_name, display)
      VALUES (${fid}, ${machineName}, ${display})
      ON CONFLICT (fid, machine_name) DO NOTHING
      RETURNING fid
    ), first_follow AS (
      INSERT INTO ${events} (fid, type)
      SELECT fid, ${EVENT_FIRST_FOLLOW} FROM new_follow
      ON CONFLICT (fid) WHERE type = 'first_follow' DO NOTHING
      RETURNING id
    )
    SELECT
      (SELECT count(*) FROM new_follow)::int AS added,
      (SELECT count(*) FROM first_follow)::int AS first_follow
  `);
  const [row] = rowsOf<{ added: number; first_follow: number }>(result);
  return { added: row.added > 0, firstFollow: row.first_follow > 0 };
}

/** Unfollow a tag. Returns false when the person did not follow it. Events are kept. */
export async function removeFollow(db: Db, fid: number, machineName: string): Promise<boolean> {
  assertFid(fid);
  const removed = await db
    .delete(follows)
    .where(and(eq(follows.fid, fid), eq(follows.machineName, machineName)))
    .returning({ fid: follows.fid });
  return removed.length > 0;
}

/** The tags a person follows, oldest follow first. */
export async function listFollows(db: Db, fid: number): Promise<FollowRow[]> {
  assertFid(fid);
  return db
    .select({ machineName: follows.machineName, display: follows.display, createdAt: follows.createdAt })
    .from(follows)
    .where(eq(follows.fid, fid))
    .orderBy(asc(follows.createdAt), asc(follows.machineName));
}

/** Delete everything stored for a person: follows and events. */
export async function deletePersonData(db: Db, fid: number): Promise<DeletePersonDataResult> {
  assertFid(fid);
  const result = await db.execute(sql`
    WITH deleted_follows AS (
      DELETE FROM ${follows} WHERE fid = ${fid} RETURNING 1
    ), deleted_events AS (
      DELETE FROM ${events} WHERE fid = ${fid} RETURNING 1
    )
    SELECT
      (SELECT count(*) FROM deleted_follows)::int AS follows,
      (SELECT count(*) FROM deleted_events)::int AS events
  `);
  const [row] = rowsOf<{ follows: number; events: number }>(result);
  return { follows: row.follows, events: row.events };
}
