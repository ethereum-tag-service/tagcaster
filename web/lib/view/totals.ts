import type { RecentWindow, Totals } from "@/lib/subgraph/types";

const fmt = (n: number) => n.toLocaleString("en-US");

export function plural(n: number, one: string, many: string): string {
  return `${fmt(n)} ${n === 1 ? one : many}`;
}

/**
 * "122 records · 49 taggers". When the window did not hold every record, the
 * tagger count is only for that window: "… · 49 taggers in the last 1,000 records".
 */
export function totalsLine(totals: Totals): string {
  const records = plural(totals.recordCount, "record", "records");
  const taggers = plural(totals.taggers.count, "tagger", "taggers");
  return `${records} · ${taggers}${windowSuffix(totals.taggers)}`;
}

/** Note for counts over the recent window; null when the window is complete. */
export function windowNote(window: RecentWindow): string | null {
  return window.complete ? null : `In the last ${plural(window.windowSize, "record", "records")}`;
}

function windowSuffix(window: RecentWindow): string {
  return window.complete ? "" : ` in the last ${plural(window.windowSize, "record", "records")}`;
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
