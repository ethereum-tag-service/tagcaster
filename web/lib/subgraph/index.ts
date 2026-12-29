import "server-only";

// Reads SUBGRAPH_URL and SUBGRAPH_API_KEY. Import only from server
// components, route handlers and server actions; a client import fails the build.
//
// Subgraph data layer for the viewer. Every query is filtered to the Tagcaster
// channel (TAGCASTER_CHANNEL_ADDRESS).
//
// Caching (unstable_cache over parsed successes, see client.ts; errors are
// never cached): the newest page of a feed revalidates every 30 s; a page
// reached by cursor revalidates once a day, since older records do not change.
// getTag and window aggregates use 30 s; getAllTags (every record) uses 5 min.

import { subgraphQuery, type CachePolicy } from "./client";
import { ADDRESS_RE, readSubgraphConfig } from "./config";
import { decodeCursor, tryEncodeCursor, type Cursor } from "./cursor";
import { SubgraphError } from "./errors";
import {
  ALL_TAGS_MAX_PAGES,
  ALL_TAGS_PAGE_SIZE,
  ALL_TAGS_QUERY,
  FEED_QUERY,
  feedVariables,
  MAX_FEED_TAGS,
  foldAsciiCase,
  PAGE_SIZE,
  TAG_QUERY,
  WINDOW_QUERY,
  windowVariables,
  type FeedFilter,
} from "./queries";
import { parseCastHash } from "./target";
import type {
  AllTags,
  FeedOptions,
  FeedPage,
  RawRecord,
  RawTag,
  RawWindowRecord,
  TagInfo,
  TopTag,
  TopTags,
  Totals,
  ViewRecord,
  ViewTag,
} from "./types";

export { SubgraphError } from "./errors";
export type { SubgraphErrorCode } from "./errors";
export type * from "./types";
export { MAX_FEED_TAGS, PAGE_SIZE, WINDOW_SIZE } from "./queries";

export const REVALIDATE_NEWEST_S = 30;
export const REVALIDATE_OLDER_S = 86_400;
/** The tags page reads every record; a few minutes old is fine there. */
export const REVALIDATE_ALL_TAGS_S = 300;
export const CACHE_TAG = "subgraph";

const MAX_TAG_LENGTH = 200;

export async function getFeed(options: FeedOptions = {}): Promise<FeedPage> {
  return feedPage({ kind: "channel" }, options, ["feed"]);
}

/** Records on the channel that carry this tag. Input is case-insensitive; a leading "#" is dropped. */
export async function getTagFeed(machineName: string, options: FeedOptions = {}): Promise<FeedPage> {
  const name = normalizeMachineName(machineName);
  return feedPage({ kind: "tag", machineName: name }, options, [`tag:${name}`]);
}

/**
 * Records on the channel that carry any of these tags, newest first; a record with several of them appears once.
 * Names are normalized as in getTagFeed, deduped and sorted, so the query (and its cache key) does not depend on the
 * order they were given in. The cursor is the usual timestamp + id: it does not depend on the tag set either, so a
 * page read after the set changed continues from the same position with the new set.
 *
 * The person's tag set is in the variables, so the cache key; the cached value is public subgraph data, the same for
 * anyone with the same set.
 */
export async function getTagsFeed(machineNames: string[], options: FeedOptions = {}): Promise<FeedPage> {
  const names = [...new Set(machineNames.map(normalizeMachineName))].sort();
  if (names.length === 0 || names.length > MAX_FEED_TAGS) {
    throw new SubgraphError("invalid_input", `Give 1 to ${MAX_FEED_TAGS} tags`);
  }
  return feedPage({ kind: "tags", machineNames: names }, options, ["tags"]);
}

export async function getTaggerFeed(address: string, options: FeedOptions = {}): Promise<FeedPage> {
  const addr = normalizeAddress(address);
  return feedPage({ kind: "tagger", address: addr }, options, [`tagger:${addr}`]);
}

