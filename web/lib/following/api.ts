import "server-only";

import { MAX_FOLLOWS } from "@/db/schema";
import type { AuthResult } from "@/lib/auth";
import { verifyPersonAuth } from "@/lib/auth/session";
import { getDb, type Db } from "@/lib/db";
import { listFollows } from "@/lib/db/follows";
import { NO_STORE, parseTag } from "@/lib/follows/api";
import type { FollowingCard, FollowingFeed, FollowingResponse } from "@/lib/mini/following";
import { fixedWindowLimiter, upstashWindowCounter, type RateLimiter } from "@/lib/rate-limit";
import { getTagsFeed } from "@/lib/subgraph";
import { decodeCursor } from "@/lib/subgraph/cursor";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import { loadFeed } from "@/lib/view/load";
import type { FeedView, Loaded } from "@/lib/view/types";

// Following API: one timeline across the signed-in person's followed tags.
//
//   GET /api/following[?cursor=<c>][&tag=<machine name>]
//     → 200 { follows: [{ tag, display }], count, limit, tag, feed: { cards, nextCursor, hiddenDeleted } | null }
//
// The fid comes only from verifyPersonAuth (a session token or a Quick Auth JWT, lib/auth/session.ts); the tag list is
// read from the database on every request, never from the client. `tag` narrows the page to one followed tag (a tag not followed gives an empty page). `feed` is null when
// the ETS subgraph could not be read; the follow list is still given. With no follows the feed is empty and the
// subgraph is not asked.
//
// Each card is { key, matched, card }: `matched` lists the followed tags the record carries (each record once, however
// many it carries); `card` is the CastCard props without tagHref (the client links tags to the slim tag pages).
//
// Paging: `cursor` is the feed's timestamp + id cursor, independent of the tag set and its order. A page read after a
// follow or unfollow continues from the same position with the new set: never a record twice, never a gap among the
// tags followed on both pages.
//
// Errors: { error: { code, message } } with 400 invalid_cursor / invalid_tag, 401 unauthenticated, 429 rate_limited
// (Retry-After), 503 auth_unavailable / unavailable. Every response is `Cache-Control: private, no-store`.

export const FOLLOWING_RATE_LIMIT = 60;
export const FOLLOWING_RATE_WINDOW_SECONDS = 60;
/** Longer query values are refused unread (a cursor is at most 256 characters, a tag at most 32 bytes). */
const MAX_PARAM_CHARS = 512;

export type FollowingErrorCode =
  | "invalid_cursor"
  | "invalid_tag"
  | "unauthenticated"
  | "rate_limited"
  | "auth_unavailable"
  | "unavailable";

/** One page of records carrying any of `machineNames`, cards hydrated. */
export type FollowingFeedReader = (machineNames: string[], cursor: string | undefined) => Promise<Loaded<FeedView>>;

export interface FollowingApiDeps {
  verify: (request: Request) => Promise<AuthResult>;
  db: () => Db;
  limiter: RateLimiter;
  feed: FollowingFeedReader;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": NO_STORE, ...headers },
  });
}

function fail(status: number, code: FollowingErrorCode, message: string, headers: Record<string, string> = {}): Response {
  return json(status, { error: { code, message } }, headers);
}

const unavailable = () => fail(503, "unavailable", "Following is unavailable right now. Try again soon.");

/** Runs a handler; an unexpected error is a 503, logged by name and code only. */
async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
    const code = e?.code ?? e?.cause?.code;
    console.error(`[following] failed: ${typeof e?.name === "string" ? e.name : "Error"}${typeof code === "string" ? ` (${code})` : ""}`);
    return unavailable();
  }
}

