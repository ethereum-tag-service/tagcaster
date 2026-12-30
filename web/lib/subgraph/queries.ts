// SERVER-ONLY. Part of the subgraph data layer; do not import from client components.
//
// Query text and variable builders. Pure: no fetch, no env.

import type { Cursor } from "./cursor";

export const PAGE_SIZE = 20;

/**
 * Records scanned for top tags and the tagger count. The schema has a
 * per-channel record counter (Channel.taggingRecordsPublished) but no
 * per-channel tag or tagger counters, so those come from this window.
 */
export const WINDOW_SIZE = 1000;

/** A tag with its TAG coin state (status TOKENIZED: a coin was minted; coinAddress is set). */
const TAG_FIELDS = /* GraphQL */ `id machineName displayVersion status coinAddress`;

const RECORD_FIELDS = /* GraphQL */ `
  id
  txnHash
  timestamp
  target { targetURI }
  tags { ${TAG_FIELDS} }
  tagger { id }
`;

export const FEED_QUERY = /* GraphQL */ `
  query TagcasterFeed($where: TaggingRecord_filter!, $first: Int!) {
    taggingRecords(first: $first, orderBy: timestamp, orderDirection: desc, where: $where) {
      ${RECORD_FIELDS}
    }
  }
`;

export const TAG_QUERY = /* GraphQL */ `
  query TagcasterTag($machineName: String!) {
    tags(first: 1, where: { machineName: $machineName }) {
      ${TAG_FIELDS}
      mintedAt
    }
  }
`;

export const WINDOW_QUERY = /* GraphQL */ `
  query TagcasterWindow($channel: ID!, $channelRef: String!, $first: Int!) {
    channel(id: $channel) {
      taggingRecordsPublished
    }
    taggingRecords(
      first: $first
      orderBy: timestamp
      orderDirection: desc
      where: { channel: $channelRef }
    ) {
      timestamp
      tags { ${TAG_FIELDS} }
      tagger { id }
    }
    firstRecord: taggingRecords(first: 1, orderBy: timestamp, orderDirection: asc, where: { channel: $channelRef }) {
      timestamp
    }
  }
`;

/** Records read per page by the all-tags scan (graph-node's maximum `first`). */
export const ALL_TAGS_PAGE_SIZE = 1000;
/** Stop the scan rather than read without bound: 200 pages is 200,000 records. */
export const ALL_TAGS_MAX_PAGES = 200;

/**
 * Every record on the channel, paged by id. The schema has no per-channel tag
 * counts, so the tags page counts them from the records.
 */
export const ALL_TAGS_QUERY = /* GraphQL */ `
  query TagcasterAllTags($channelRef: String!, $after: String!, $first: Int!) {
    taggingRecords(
      first: $first
      orderBy: id
      orderDirection: asc
      where: { channel: $channelRef, id_gt: $after }
    ) {
      id
      timestamp
      tags { ${TAG_FIELDS} }
    }
  }
`;

/**
 * Lowercase ASCII A-Z only. ETS machine names fold ASCII case (`__lower`) and
 * keep every other character as written, so `toLowerCase()` would miss tags
 * such as "Âmnhạc".
 */
export function foldAsciiCase(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Most machine names in one many-tags filter (the follow limit, MAX_FOLLOWS). Checked against the subgraph on
 * 2026-12-29 (tagcaster-88r.11): 100 names in `tags_: { machineName_in }` return in about 0.1-0.3 s, and a record
 * carrying several of the names comes back once. graph-node has no `tags_machineName_in` filter (it is refused).
 */
export const MAX_FEED_TAGS = 100;

export type FeedFilter =
  | { kind: "channel" }
  | { kind: "tag"; machineName: string }
  /** Records carrying any of these tags (each record once). Names as given: the caller normalizes, dedupes and sorts. */
  | { kind: "tags"; machineNames: string[] }
  | { kind: "tagger"; address: string };

/**
 * `where` for a feed page. graph-node refuses an `or` next to column filters
 * at the same level, so a cursor page wraps both in `and`.
 */
export function feedWhere(channel: string, filter: FeedFilter, cursor: Cursor | null): Record<string, unknown> {
  const base: Record<string, unknown> = { channel: channel.toLowerCase() };
  if (filter.kind === "tag") base.tags_ = { machineName: foldAsciiCase(filter.machineName) };
  if (filter.kind === "tags") base.tags_ = { machineName_in: filter.machineNames.map(foldAsciiCase) };
  if (filter.kind === "tagger") base.tagger = filter.address.toLowerCase();
  if (!cursor) return base;
  return {
    and: [
      base,
      {
        or: [
          { timestamp_lt: cursor.timestamp },
          { timestamp: cursor.timestamp, id_lt: cursor.id },
        ],
      },
    ],
  };
}

/** One extra row tells us whether another page exists. */
export function feedVariables(channel: string, filter: FeedFilter, cursor: Cursor | null) {
  return { where: feedWhere(channel, filter, cursor), first: PAGE_SIZE + 1 };
}

export function windowVariables(channel: string) {
  const id = channel.toLowerCase();
  return { channel: id, channelRef: id, first: WINDOW_SIZE };
}
