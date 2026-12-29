import "server-only";

import { asc, eq, sql } from "drizzle-orm";
import { EVENT_FIRST_FOLLOW, MAX_FOLLOWS, events, followCounts, follows } from "@/db/schema";
import type { Db } from "./index";

// Follow storage. Each write is one SQL statement, so it is atomic on any
// driver, Neon's HTTP driver included (no interactive transactions there);
// deletePersonData adds a second, cleanup-only statement (see there).
// Callers pass the database: getDb() in the app, PGlite in tests.
//
// follow_counts holds each person's number of follows. Only addFollow and
// removeFollow change follows rows, and each changes the count in the same
// statement; its CHECK constraint enforces MAX_FOLLOWS (see addFollow).

export interface FollowRow {
  machineName: string;
  display: string;
  createdAt: Date;
}

export type AddFollowResult =
  /** A new follow. `firstFollow`: the person's first follow of any tag (a first_follow event was recorded). */
  | { status: "added"; display: string; firstFollow: boolean }
  /** Already followed: nothing changed. `display` is the stored one when this statement could see it. */
  | { status: "exists"; display: string }
  /** The person follows MAX_FOLLOWS tags already: nothing changed. */
  | { status: "limit" };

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

/** SQLSTATE check_violation. */
const CHECK_VIOLATION = "23514";
const COUNT_CONSTRAINT = "follow_counts_count_range";

/**
 * True when `error` (or an error in its `cause` chain: drizzle wraps driver
 * errors) is the follow_counts CHECK constraint failing.
 */
function isFollowLimitViolation(error: unknown): boolean {
  for (let e = error, depth = 0; e && typeof e === "object" && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const { code, constraint } = e as { code?: unknown; constraint?: unknown };
    if (code === CHECK_VIOLATION && (constraint === undefined || constraint === COUNT_CONSTRAINT)) return true;
  }
  return false;
}

/**
 * Follow a tag. Idempotent: following a tag already followed changes nothing,
 * display included. Refused (status "limit") when the person follows
 * MAX_FOLLOWS tags already.
 *
 * One statement, so it is atomic on any driver:
 * - the follow row is inserted unless the person is at the limit in this
 *   statement's snapshot (the common refusal);
 * - follow_counts is incremented for an inserted row. INSERT ... ON CONFLICT
 *   DO UPDATE locks the counter row and updates its latest committed version,
 *   so two concurrent follows at 99 serialize there: the second one takes the
 *   count to 101, the CHECK constraint fails, and its whole statement (the
 *   follow row included) rolls back. That is the guarantee under concurrency;
 *   the snapshot check above is only the fast path;
 * - a person's first follow of any tag records one `first_follow` event (fid
 *   and time, no tag); the partial unique index keeps it to one per fid.
 */
export async function addFollow(db: Db, fid: number, machineName: string, display: string): Promise<AddFollowResult> {
  assertFid(fid);
  assertMachineName(machineName);
  let result;
  try {
    result = await db.execute(sql`
      WITH at_limit AS (
        SELECT EXISTS (
          SELECT 1 FROM ${followCounts} WHERE fid = ${fid} AND count >= ${MAX_FOLLOWS}
        ) AS v
      ), new_follow AS (
        INSERT INTO ${follows} (fid, machine_name, display)
        SELECT ${fid}, ${machineName}, ${display} FROM at_limit WHERE NOT at_limit.v
        ON CONFLICT (fid, machine_name) DO NOTHING
        RETURNING fid
      ), counted AS (
        INSERT INTO ${followCounts} (fid, count)
        SELECT fid, 1 FROM new_follow
        ON CONFLICT (fid) DO UPDATE SET count = ${followCounts}.count + 1
        RETURNING count
      ), first_follow AS (
        INSERT INTO ${events} (fid, type)
        SELECT fid, ${EVENT_FIRST_FOLLOW} FROM new_follow
        ON CONFLICT (fid) WHERE type = 'first_follow' DO NOTHING
        RETURNING id
      )
      SELECT
        (SELECT count(*) FROM new_follow)::int AS added,
        (SELECT count(*) FROM counted)::int AS counted,
        (SELECT count(*) FROM first_follow)::int AS first_follow,
        (SELECT v FROM at_limit) AS at_limit,
        (SELECT display FROM ${follows} WHERE fid = ${fid} AND machine_name = ${machineName}) AS existing_display
    `);
  } catch (error) {
    if (isFollowLimitViolation(error)) return { status: "limit" };
    throw error;
  }
  const [row] = rowsOf<{
    added: number;
    counted: number;
    first_follow: number;
    at_limit: boolean;
    existing_display: string | null;
  }>(result);
  if (row.added > 0) return { status: "added", display, firstFollow: row.first_follow > 0 };
  // The snapshot (taken before this statement's own insert) shows the row: already followed.
  if (row.existing_display !== null) return { status: "exists", display: row.existing_display };
  // Not inserted and not in the snapshot: either the limit refused it, or a
  // concurrent follow of the same tag committed first (ON CONFLICT DO NOTHING).
  if (row.at_limit) return { status: "limit" };
  return { status: "exists", display };
}

/**
 * Unfollow a tag: deletes the follow row and decrements follow_counts in the
 * same statement. Returns false when the person did not follow it (nothing
 * changed). Events are kept.
 */
export async function removeFollow(db: Db, fid: number, machineName: string): Promise<boolean> {
  assertFid(fid);
  const result = await db.execute(sql`
    WITH removed AS (
      DELETE FROM ${follows} WHERE fid = ${fid} AND machine_name = ${machineName}
      RETURNING fid
    ), uncounted AS (
      UPDATE ${followCounts} SET count = ${followCounts}.count - 1
      WHERE ${followCounts}.fid IN (SELECT fid FROM removed)
      RETURNING count
    )
    SELECT (SELECT count(*) FROM removed)::int AS removed, (SELECT count(*) FROM uncounted)::int AS uncounted
  `);
  const [row] = rowsOf<{ removed: number }>(result);
  return row.removed > 0;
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

/**
 * Delete everything stored for a person: follows, events and their count.
 *
 * The count is decremented by the follows this statement deleted, not deleted
 * outright: a follow added concurrently is not in this statement's snapshot,
 * so it survives, while an UPDATE or DELETE of the counter row acts on the row's
 * latest committed version (READ COMMITTED), which already counts it. Deleting
 * the counter would leave that follow uncounted. A second statement then
 * removes the counter row if it is at 0; its WHERE is rechecked on the latest
 * version, so a concurrent increment keeps the row.
 */
export async function deletePersonData(db: Db, fid: number): Promise<DeletePersonDataResult> {
  assertFid(fid);
  const result = await db.execute(sql`
    WITH deleted_follows AS (
      DELETE FROM ${follows} WHERE fid = ${fid} RETURNING 1
    ), deleted_events AS (
      DELETE FROM ${events} WHERE fid = ${fid} RETURNING 1
    ), uncounted AS (
      UPDATE ${followCounts} SET count = ${followCounts}.count - (SELECT count(*) FROM deleted_follows)::int
      WHERE ${followCounts}.fid = ${fid}
      RETURNING count
    )
    SELECT
      (SELECT count(*) FROM deleted_follows)::int AS follows,
      (SELECT count(*) FROM deleted_events)::int AS events,
      (SELECT count(*) FROM uncounted)::int AS uncounted
  `);
  await db.execute(sql`DELETE FROM ${followCounts} WHERE fid = ${fid} AND count = 0`);
  const [row] = rowsOf<{ follows: number; events: number }>(result);
  return { follows: row.follows, events: row.events };
}
