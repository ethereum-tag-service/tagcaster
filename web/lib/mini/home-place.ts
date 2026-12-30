/**
 * The mini home's place (tab, tag search, rows shown in the tag list, scroll) kept in its own history entry (`history.state`), so
 * Back to the home finds it again even when the browser reloads the page, while "← Home" or a fresh open (a new
 * entry) starts over. Read only in the browser after mount, so the server render and hydration never depend on it.
 *
 * Every access is guarded: webviews and sandboxed iframes can throw on history access, and browsers refuse
 * replaceState past a rate limit. Then nothing is kept and nothing breaks. Values read back are checked and bounded.
 */

export type HomeTab = "following" | "top";
/**
 * `listOffset`: how far the top of the screen was below the top of the tag list (negative when the list started lower
 * on the screen). Relative to the list, not the page, because what sat above the list (the title kept after a first
 * follow, the height reserved above the list) is gone after Back. `query`: the tag search as typed (tagcaster-88r.49);
 * `shown` then counts its matches' rows.
 */
export type HomePlace = { tab?: HomeTab; shown?: number; listOffset?: number; query?: string };

/** The key under history.state; other keys there (Next.js's own) are kept as they are. */
export const HOME_PLACE_KEY = "tcMiniHome";
/** Bounds for stored numbers: far beyond any real list or page, so a bad value can't do much. */
export const MAX_SHOWN = 100_000;
export const MAX_LIST_OFFSET = 10_000_000;
/** The search field's maxLength: a longer stored query is dropped, not cut. A tag is at most 31 characters after `#`. */
export const MAX_QUERY_LENGTH = 100;

function bounded(value: unknown, min: number, max: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? Math.round(value) : undefined;
}

function currentState(): Record<string, unknown> | null {
  const state: unknown = window.history.state;
  return state !== null && typeof state === "object" ? (state as Record<string, unknown>) : null;
}

/** This entry's place; `{}` when there is none, it is malformed, or history can't be read. */
export function readHomePlace(): HomePlace {
  try {
    const raw = currentState()?.[HOME_PLACE_KEY];
    if (raw === null || typeof raw !== "object") return {};
    const r = raw as Record<string, unknown>;
    const place: HomePlace = {};
    if (r.tab === "following" || r.tab === "top") place.tab = r.tab;
    const shown = bounded(r.shown, 1, MAX_SHOWN);
    if (shown !== undefined) place.shown = shown;
    const listOffset = bounded(r.listOffset, -MAX_LIST_OFFSET, MAX_LIST_OFFSET);
    if (listOffset !== undefined) place.listOffset = listOffset;
    if (typeof r.query === "string" && r.query.length > 0 && r.query.length <= MAX_QUERY_LENGTH) place.query = r.query;
    return place;
  } catch {
    return {};
  }
}

/** Merges `patch` into this entry's place. `url` replaces the entry's URL too (same document only). */
export function writeHomePlace(patch: HomePlace, url?: string): void {
  try {
    const next = { ...(currentState() ?? {}), [HOME_PLACE_KEY]: { ...readHomePlace(), ...patch } };
    if (url === undefined) window.history.replaceState(next, "");
    else window.history.replaceState(next, "", url);
  } catch {
    // History refused (blocked, or rate-limited): the place is simply not kept.
  }
}
