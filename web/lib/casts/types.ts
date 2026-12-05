// Normalized cast shapes the viewer renders. No like, recast or reply counts.
// Type-only module: safe to import from client components.

export interface CastAuthor {
  fid: number;
  username: string;
  displayName: string;
  pfpUrl: string | null;
}

export interface CastChannel {
  id: string;
  name: string;
  imageUrl: string | null;
}

export type CastEmbed =
  | { kind: "image"; url: string }
  | { kind: "video"; url: string }
  | { kind: "link"; url: string; title?: string; siteName?: string; imageUrl?: string }
  | {
      kind: "cast";
      hash: string;
      author?: { username: string; displayName: string };
      text?: string;
    };

export interface Cast {
  /** Lowercase 0x-prefixed cast hash. */
  hash: string;
  /** ISO 8601 timestamp. */
  timestamp: string;
  text: string;
  author: CastAuthor;
  embeds: CastEmbed[];
  channel: CastChannel | null;
}

/**
 * - found: Neynar returned the cast. `stale` is true when Neynar failed and
 *   the copy is an expired cache entry.
 * - not_found: Neynar omitted the hash (deleted or unknown cast).
 * - unavailable: Neynar failed and no cached copy exists. Render the
 *   onchain-only card.
 */
export type CastResult =
  | { status: "found"; cast: Cast; stale: boolean }
  | { status: "not_found" }
  | { status: "unavailable" };
