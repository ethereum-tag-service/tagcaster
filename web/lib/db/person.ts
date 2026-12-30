import "server-only";

import { sql } from "drizzle-orm";
import { events, followCounts, follows, sessions } from "@/db/schema";
import type { Db } from "./index";

// Deleting a person's data: the one place that removes everything Tagcaster's database holds for a Farcaster ID.
// The mini app's "Delete my data" (DELETE /api/me/data, lib/person/api.ts) calls deletePersonData.
//
// Every table with a fid column must be cleared here. lib/db/__tests__/person.test.ts lists the tables that hold a fid
// (from the migrated schema) and fails when one is not deleted, so a bead that adds such a table (digests, the send
// log, share codes) must extend deletePersonData and that test in the same change.
//
// Digests: when they exist, deleting must also cancel a digest not yet sent (delete its queued row, or mark it
// cancelled where the sender checks before sending). There are none yet.

export interface DeletePersonDataResult {
  /** Follow rows deleted. */
  follows: number;
  /** Event rows deleted (today: the first_follow event). */
  events: number;
}

function rowsOf<T>(result: unknown): T[] {
  return (result as { rows: T[] }).rows;
}

/**
 * Delete everything stored for a person: follows, events, their follow count and every sign-in session (so a session
 * token kept in any browser stops working at once). The result counts follows and events only; its shape is the API's
 * (DELETE /api/me/data).
 *
 * The count is decremented by the follows this statement deleted, not deleted outright: a follow added concurrently is
 * not in this statement's snapshot, so it survives, while an UPDATE or DELETE of the counter row acts on the row's
 * latest committed version (READ COMMITTED), which already counts it. Deleting the counter would leave that follow
 * uncounted. A second statement then removes the counter row if it is at 0; its WHERE is rechecked on the latest
 * version, so a concurrent increment keeps the row.
 *
 * Neon's HTTP driver has no interactive transactions, so the two statements are separate; the second only cleans up.
 */
export async function deletePersonData(db: Db, fid: number): Promise<DeletePersonDataResult> {
  if (!Number.isSafeInteger(fid) || fid <= 0) throw new Error(`Invalid fid: ${fid}`);
  const result = await db.execute(sql`
    WITH deleted_follows AS (
      DELETE FROM ${follows} WHERE fid = ${fid} RETURNING 1
    ), deleted_events AS (
      DELETE FROM ${events} WHERE fid = ${fid} RETURNING 1
    ), deleted_sessions AS (
      DELETE FROM ${sessions} WHERE fid = ${fid} RETURNING 1
    ), uncounted AS (
      UPDATE ${followCounts} SET count = ${followCounts}.count - (SELECT count(*) FROM deleted_follows)::int
      WHERE ${followCounts}.fid = ${fid}
      RETURNING count
    )
    SELECT
      (SELECT count(*) FROM deleted_follows)::int AS follows,
      (SELECT count(*) FROM deleted_events)::int AS events,
      (SELECT count(*) FROM deleted_sessions)::int AS sessions,
      (SELECT count(*) FROM uncounted)::int AS uncounted
  `);
  await db.execute(sql`DELETE FROM ${followCounts} WHERE fid = ${fid} AND count = 0`);
  const [row] = rowsOf<{ follows: number; events: number }>(result);
  return { follows: row.follows, events: row.events };
}
