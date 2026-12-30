import "server-only";

import type { AuthResult } from "@/lib/auth";
import { verifyPersonAuth } from "@/lib/auth/session";
import { getDb, type Db } from "@/lib/db";
import { deletePersonData } from "@/lib/db/person";
import { fixedWindowLimiter, upstashWindowCounter, type RateLimiter } from "@/lib/rate-limit";

// The signed-in person's own data.
//
//   DELETE /api/me/data → 200 { deleted: { follows, events } }   (counts of rows deleted; 0 when nothing was stored)
//
// Errors: { error: { code, message } } with 401 unauthenticated, 429 rate_limited (Retry-After),
// 503 auth_unavailable / unavailable.
//
// The Farcaster ID comes only from verifyPersonAuth (Authorization: Bearer: a session token or a Quick Auth JWT,
// lib/auth/session.ts); no body, query or path is read. Every response, errors included, is `Cache-Control: private,
// no-store`. Tokens are never logged. What is deleted is decided in one place, deletePersonData (lib/db/person.ts),
// which also deletes every sign-in session of the person.

/** Deletions per person per window. A deletion is idempotent; the limit only bounds cost. */
export const PERSON_DATA_RATE_LIMIT = 10;
export const PERSON_DATA_RATE_WINDOW_SECONDS = 60;

export const NO_STORE = "private, no-store";

export type PersonDataErrorCode = "unauthenticated" | "rate_limited" | "auth_unavailable" | "unavailable";

export interface PersonDataApiDeps {
  verify: (request: Request) => Promise<AuthResult>;
  db: () => Db;
  limiter: RateLimiter;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": NO_STORE, ...headers },
  });
}

function fail(status: number, code: PersonDataErrorCode, message: string, headers: Record<string, string> = {}): Response {
  return json(status, { error: { code, message } }, headers);
}

// Not "nothing was changed": the first statement of deletePersonData may have committed before the cleanup statement
// (or Neon's response) failed. Deleting again is safe.
const unavailable = () => fail(503, "unavailable", "Your data may not be fully deleted. Try again.");

/** Runs a handler; an unexpected error (the database, most often) is a 503, logged by name and code only. */
async function guarded(label: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
    const code = e?.code ?? e?.cause?.code;
    console.error(`[person-data] ${label} failed: ${typeof e?.name === "string" ? e.name : "Error"}${typeof code === "string" ? ` (${code})` : ""}`);
    return unavailable();
  }
}

export function createPersonDataHandlers(deps: PersonDataApiDeps) {
  return {
    async deleteAll(request: Request): Promise<Response> {
      return guarded("delete", async () => {
        const auth = await deps.verify(request);
        if (!auth.ok) {
          if (auth.status === 503) return fail(503, "auth_unavailable", "Sign-in can't be checked right now. Try again soon.");
          const message =
            auth.reason === "expired" ? "Your sign-in has expired. Sign in again." : "Sign in with Farcaster to delete your data.";
          return fail(401, "unauthenticated", message, { "WWW-Authenticate": "Bearer" });
        }
        const decision = await deps.limiter.hit(String(auth.fid));
        if (!decision.ok) {
          return fail(429, "rate_limited", "Too many requests. Try again in a minute.", {
            "Retry-After": String(decision.retryAfterSeconds),
          });
        }
        const deleted = await deletePersonData(deps.db(), auth.fid);
        return json(200, { deleted });
      });
    },
  };
}

export type PersonDataHandlerName = keyof ReturnType<typeof createPersonDataHandlers>;

/**
 * What the route file calls: builds the default handlers on first use and runs one. Any throw on any path (building the
 * handlers included) is a 503 with `Cache-Control: private, no-store`, never a framework 500.
 */
export async function handlePersonDataRequest(
  name: PersonDataHandlerName,
  request: Request,
  handlers: () => ReturnType<typeof createPersonDataHandlers> = personDataHandlers,
): Promise<Response> {
  return guarded(name, () => handlers()[name](request));
}

let defaultHandlers: ReturnType<typeof createPersonDataHandlers> | undefined;

/** The handlers the route uses: a session or Quick Auth, the Neon database, the Upstash limiter. */
export function personDataHandlers(): ReturnType<typeof createPersonDataHandlers> {
  return (defaultHandlers ??= createPersonDataHandlers({
    verify: (request) => verifyPersonAuth(request, { db: getDb }),
    db: getDb,
    limiter: fixedWindowLimiter({
      name: "person-data",
      limit: PERSON_DATA_RATE_LIMIT,
      windowSeconds: PERSON_DATA_RATE_WINDOW_SECONDS,
      counter: upstashWindowCounter(),
    }),
  }));
}