/** The page's cards as JSON, each with the followed tags it carries. */
export function toFollowingFeed(view: FeedView, followed: ReadonlySet<string>): FollowingFeed {
  const cards: FollowingCard[] = view.cards.map(({ key, props }) => ({
    key,
    matched: [...new Set(props.tags.map((t) => t.machineName).filter((m) => followed.has(m)))],
    card: {
      tags: props.tags,
      tagger: props.tagger,
      recordTime: props.recordTime,
      links: props.links,
      taggerHref: props.taggerHref,
      cast: props.cast,
    },
  }));
  return { cards, nextCursor: view.nextCursor, hiddenDeleted: view.hiddenDeleted ?? 0 };
}

export function createFollowingHandler(deps: FollowingApiDeps) {
  return (request: Request): Promise<Response> =>
    guarded(async () => {
      const auth = await deps.verify(request);
      if (!auth.ok) {
        if (auth.status === 503) return fail(503, "auth_unavailable", "Sign-in can't be checked right now. Try again soon.");
        const message =
          auth.reason === "expired" ? "Your sign-in has expired. Sign in again." : "Sign in with Farcaster to see the tags you follow.";
        return fail(401, "unauthenticated", message, { "WWW-Authenticate": "Bearer" });
      }
      const decision = await deps.limiter.hit(String(auth.fid));
      if (!decision.ok) {
        return fail(429, "rate_limited", "Too many requests. Try again in a minute.", {
          "Retry-After": String(decision.retryAfterSeconds),
        });
      }

      const params = new URL(request.url).searchParams;
      const cursor = params.get("cursor") || undefined;
      if (cursor !== undefined && (cursor.length > MAX_PARAM_CHARS || !decodeCursor(cursor))) {
        return fail(400, "invalid_cursor", "That page link is not valid. Start again from the newest casts.");
      }
      const rawTag = params.get("tag");
      let filter: string | null = null;
      if (rawTag !== null && rawTag !== "") {
        const parsed = rawTag.length > MAX_PARAM_CHARS ? ({ ok: false, message: "Invalid tag." } as const) : parseTag(rawTag);
        if (!parsed.ok) return fail(400, "invalid_tag", parsed.message);
        filter = parsed.machineName;
      }

      const rows = await listFollows(deps.db(), auth.fid);
      const follows = rows.map((r) => ({ tag: r.machineName, display: r.display }));
      const followed = new Set(follows.map((f) => f.tag));
      const names = filter === null ? [...followed] : followed.has(filter) ? [filter] : [];

      let feed: FollowingFeed | null;
      if (names.length === 0) feed = { cards: [], nextCursor: null, hiddenDeleted: 0 };
      else {
        const loaded = await deps.feed(names, cursor);
        feed = loaded.ok ? toFollowingFeed(loaded.value, followed) : null;
      }
      const body: FollowingResponse = { follows, count: follows.length, limit: MAX_FOLLOWS, tag: filter, feed };
      return json(200, body);
    });
}

/** The default feed reader: the many-tags subgraph feed, hydrated, with mini app links. */
export const readFollowingFeed: FollowingFeedReader = (machineNames, cursor) =>
  loadFeed("following feed", (refill) => getTagsFeed(machineNames, { cursor: refill ?? cursor }), MINI_LINKS);

let defaultHandler: ((request: Request) => Promise<Response>) | undefined;

/**
 * What the route calls: a session or Quick Auth, the Neon database, the Upstash limiter, the subgraph. Any throw
 * (building the handler included) is a 503 with `Cache-Control: private, no-store`.
 */
export function handleFollowingRequest(request: Request): Promise<Response> {
  return guarded(() => {
    defaultHandler ??= createFollowingHandler({
      verify: (r) => verifyPersonAuth(r, { db: getDb }),
      db: getDb,
      limiter: fixedWindowLimiter({
        name: "following",
        limit: FOLLOWING_RATE_LIMIT,
        windowSeconds: FOLLOWING_RATE_WINDOW_SECONDS,
        counter: upstashWindowCounter(),
      }),
      feed: readFollowingFeed,
    });
    return defaultHandler(request);
  });
}
