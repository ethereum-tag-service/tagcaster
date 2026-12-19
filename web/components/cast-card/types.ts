/** View model for one tagging record and the cast it points at. */

export type CastAuthor = {
  username: string;
  displayName: string;
  pfpUrl: string | null;
};

export type Embed =
  | { kind: "image"; url: string }
  | { kind: "video"; url: string }
  | { kind: "link"; url: string; title?: string; siteName?: string; imageUrl?: string }
  | {
      kind: "cast";
      hash: string;
      author?: { username: string; displayName: string };
      text?: string;
      /** Where the quoted cast opens, when known. */
      url?: string;
    };

export type FoundCast = {
  state: "found";
  author: CastAuthor;
  text: string;
  /** ISO 8601 cast timestamp. */
  timestamp: string;
  embeds: Embed[];
  /** Served from cache after a failed refresh. No visible change; sets data-stale. */
  stale?: boolean;
};

export type UnavailableCast = {
  state: "unavailable";
  reason: "not_found" | "fetch_failed";
};

export type CastCardProps = {
  /** Tags written onchain for this record. */
  tags: { machineName: string; display: string; hasCoin?: boolean }[];
  /** Tagger 0x address. */
  tagger: string;
  /** Record timestamp, unix seconds. An invalid value shows no time. */
  recordTime: number;
  /** Each link is omitted when null or not an absolute http(s) URL. */
  links: { etscan: string | null; tx: string | null; farcaster: string | null };
  tagHref: (machineName: string) => string;
  taggerHref: string;
  cast: FoundCast | UnavailableCast;
};
