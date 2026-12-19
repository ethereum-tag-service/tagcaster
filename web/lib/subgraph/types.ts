// SERVER-ONLY. Part of the subgraph data layer; do not import from client components.

export type ViewTag = {
  /** ETS tag id (sequential). Tagscan's tag route takes this. */
  id: string;
  machineName: string;
  /** Display form, e.g. "#Farcaster". */
  display: string;
  /** Lowercase address of the tag's TAG coin, or null when none has been minted. */
  coinAddress: string | null;
};

export type ViewRecord = {
  /** Tagging record id. */
  id: string;
  txHash: string;
  /** Unix seconds. */
  timestamp: number;
  /** Lowercase 0x cast hash, or null when the target URI is not a Tagcaster cast URL. */
  castHash: string | null;
  /** Lowercase tagger address. */
  tagger: string;
  tags: ViewTag[];
};

export type FeedPage = {
  records: ViewRecord[];
  /** Opaque cursor for the next page; null on the last page. */
  nextCursor: string | null;
};

export type FeedOptions = { cursor?: string | null };

export type TagInfo = {
  id: string;
  machineName: string;
  displayVersion: string;
  /** The tag's TAG coin; null when none has been minted. `mintedAt`: Unix seconds, null when unreadable. */
  coin: { address: string; mintedAt: number | null } | null;
};

/**
 * Counts over the channel's most recent records, not all time.
 * `windowSize` is the number of records scanned; `complete` is true when that
 * window held every record on the channel, so the counts are exact.
 */
export type RecentWindow = { windowSize: number; complete: boolean };

export type TopTag = ViewTag & {
  /** Records in the window that carry this tag. */
  recordCount: number;
};

export type TopTags = RecentWindow & { tags: TopTag[] };

/** Every tag on the channel, from all of its records. */
export type AllTags = {
  /** Most used first; ties by machine name. `recordCount` counts all records, not a window. */
  tags: TopTag[];
  /** Records read. */
  recordCount: number;
  /** Unix seconds of the earliest record, or null when there are none. */
  firstRecordAt: number | null;
};

export type Totals = {
  /** All-time tagging records on the channel (Channel.taggingRecordsPublished). */
  recordCount: number;
  /** Unix seconds of the channel's first record; null when there is none or it is unreadable. */
  firstRecordAt: number | null;
  /**
   * Records in the 24 hours before the call, counted in the recent window.
   * `atLeast`: the window was full and every record in it was that recent, so the true count may be higher.
   */
  last24h: { count: number; atLeast: boolean };
  /** Distinct taggers in the recent window (no per-channel tagger counter exists). */
  taggers: RecentWindow & { count: number };
};

/** Raw subgraph shapes. */
export type RawTag = {
  id: string;
  machineName: string;
  displayVersion: string;
  /** "REGISTERED" or "TOKENIZED" (a TAG coin was minted). */
  status?: string | null;
  coinAddress?: string | null;
  /** Only in TAG_QUERY. Unix seconds; "0" while no coin. */
  mintedAt?: string | null;
};
export type RawRecord = {
  id: string;
  txnHash: string;
  timestamp: string;
  target: { targetURI: string } | null;
  tags: RawTag[] | null;
  tagger: { id: string } | null;
};
export type RawWindowRecord = { timestamp?: string; tags: RawTag[] | null; tagger: { id: string } | null };
