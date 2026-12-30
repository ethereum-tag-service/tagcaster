// The Following timeline's data, apart from React (app/mini/FollowingHome.tsx renders it). Client-safe.
//
// The timeline comes from GET /api/following (lib/following/api.ts), which reads the signed-in person's follows on
// the server: the client sends only a cursor and an optional tag filter, never a fid or a tag list.

import type { CastCardProps } from "@/components/cast-card/types";
import type { ApiResult, MiniApiClient } from "./api-client";
import { followKey } from "./follows";

/** A followed tag as the API lists it: `tag` is the machine name, `display` the tag as first followed. */
export type FollowedTag = { tag: string; display: string };

/** A card as JSON: CastCardProps without its tagHref function (the client adds the slim tag link). */
export type FollowingCardProps = Omit<CastCardProps, "tagHref">;

/** One record in the timeline. `matched`: the followed tags (machine names) it carries, in the record's order. */
export type FollowingCard = { key: string; matched: string[]; card: FollowingCardProps };

export type FollowingFeed = {
  cards: FollowingCard[];
  /** Cursor for the next (older) page; null on the last page. */
  nextCursor: string | null;
  /** Records on this page left out because their cast was deleted on Farcaster. */
  hiddenDeleted: number;
};

export type FollowingResponse = {
  follows: FollowedTag[];
  count: number;
  limit: number;
  /** The tag filter applied (a machine name), or null for every followed tag. */
  tag: string | null;
  /** Null when the ETS subgraph could not be read; the follow list is still given. */
  feed: FollowingFeed | null;
};

/** The API path for one page: the newest without a cursor; `tag` filters to one followed tag. */
export function followingPath({ cursor, tag }: { cursor?: string | null; tag?: string | null } = {}): string {
  const params = new URLSearchParams();
  if (tag) params.set("tag", followKey(tag));
  if (cursor) params.set("cursor", cursor);
  const query = params.toString();
  return query ? `/api/following?${query}` : "/api/following";
}

/** A response with the shape this module reads; anything else is treated as a bad response. */
export function isFollowingResponse(value: unknown): value is FollowingResponse {
  const v = value as Partial<FollowingResponse> | null;
  if (!v || !Array.isArray(v.follows) || !v.follows.every((f) => typeof f?.tag === "string" && typeof f?.display === "string")) {
    return false;
  }
  if (v.feed === null) return true;
  const feed = v.feed as Partial<FollowingFeed> | undefined;
  return Boolean(
    feed &&
      Array.isArray(feed.cards) &&
      feed.cards.every((c) => typeof c?.key === "string" && Array.isArray(c.matched) && typeof c.card === "object" && c.card !== null) &&
      (feed.nextCursor === null || typeof feed.nextCursor === "string"),
  );
}

/**
 * One page of the timeline. Never throws: a malformed answer is a bad_response failure. `tap`: the person tapped for
 * it (the sign-in button), so on Farcaster web it may ask them to sign in; otherwise it returns sign_in_needed there.
 */
export async function loadFollowing(
  client: MiniApiClient,
  options: { cursor?: string | null; tag?: string | null; tap?: boolean } = {},
): Promise<ApiResult<FollowingResponse>> {
  const result = await client.request<unknown>(followingPath(options), options.tap ? { tap: true } : undefined);
  if (!result.ok) return result;
  if (!isFollowingResponse(result.data)) {
    return { ok: false, status: result.status, code: "bad_response", message: "Something went wrong. Try again soon." };
  }
  return { ok: true, status: result.status, data: result.data };
}

/** Older cards after the ones shown; a record already shown is not shown twice. */
export function appendCards(shown: FollowingCard[], older: FollowingCard[]): FollowingCard[] {
  const keys = new Set(shown.map((c) => c.key));
  const added = older.filter((c) => {
    if (keys.has(c.key)) return false;
    keys.add(c.key);
    return true;
  });
  return added.length === 0 ? shown : [...shown, ...added];
}

/**
 * The cards without the tags unfollowed on this page: such a tag leaves each card's labels, and a card that carried no
 * other followed tag leaves the timeline. Used after an unfollow, and on any page whose answer may have been read
 * before one (a newest or older page in flight). Only those tags are removed: a tag the server lists that this page
 * has not seen (followed on another device) stays. Paging continues from the same cursor; the server reads the new
 * follow list on the next page.
 */
export function withoutUnfollowed(cards: FollowingCard[], unfollowed: ReadonlySet<string>): FollowingCard[] {
  if (unfollowed.size === 0) return cards;
  return cards.flatMap((c) => {
    const matched = c.matched.filter((m) => !unfollowed.has(m));
    if (matched.length === c.matched.length) return [c];
    return matched.length > 0 ? [{ ...c, matched }] : [];
  });
}

/** The matched tags as the person followed them ("#Base"), in the record's order. */
export function matchedNames(matched: string[], follows: FollowedTag[]): string[] {
  const display = new Map(follows.map((f) => [f.tag, f.display]));
  return matched.map((m) => `#${display.get(m) ?? m}`);
}

/** "You follow #Base", "You follow #onchain and #Base", "You follow #a, #b and #c". */
export function matchedLabel(matched: string[], follows: FollowedTag[]): string {
  const names = matchedNames(matched, follows);
  const list = names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `You follow ${list}`;
}
