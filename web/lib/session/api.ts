import "server-only";

import { verifyFarcasterAuth, type AuthResult, bearerToken } from "@/lib/auth";
import { hashSessionToken, newSessionToken } from "@/lib/auth/session";
import { getDb, type Db } from "@/lib/db";
import { createSession } from "@/lib/db/sessions";
import { fixedWindowLimiter, upstashWindowCounter, type RateLimiter } from "@/lib/rate-limit";
import { claimsSessionToken } from "@/lib/session-token";

// Sign-in sessions for the mini app on Farcaster web (tagcaster-88r.52).
//
//   POST /api/session → 201 { token, fid, expiresAt }   (expiresAt: ISO 8601, 30 days after now, fixed)
//
// Only a verified Quick Auth JWT creates a session, and only one issued at most SIGN_IN_MAX_AGE_SECONDS ago (its
// `iat`): the mini app asks for a session right after a sign-in, and an older token (one still in a browser's memory
// after "delete my data", say) cannot bring a session back. A session token never creates or extends a session. No
// body, query or path is read.
//
// Errors: { error: { code, message } } with 401 unauthenticated, 429 rate_limited (Retry-After), 503 auth_unavailable
// / unavailable. Every response, errors included, is `Cache-Control: private, no-store`. The token is in the 201 body
// only; it and its hash are never logged.

/** Sessions created per person per window. A sign-in makes one; the limit only bounds abuse. */
export const SESSION_RATE_LIMIT = 10;
export const SESSION_RATE_WINDOW_SECONDS = 60;
/**
 * How old a Quick Auth token may be to create a session. Quick Auth stamps `iat` when it issues the token, after the
 * person approved on their phone, and the mini app asks right after; 5 minutes leaves room for a slow network, an
 * approval that lands after the mini app's 2-minute wait, and clock skew, and is far shorter than the token's own
 * hour.
 */
export const SIGN_IN_MAX_AGE_SECONDS = 300;
/** An `iat` this far ahead of the server's clock is still accepted (clock skew). */
export const SIGN_IN_FUTURE_SKEW_SECONDS = 60;

export const NO_STORE = "private, no-store";

export type SessionErrorCode = "unauthenticated" | "rate_limited" | "auth_unavailable" | "unavailable";

export interface SessionApiDeps {
  /** The Quick Auth check; must not accept session tokens. */
  verify: (request: Request) => Promise<AuthResult>;
  db: () => Db;
  limiter: RateLimiter;
  now?: () => number;
  newToken?: () => string;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": NO_STORE, ...headers },
  });
}

function fail(status: number, code: SessionErrorCode, message: string, headers: Record<string, string> = {}): Response {
  return json(status, { error: { code, message } }, headers);
}

const unauthenticated = (message: string) => fail(401, "unauthenticated", message, { "WWW-Authenticate": "Bearer" });
const unavailable = () => fail(503, "unavailable", "Staying signed in is unavailable right now. Try again soon.");

/** Runs a handler; an unexpected error (the database, most often) is a 503, logged by name and code only. */
async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
    const code = e?.code ?? e?.cause?.code;
    console.error(`[session] create failed: ${typeof e?.name === "string" ? e.name : "Error"}${typeof code === "string" ? ` (${code})` : ""}`);
    return unavailable();
  }
}

export function createSessionHandlers(deps: SessionApiDeps) {
  const now = deps.now ?? Date.now;
  const newToken = deps.newToken ?? newSessionToken;
  return {
    async create(request: Request): Promise<Response> {
      return guarded(async () => {
        // A session token never makes another session (nor is it passed to the Quick Auth check).
        const bearer = bearerToken(request.headers.get("authorization"));
        if (bearer && claimsSessionToken(bearer)) return unauthenticated("Sign in with Farcaster to stay signed in.");
        const auth = await deps.verify(request);
        if (!auth.ok) {
          if (auth.status === 503) return fail(503, "auth_unavailable", "Sign-in can't be checked right now. Try again soon.");
          return unauthenticated(
            auth.reason === "expired" ? "Your sign-in has expired. Sign in again." : "Sign in with Farcaster to stay signed in.",
          );
        }
        const age = now() / 1000 - (auth.issuedAt ?? Number.NaN);
        if (!(age <= SIGN_IN_MAX_AGE_SECONDS && age >= -SIGN_IN_FUTURE_SKEW_SECONDS)) {
          return unauthenticated("Sign in again to stay signed in.");
        }
        const decision = await deps.limiter.hit(String(auth.fid));
        if (!decision.ok) {
          return fail(429, "rate_limited", "Too many requests. Try again in a minute.", {
            "Retry-After": String(decision.retryAfterSeconds),
          });
        }
        const token = newToken();
        const { expiresAt } = await createSession(deps.db(), auth.fid, hashSessionToken(token));
        return json(201, { token, fid: auth.fid, expiresAt: new Date(expiresAt).toISOString() });
      });
    },
  };
}

export type SessionHandlerName = keyof ReturnType<typeof createSessionHandlers>;

/**
 * What the route file calls: builds the default handlers on first use and runs one. Any throw on any path (building the
 * handlers included) is a 503 with `Cache-Control: private, no-store`, never a framework 500.
 */
export async function handleSessionRequest(
  name: SessionHandlerName,
  request: Request,
  handlers: () => ReturnType<typeof createSessionHandlers> = sessionHandlers,
): Promise<Response> {
  return guarded(() => handlers()[name](request));
}

let defaultHandlers: ReturnType<typeof createSessionHandlers> | undefined;

/** The handlers the route uses: Quick Auth only (never a session token), the Neon database, the Upstash limiter. */
export function sessionHandlers(): ReturnType<typeof createSessionHandlers> {
  return (defaultHandlers ??= createSessionHandlers({
    verify: (request) => verifyFarcasterAuth(request),
    db: getDb,
    limiter: fixedWindowLimiter({
      name: "session",
      limit: SESSION_RATE_LIMIT,
      windowSeconds: SESSION_RATE_WINDOW_SECONDS,
      counter: upstashWindowCounter(),
    }),
  }));
}
