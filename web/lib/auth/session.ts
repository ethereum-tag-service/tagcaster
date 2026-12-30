import "server-only";

// Sign-in sessions (tagcaster-88r.52): the mini app on Farcaster web keeps a session token in localStorage and sends
// it as `Authorization: Bearer`, so a reload or a new page does not ask Farcaster for sign-in again. Created only from
// a verified, recent Quick Auth token (POST /api/session, lib/session/api.ts); 30 days, fixed; deleted with the
// person's data.
//
// verifyPersonAuth is what every personal API uses: a session token or a Quick Auth JWT. A session token is checked
// for shape before any database call, then looked up by its SHA-256 (the token itself is never stored). A session
// token or its hash is never logged, and never put in an error or a refusal.

import { createHash, randomBytes } from "node:crypto";
import type { Db } from "@/lib/db";
import { findSessionFid } from "@/lib/db/sessions";
import { claimsSessionToken, isSessionToken, SESSION_TOKEN_PREFIX } from "@/lib/session-token";
import { bearerToken, verifyFarcasterAuth, type AuthResult } from "./index";

/** A new session token: the prefix and 32 bytes from the crypto RNG, base64url. */
export function newSessionToken(): string {
  return `${SESSION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** The SHA-256 of a session token, lowercase hex: what the database stores and looks up. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export interface VerifyPersonAuthDeps {
  db: () => Db;
  /** The Quick Auth check. Default: verifyFarcasterAuth. */
  verifyJwt?: (request: Pick<Request, "headers">) => Promise<AuthResult>;
}

function isFid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * The verified Farcaster ID for a personal API request, from `Authorization: Bearer`:
 *
 * - a session token: its shape is checked first (a malformed one is refused without a database call), then the live
 *   session is looked up with the database's clock. Unknown, expired or deleted: 401. The database failing: 503, not
 *   401 (the mini app forgets a stored session on a 401, and an outage must not sign everybody out).
 * - anything else: the Quick Auth check (verifyFarcasterAuth).
 */
export async function verifyPersonAuth(request: Pick<Request, "headers">, deps: VerifyPersonAuthDeps): Promise<AuthResult> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return { ok: false, reason: "missing", status: 401 };
  if (!claimsSessionToken(token)) return (deps.verifyJwt ?? verifyFarcasterAuth)(request);
  if (!isSessionToken(token)) return { ok: false, reason: "malformed", status: 401 };
  let fid: number | null;
  try {
    fid = await findSessionFid(deps.db(), hashSessionToken(token));
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
    const code = e?.code ?? e?.cause?.code;
    // Name and code only: a message could carry the query and its parameters.
    console.error(`[auth] session lookup failed: ${typeof e?.name === "string" ? e.name : "Error"}${typeof code === "string" ? ` (${code})` : ""}`);
    return { ok: false, reason: "unavailable", status: 503 };
  }
  if (!isFid(fid)) return { ok: false, reason: "invalid", status: 401 };
  return { ok: true, fid };
}
