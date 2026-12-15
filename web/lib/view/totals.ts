import { dateFromUnixSeconds, formatUtcDate } from "@/components/cast-card/format";
import type { RecentWindow, Totals } from "@/lib/subgraph/types";

const fmt = (n: number) => n.toLocaleString("en-US");

export function plural(n: number, one: string, many: string): string {
  return `${fmt(n)} ${n === 1 ? one : many}`;
}

/**
 * "2,060 casts with tags since 28 Nov 2026": the channel's all-time record count,
 * one record per cast, and the UTC date of its first record (left out when unknown).
 * No tagger count: the subgraph has none per channel, and a count over the
 * recent window ("179 taggers in the last 1,000 records") read as a total.
 */
export function totalsLine(totals: Totals): string {
  const since = totals.firstRecordAt === null ? null : dateFromUnixSeconds(totals.firstRecordAt);
  const count = `${plural(totals.recordCount, "cast", "casts")} with tags`;
  return since && totals.recordCount > 0 ? `${count} since ${formatUtcDate(since)}` : count;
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
