// The mini home's tag search (tagcaster-88r.49): filters the list already in the page, in the browser. Client-safe.

import { hashtagProblem } from "@/lib/hashtags";
import { plural } from "@/lib/view/totals";
import { followKey } from "./follows";

export const SEARCH_LABEL = "Search tags";
export const CLEAR_SEARCH = "Clear search";

/** What the search looks for: the field's text without surrounding spaces and one leading `#`. */
export function searchText(raw: string): string {
  return raw.trim().replace(/^#/, "");
}

/**
 * The tags matching `text`, case ignored (toLowerCase, looser than the follow key): first those whose name starts
 * with it, then those that contain it further in, each group in the list's order (most used first). `folded[i]` is
 * `tags[i]`'s machine name lowercased, computed once per list. No text: the list as it is.
 */
export function matchTags<T>(tags: readonly T[], folded: readonly string[], text: string): readonly T[] {
  const q = text.toLowerCase();
  if (!q) return tags;
  const starts: T[] = [];
  const contains: T[] = [];
  tags.forEach((tag, i) => {
    const at = folded[i].indexOf(q);
    if (at === 0) starts.push(tag);
    else if (at > 0) contains.push(tag);
  });
  return [...starts, ...contains];
}

/** The count line: "687 tags", "7 tags match", "1 tag matches", "No tags match “surfboard”." */
export function searchCountCopy(total: number, matches: number, raw: string): string {
  if (!searchText(raw)) return plural(total, "tag", "tags");
  if (matches === 0) return `No tags match “${raw.trim()}”.`;
  return matches === 1 ? "1 tag matches" : `${matches} tags match`;
}

/**
 * The tag to offer "Follow #x" for when nothing matches: the text as typed when it passes the strict hashtag check
 * (with its `#`, as POST /api/follows checks it), keyed as the server stores it (ASCII case folded only). Else null.
 */
export function followableTag(text: string): { display: string; machineName: string } | null {
  if (!text || hashtagProblem(`#${text}`) !== null) return null;
  return { display: text, machineName: followKey(text) };
}
