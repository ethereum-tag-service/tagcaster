import { dateFromUnixSeconds, formatUtcDate } from "@/components/cast-card/format";
import type { RecentWindow, Totals } from "@/lib/subgraph/types";

const fmt = (n: number) => n.toLocaleString("en-US");

export function plural(n: number, one: string, many: string): string {
  return `${fmt(n)} ${n === 1 ? one : many}`;
}

export type TotalsStat = { value: string; label: string; detail: string | null };

/**
 * The two home page stats, both counting casts with tags (one record per cast):
 * - last 24 hours: "143"; "1,000+" when the recent window was all that recent;
 * - all time: the channel counter, with the UTC date of the first record ("since 28 Nov 2026")
 *   when known.
 * No tagger count: the subgraph has none per channel.
 */
export function totalsStats(totals: Totals): { last24h: TotalsStat; allTime: TotalsStat } {
  const since = totals.firstRecordAt === null ? null : dateFromUnixSeconds(totals.firstRecordAt);
  return {
    last24h: { value: `${fmt(totals.last24h.count)}${totals.last24h.atLeast ? "+" : ""}`, label: "Last 24 hours", detail: null },
    allTime: {
      value: fmt(totals.recordCount),
      label: "All time",
      detail: since && totals.recordCount > 0 ? `since ${formatUtcDate(since)}` : null,
    },
  };
}

/** Note for counts over the recent window; null when the window is complete. */
export function windowNote(window: RecentWindow): string | null {
  return window.complete ? null : `In the last ${plural(window.windowSize, "record", "records")}`;
}

/**
 * A tag's record count, when it can be stated exactly: the window held every
 * record on the channel. Null otherwise.
 */
export function exactTagCount(
  top: RecentWindow & { tags: { id: string; recordCount: number }[] },
  tagId: string,
): number | null {
  if (!top.complete) return null;
  const hit = top.tags.find((t) => t.id === tagId);
  return hit ? hit.recordCount : null;
}