/** The ETS tag with this machine name, or null. Tags are global, not per channel. */
export async function getTag(machineName: string): Promise<TagInfo | null> {
  const name = normalizeMachineName(machineName);
  const config = readSubgraphConfig();
  const data = await subgraphQuery<{ tags: RawTag[] | null }>(
    config,
    TAG_QUERY,
    { machineName: name },
    // Short: a null result must not outlive a tag minted moments later.
    policy(REVALIDATE_NEWEST_S, [`tag:${name}`]),
  );
  const tag = data.tags?.[0];
  if (!tag) return null;
  const address = coinAddressOf(tag);
  const mintedAt = Number(tag.mintedAt);
  return {
    id: tag.id,
    machineName: tag.machineName,
    displayVersion: tag.displayVersion,
    coin: address ? { address, mintedAt: Number.isSafeInteger(mintedAt) && mintedAt > 0 ? mintedAt : null } : null,
  };
}

/** Most used tags in the channel's last WINDOW_SIZE records. */
export async function getTopTags(limit: number): Promise<TopTags> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new SubgraphError("invalid_input", "limit must be an integer from 1 to 100");
  }
  const { records, window } = await recentWindow();
  return { ...window, tags: countTags(records).slice(0, limit) };
}

/**
 * Every tag on the channel with the number of records that carry it, counted from all of the
 * channel's records (the schema has no per-channel tag counts). Each page is cached for
 * REVALIDATE_ALL_TAGS_S.
 */
export async function getAllTags(): Promise<AllTags> {
  const config = readSubgraphConfig();
  const channelRef = config.channel.toLowerCase();
  const records: { timestamp: string; tags?: RawTag[] | null }[] = [];
  let after = "";
  for (let page = 0; ; page++) {
    if (page === ALL_TAGS_MAX_PAGES) {
      throw new SubgraphError("invalid_response", `More than ${ALL_TAGS_MAX_PAGES} pages of records`);
    }
    const data = await subgraphQuery<{ taggingRecords: ({ id: string } & RawWindowRecord)[] | null }>(
      config,
      ALL_TAGS_QUERY,
      { channelRef, after, first: ALL_TAGS_PAGE_SIZE },
      policy(REVALIDATE_ALL_TAGS_S, ["all-tags"]),
    );
    const rows = data.taggingRecords ?? [];
    for (const r of rows) records.push({ timestamp: r.timestamp ?? "", tags: r.tags });
    if (rows.length < ALL_TAGS_PAGE_SIZE) break;
    const last = rows[rows.length - 1].id;
    // ids ascend; anything else would loop.
    if (typeof last !== "string" || last <= after) {
      throw new SubgraphError("invalid_response", "Subgraph records are not ordered by id");
    }
    after = last;
  }
  let firstRecordAt: number | null = null;
  for (const r of records) {
    const t = Number(r.timestamp);
    // The date is decoration: a missing or malformed timestamp is skipped, not an error.
    if (Number.isSafeInteger(t) && t > 0 && (firstRecordAt === null || t < firstRecordAt)) firstRecordAt = t;
  }
  return { tags: countTags(records), recordCount: records.length, firstRecordAt };
}

/** Records per tag, most used first, ties by machine name. */
function countTags(records: { tags?: RawTag[] | null }[]): TopTag[] {
  const counts = new Map<string, TopTag>();
  for (const r of records) {
    // A record lists a tag once; dedupe anyway so a count is records, not mentions.
    const seen = new Set<string>();
    for (const t of r.tags ?? []) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      const entry = counts.get(t.id);
      if (entry) {
        entry.recordCount += 1;
        // Pages are cached separately; a coin minted since an older page was read is still a coin.
        entry.coinAddress ??= coinAddressOf(t);
      } else counts.set(t.id, { ...toViewTag(t), recordCount: 1 });
    }
  }
  return [...counts.values()].sort(
    (a, b) => b.recordCount - a.recordCount || a.machineName.localeCompare(b.machineName),
  );
}

/**
 * All-time record count (channel counter), the time of the first record, records in the last
 * 24 hours, and distinct taggers in the recent window. `now` is Unix milliseconds (tests pass it).
 */
export async function getTotals(now: number = Date.now()): Promise<Totals> {
  const { records, window, recordCount, firstRecordAt } = await recentWindow();
  const taggers = new Set<string>();
  for (const r of records) if (r.tagger?.id) taggers.add(r.tagger.id.toLowerCase());
  // The window is newest first, so the last 24 hours are a prefix of it. The data is cached
  // for 30 s; the cutoff is applied after, so it moves with the clock.
  const cutoff = Math.floor(now / 1000) - 86_400;
  const count = records.filter((r) => Number(r.timestamp) > cutoff).length;
  const atLeast = !window.complete && count === records.length;
  return { recordCount, firstRecordAt, last24h: { count, atLeast }, taggers: { ...window, count: taggers.size } };
}

