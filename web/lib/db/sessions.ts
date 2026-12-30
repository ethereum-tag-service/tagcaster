import "server-only";

import { and, eq, gt, sql } from "drizzle-orm";
import { sessions } from "@/db/schema";
import type { Db } from "./index";

// Sign-in sessions for the mini app on Farcaster web (tagcaster-88r.52). Only the SHA-256 of a token is stored or
// looked up here (lib/auth/session.ts hashes it); the token itself never reaches the database. Each function is one
// statement (Neon's HTTP driver has no interactive transactions). Times come from the database's clock: a session's
// expiry is set and checked with now(), never with the server's clock.
//
// deletePersonData (lib/db/person.ts) deletes every session of a fid.

/** A session lasts this long from sign-in. Use does not extend it. */
export const SESSION_DAYS = 30;
/** Sessions kept per person (one per browser, roughly). Creating one more removes the oldest. */
export const MAX_SESSIONS_PER_FID = 10;

function rowsOf<T>(result: unknown): T[] {
  return (result as { rows: T[] }).rows;
}

/**
 * Stores a new session for `fid` and returns its expiry (milliseconds since the epoch, from the database's clock).
 *
 * The same statement deletes every expired session (everyone's) and the fid's oldest live sessions beyond
 * MAX_SESSIONS_PER_FID - 1, so with the new one the fid has at most MAX_SESSIONS_PER_FID (newest kept). Two sessions
 * created at the same moment for one fid do not see each other, so the cap can be passed by one until the next
 * creation; it bounds growth, it is not a security limit.
 */
export async function createSession(db: Db, fid: number, tokenHash: string): Promise<{ expiresAt: number }> {
  if (!Number.isSafeInteger(fid) || fid <= 0) throw new Error(`Invalid fid: ${fid}`);
  if (!/^[0-9a-f]{64}$/.test(tokenHash)) throw new Error("Invalid session token hash");
  const result = await db.execute(sql`
    WITH purged AS (
      DELETE FROM ${sessions} WHERE expires_at <= now() RETURNING 1
    ), trimmed AS (
      DELETE FROM ${sessions} WHERE token_hash IN (
        SELECT token_hash FROM ${sessions}
        WHERE fid = ${fid} AND expires_at > now()
        ORDER BY created_at DESC, token_hash DESC
        OFFSET ${MAX_SESSIONS_PER_FID - 1}
      )
      RETURNING 1
    ), inserted AS (
      INSERT INTO ${sessions} (token_hash, fid, expires_at)
      VALUES (${tokenHash}, ${fid}, now() + make_interval(days => ${SESSION_DAYS}))
      RETURNING expires_at
    )
    SELECT floor(extract(epoch FROM expires_at) * 1000)::float8 AS expires_ms FROM inserted
  `);
  const [row] = rowsOf<{ expires_ms: number | string }>(result);
  return { expiresAt: Number(row.expires_ms) };
}

/** The fid of the live session with this token hash, or null (unknown, expired or deleted). */
export async function findSessionFid(db: Db, tokenHash: string): Promise<number | null> {
  const rows = await db
    .select({ fid: sessions.fid })
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, sql`now()`)))
    .limit(1);
  return rows[0]?.fid ?? null;
}
