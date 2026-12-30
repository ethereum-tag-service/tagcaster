import "server-only";

import { MAX_FOLLOWS } from "@/db/schema";
import type { AuthResult } from "@/lib/auth";
import { verifyPersonAuth } from "@/lib/auth/session";
import { getDb, type Db } from "@/lib/db";
import { addFollow, listFollows, removeFollow } from "@/lib/db/follows";
import { HASHTAG_PROBLEM_MESSAGES, hashtagProblem } from "@/lib/hashtags";
import { fixedWindowLimiter, upstashWindowCounter, type RateLimiter } from "@/lib/rate-limit";
import { normalizeMachineName } from "@/lib/subgraph";

// Follow API: the signed-in person's follows, and nobody else's.
//
//   GET    /api/follows          → 200 { follows: [{ tag, display, followedAt }], count, limit }
//   POST   /api/follows {"tag"}  → 201 { follow: { tag, display }, added: true, firstFollow }
//                                  200 { follow: { tag, display }, added: false, firstFollow: false } (already followed)
//   DELETE /api/follows/<tag>    → 200 { tag, removed }   (removed: false when it was not followed)
//
// Errors: { error: { code, message } } with 400 invalid_json / invalid_tag, 401 unauthenticated, 409 limit_reached,
// 413 body_too_large, 429 rate_limited (Retry-After), 503 auth_unavailable / unavailable.
//
// The Farcaster ID comes only from verifyPersonAuth (Authorization: Bearer: a session token or a Quick Auth JWT,
// lib/auth/session.ts); a fid in the body, query or path is never read. `tag` in a response is the machine name (the key ETS uses); `display` is the tag as first followed.
// Every response, errors included, is `Cache-Control: private, no-store`. Tokens and bodies are never logged.

/** Requests per person per window, across all follow endpoints. */
export const FOLLOW_RATE_LIMIT = 60;
export const FOLLOW_RATE_WINDOW_SECONDS = 60;
/** A follow body is {"tag": "..."} with a tag of at most 32 bytes; anything far larger is refused unread. */
export const MAX_BODY_BYTES = 1024;
/** Longer raw input is refused before any further check (a valid tag is at most 32 bytes). */
const MAX_TAG_INPUT_CHARS = 128;

export const NO_STORE = "private, no-store";

export type ErrorCode =
  | "invalid_json"
  | "invalid_tag"
  | "unauthenticated"
  | "limit_reached"
  | "body_too_large"
  | "rate_limited"
  | "auth_unavailable"
  | "unavailable";

export interface FollowApiDeps {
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

function fail(status: number, code: ErrorCode, message: string, headers: Record<string, string> = {}): Response {
  return json(status, { error: { code, message } }, headers);
}

const unavailable = () => fail(503, "unavailable", "Follows are unavailable right now. Try again soon.");

export type ParsedTag = { ok: true; machineName: string; display: string } | { ok: false; message: string };

/**
 * A tag as a person typed it ("#Base" or "Base") → its machine name and display.
 *
 * The strict hashtag check (lib/hashtags) runs on the tag with its `#`, so the 32-byte limit counts it. The machine
 * name folds ASCII case only, as ETS does (normalizeMachineName from lib/subgraph): #Base and #base are one follow,
 * and #Âmnhạc stays Âmnhạc. `display` is the input without its `#`, case as given.
 */
export function parseTag(input: unknown): ParsedTag {
  if (typeof input !== "string") return { ok: false, message: 'Send the tag as a string, for example {"tag": "#base"}.' };
  const trimmed = input.trim();
  if (trimmed.length > MAX_TAG_INPUT_CHARS) return { ok: false, message: HASHTAG_PROBLEM_MESSAGES.too_long };
  const tag = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  const problem = hashtagProblem(tag);
  if (problem) return { ok: false, message: HASHTAG_PROBLEM_MESSAGES[problem] };
  return { ok: true, machineName: normalizeMachineName(tag), display: tag.slice(1) };
}

type BodyResult = { ok: true; value: unknown } | { ok: false; response: Response };

/** The JSON body, read up to MAX_BODY_BYTES; a larger body is refused before it is parsed. */
async function readJsonBody(request: Request): Promise<BodyResult> {
  const tooLarge = () => ({
    ok: false as const,
    response: fail(413, "body_too_large", `The request body can be at most ${MAX_BODY_BYTES} bytes.`),
  });
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= MAX_BODY_BYTES)) return tooLarge();

  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return tooLarge();
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false, response: fail(400, "invalid_json", 'Send a JSON body, for example {"tag": "#base"}.') };
  }
}

/**
 * The tag segment of /api/follows/<tag>, percent-decoded once (read from the URL, not from Next's params, so it is
 * decoded exactly once); null when malformed. An over-long segment is returned undecoded: parseTag refuses it.
 */
