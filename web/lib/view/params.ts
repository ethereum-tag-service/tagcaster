/** The `cursor` search param, or undefined. A repeated param takes the first value. */
export function cursorParam(value: string | string[] | undefined): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return v ? v : undefined;
}

/** Same-path link to the next (older) page. */
export function olderHref(nextCursor: string): string {
  return `?cursor=${encodeURIComponent(nextCursor)}`;
}

/**
 * A dynamic route segment as text: decodes percent-encoding once. Defensive:
 * Next rejects malformed encodings (e.g. /tag/100%) with its own error before
 * a page runs, so the fallback that returns the raw value is not reached from
 * a request.
 */
export function decodeSegment(value: string): string {
  if (!/%[0-9A-Fa-f]{2}/.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
