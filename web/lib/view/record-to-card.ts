// Tagging record + cast lookup → CastCard props. Pure; no I/O.

import type { CastCardProps, Embed, FoundCast, UnavailableCast } from "@/components/cast-card/types";
import { normalizeCastHash } from "@/lib/casts/normalize";
import type { Cast, CastEmbed, CastResult } from "@/lib/casts/types";
import { basescanTxUrl, etscanRecordUrl, farcasterCastUrl } from "@/lib/links";
import type { ViewRecord } from "@/lib/subgraph/types";
import { SITE_LINKS, type LinkScheme } from "./link-scheme";

export { tagHref, taggerHref } from "./link-scheme";

/** The hydration result for a record's cast, looked up by normalized hash. Undefined when there is no cast hash. */
export function castResultFor(record: ViewRecord, casts: ReadonlyMap<string, CastResult>): CastResult | undefined {
  if (!record.castHash) return undefined;
  const key = normalizeCastHash(record.castHash);
  return key ? casts.get(key) : undefined;
}

/**
 * - found → found (stale passed through)
 * - not_found, or no cast hash → unavailable not_found
 * - unavailable, or no result for the hash → unavailable fetch_failed
 *
 * `scheme` sets where the tag and tagger links point: site pages (default) or the mini app (MINI_LINKS).
 */
export function recordToCard(
  record: ViewRecord,
  casts: ReadonlyMap<string, CastResult>,
  etscanBase: string,
  scheme: LinkScheme = SITE_LINKS,
): CastCardProps {
  const result = castResultFor(record, casts);
  const cast = toCardCast(record, result);
  return {
    tags: record.tags.map((t) => ({ machineName: t.machineName, display: t.display, hasCoin: t.coinAddress !== null })),
    tagger: record.tagger,
    recordTime: record.timestamp,
    links: {
      etscan: etscanRecordUrl(record.id, etscanBase),
      tx: basescanTxUrl(record.txHash),
      farcaster: cast.state === "found" ? farcasterCastUrl(record.castHash) : null,
    },
    tagHref: scheme.tagHref,
    taggerHref: scheme.taggerHref(record.tagger),
    cast,
  };
}

function toCardCast(record: ViewRecord, result: CastResult | undefined): FoundCast | UnavailableCast {
  if (!record.castHash || result?.status === "not_found") return { state: "unavailable", reason: "not_found" };
  if (!result || result.status === "unavailable") return { state: "unavailable", reason: "fetch_failed" };
  return toFoundCast(result.cast, result.stale);
}

function toFoundCast(cast: Cast, stale: boolean): FoundCast {
  return {
    state: "found",
    author: {
      username: cast.author.username,
      displayName: cast.author.displayName,
      pfpUrl: cast.author.pfpUrl,
    },
    text: cast.text,
    timestamp: cast.timestamp,
    embeds: cast.embeds.map(toEmbed),
    stale,
  };
}

function toEmbed(embed: CastEmbed): Embed {
  if (embed.kind !== "cast") return embed;
  const url = farcasterCastUrl(embed.hash);
  return url ? { ...embed, url } : { ...embed };
}
