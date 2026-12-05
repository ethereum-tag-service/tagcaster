/** A search box value as a tag name: trimmed, one leading "#" dropped. Null when nothing is left. Case is kept. */
export function normalizeSearchQuery(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim().replace(/^#/, "").trim();
  return name ? name : null;
}

/** Where a search goes: the tag page, or the feed for an empty query. */
export function searchRedirectPath(raw: string | null | undefined): string {
  const name = normalizeSearchQuery(raw);
  return name ? `/tag/${encodeURIComponent(name)}` : "/";
}