export function tagFromPath(url: string): string | null {
  const path = new URL(url).pathname;
  const segment = path.slice(path.lastIndexOf("/") + 1);
  if (segment.length > MAX_TAG_INPUT_CHARS) return segment;
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/** Authenticates and rate limits; the fid, or the response to send. */
async function begin(deps: FollowApiDeps, request: Request): Promise<{ fid: number } | { response: Response }> {
  const auth = await deps.verify(request);
  if (!auth.ok) {
    if (auth.status === 503) {
      return { response: fail(503, "auth_unavailable", "Sign-in can't be checked right now. Try again soon.") };
    }
    const message =
      auth.reason === "expired" ? "Your sign-in has expired. Sign in again." : "Sign in with Farcaster to manage follows.";
    return { response: fail(401, "unauthenticated", message, { "WWW-Authenticate": "Bearer" }) };
  }
  const decision = await deps.limiter.hit(String(auth.fid));
  if (!decision.ok) {
    return {
      response: fail(429, "rate_limited", "Too many requests. Try again in a minute.", {
        "Retry-After": String(decision.retryAfterSeconds),
      }),
    };
  }
  return { fid: auth.fid };
}

/** Runs a handler; an unexpected error (the database, most often) is a 503, logged by name and code only. */
async function guarded(label: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
    const code = e?.code ?? e?.cause?.code;
    console.error(`[follows] ${label} failed: ${typeof e?.name === "string" ? e.name : "Error"}${typeof code === "string" ? ` (${code})` : ""}`);
    return unavailable();
  }
}

export function createFollowHandlers(deps: FollowApiDeps) {
  return {
    async list(request: Request): Promise<Response> {
      return guarded("list", async () => {
        const started = await begin(deps, request);
        if ("response" in started) return started.response;
        const rows = await listFollows(deps.db(), started.fid);
        return json(200, {
          follows: rows.map((r) => ({ tag: r.machineName, display: r.display, followedAt: r.createdAt.toISOString() })),
          count: rows.length,
          limit: MAX_FOLLOWS,
        });
      });
    },

    async follow(request: Request): Promise<Response> {
      return guarded("follow", async () => {
        const started = await begin(deps, request);
        if ("response" in started) return started.response;
        const body = await readJsonBody(request);
        if (!body.ok) return body.response;
        const raw = (body.value as { tag?: unknown } | null)?.tag;
        const parsed = parseTag(raw);
        if (!parsed.ok) return fail(400, "invalid_tag", parsed.message);
        const result = await addFollow(deps.db(), started.fid, parsed.machineName, parsed.display);
        if (result.status === "limit") {
          return fail(409, "limit_reached", `You can follow up to ${MAX_FOLLOWS} tags. Unfollow one to follow another.`);
        }
        const follow = { tag: parsed.machineName, display: result.display };
        if (result.status === "added") return json(201, { follow, added: true, firstFollow: result.firstFollow });
        return json(200, { follow, added: false, firstFollow: false });
      });
    },

    async unfollow(request: Request): Promise<Response> {
      return guarded("unfollow", async () => {
        const started = await begin(deps, request);
        if ("response" in started) return started.response;
        const parsed = parseTag(tagFromPath(request.url));
        if (!parsed.ok) return fail(400, "invalid_tag", parsed.message);
        const removed = await removeFollow(deps.db(), started.fid, parsed.machineName);
        return json(200, { tag: parsed.machineName, removed });
      });
    },
  };
}

export type FollowHandlerName = keyof ReturnType<typeof createFollowHandlers>;

/**
 * What the route files call: builds the default handlers on first use and runs one. Any throw on any path (building
 * the handlers included) is a 503 with `Cache-Control: private, no-store`, never a framework 500.
 */
export async function handleFollowRequest(
  name: FollowHandlerName,
  request: Request,
  handlers: () => ReturnType<typeof createFollowHandlers> = followHandlers,
): Promise<Response> {
  return guarded(name, () => handlers()[name](request));
}

let defaultHandlers: ReturnType<typeof createFollowHandlers> | undefined;

/** The handlers the routes use: a session or Quick Auth, the Neon database, the Upstash limiter. */
export function followHandlers(): ReturnType<typeof createFollowHandlers> {
  return (defaultHandlers ??= createFollowHandlers({
    verify: (request) => verifyPersonAuth(request, { db: getDb }),
    db: getDb,
    limiter: fixedWindowLimiter({
      name: "follows",
      limit: FOLLOW_RATE_LIMIT,
      windowSeconds: FOLLOW_RATE_WINDOW_SECONDS,
      counter: upstashWindowCounter(),
    }),
  }));
}