// ---------------------------------------------------------------------------

async function feedPage(filter: FeedFilter, options: FeedOptions, tags: string[]): Promise<FeedPage> {
  const cursor = parseCursorOption(options.cursor);
  const config = readSubgraphConfig();
  const data = await subgraphQuery<{ taggingRecords: RawRecord[] | null }>(
    config,
    FEED_QUERY,
    feedVariables(config.channel, filter, cursor),
    policy(cursor ? REVALIDATE_OLDER_S : REVALIDATE_NEWEST_S, tags),
  );
  const rows = data.taggingRecords ?? [];
  const page = rows.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  let nextCursor: string | null = null;
  if (rows.length > PAGE_SIZE && last) {
    const encoded = tryEncodeCursor({ timestamp: last.timestamp, id: last.id });
    // A null here would end the feed early without saying so; fail instead.
    if (!encoded) throw new SubgraphError("invalid_response", "Subgraph record has a malformed id or timestamp");
    nextCursor = encoded;
  }
  return { records: page.map(toViewRecord), nextCursor };
}

async function recentWindow() {
  const config = readSubgraphConfig();
  const data = await subgraphQuery<{
    channel: { taggingRecordsPublished: string } | null;
    taggingRecords: RawWindowRecord[] | null;
    firstRecord?: { timestamp: string }[] | null;
  }>(config, WINDOW_QUERY, windowVariables(config.channel), policy(REVALIDATE_NEWEST_S, ["window"]));
  const records = data.taggingRecords ?? [];
  const recordCount = toCount(data.channel?.taggingRecordsPublished);
  // The date is decoration on the total: a missing or malformed one is left out, not an error.
  const first = Number(data.firstRecord?.[0]?.timestamp);
  return {
    records,
    recordCount,
    firstRecordAt: Number.isSafeInteger(first) && first > 0 ? first : null,
    window: { windowSize: records.length, complete: recordCount <= records.length },
  };
}

export function toViewRecord(r: RawRecord): ViewRecord {
  return {
    id: r.id,
    txHash: r.txnHash,
    timestamp: Number(r.timestamp),
    castHash: parseCastHash(r.target?.targetURI),
    tagger: (r.tagger?.id ?? "").toLowerCase(),
    tags: (r.tags ?? []).map(toViewTag),
  };
}

function toViewTag(t: RawTag): ViewTag {
  return { id: t.id, machineName: t.machineName, display: t.displayVersion, coinAddress: coinAddressOf(t) };
}

/** The tag's TAG coin address, lowercased: only for a TOKENIZED tag with a well-formed address. */
function coinAddressOf(t: RawTag): string | null {
  if (t.status !== "TOKENIZED" || typeof t.coinAddress !== "string" || !ADDRESS_RE.test(t.coinAddress)) return null;
  return t.coinAddress.toLowerCase();
}

function policy(revalidate: number, tags: string[]): CachePolicy {
  return { revalidate, tags: [CACHE_TAG, ...tags.map((t) => `${CACHE_TAG}:${t}`)] };
}

function parseCursorOption(raw: string | null | undefined): Cursor | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const cursor = decodeCursor(raw);
  if (!cursor) throw new SubgraphError("invalid_input", "Invalid cursor");
  return cursor;
}

/** Trim, drop a leading "#", fold ASCII A-Z only (as ETS does; "Âmnhạc" stays "Âmnhạc"). */
export function normalizeMachineName(input: string): string {
  const name = foldAsciiCase((typeof input === "string" ? input : "").trim().replace(/^#/, ""));
  if (!name || name.length > MAX_TAG_LENGTH) {
    throw new SubgraphError("invalid_input", "Invalid tag name");
  }
  return name;
}

export function normalizeAddress(input: string): string {
  const addr = typeof input === "string" ? input.trim() : "";
  if (!ADDRESS_RE.test(addr)) {
    throw new SubgraphError("invalid_input", "Invalid address: expected 0x followed by 40 hex characters");
  }
  return addr.toLowerCase();
}

/** A channel the subgraph has not seen yet has no records. A malformed counter is an error, not 0. */
function toCount(value: string | undefined): number {
  if (value === undefined) return 0;
  const n = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(n)) {
    throw new SubgraphError("invalid_response", "Channel record counter is not a non-negative integer");
  }
  return n;
}
