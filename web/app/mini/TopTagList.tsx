"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { MAX_QUERY_LENGTH, readHomePlace, writeHomePlace } from "@/lib/mini/home-place";
import { CLEAR_SEARCH, SEARCH_LABEL, followableTag, matchTags, searchCountCopy, searchText } from "@/lib/mini/tag-search";
import { hashtag } from "@/lib/view/format";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import { plural } from "@/lib/view/totals";
import { TopTagFollow } from "./TopTagFollow";
import styles from "./mini.module.css";

/** Rows shown at first, and added by each "Show more tags". */
export const FIRST_ROWS = 20;
export const MORE_ROWS = 50;
export const SHOW_MORE_TAGS = "Show more tags";
/** How long after mount a kept scroll may still be applied; any input from the person cancels it sooner. */
export const RESTORE_WINDOW_MS = 10_000;
const CANCEL_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

// The kept count and search as external stores read once per render; they change only when this list writes them.
const subscribeNever = () => () => {};
const keptShown = () => readHomePlace().shown ?? 0;
const noneKept = () => 0;
const keptQuery = () => readHomePlace().query ?? "";
const noQuery = () => "";

/** Only what a row shows: the page passes every tag, so it carries nothing else. */
export type ListTag = { display: string; machineName: string; recordCount: number };

/**
 * The mini home's tag list: every tag, most used first, FIRST_ROWS at a time and then MORE_ROWS per "Show more tags",
 * which goes away at the end. Rows are added below the ones shown, never re-created (keyed by machine name), so the
 * page does not move and a row's Follow button keeps its state. The count survives tab switches because the home
 * keeps this panel mounted. After a reveal, focus moves to the first new row's link without scrolling.
 *
 * The search field (tagcaster-88r.49) filters the tags already here, in the browser: names that start with the text
 * first, then names that contain it (matchTags). A changed search starts at FIRST_ROWS again. When nothing matches
 * and the text is a valid tag, "Follow #x" follows it through the home's follow state, like a row.
 *
 * Back to the home (tagcaster-88r.47): the search, the rows shown and the scroll are kept in the history entry
 * (home-place.ts). The server and the first render always show FIRST_ROWS with an empty search; the kept search and
 * count are restored after mount, and the kept scroll once those rows are on screen (the home shows the list only when
 * it knows the follow state), unless the person acts first or RESTORE_WINDOW_MS passes. Kept only after "Show more
 * tags" or with a search: otherwise the browser's own restore stands.
 */
export function TopTagList({ tags }: { tags: ListTag[] }) {
  // Rows revealed on this page, and the count kept in this history entry: the server snapshot (0) is used to hydrate,
  // then React renders again with the kept count, so the first render always matches the server's. The same for the
  // search: the field's text once the person has typed here (`typed`), until then the kept search, if any.
  const [own, setOwn] = useState(FIRST_ROWS);
  const [typed, setTyped] = useState<string | null>(null);
  const kept = useSyncExternalStore(subscribeNever, keptShown, noneKept);
  const keptRaw = useSyncExternalStore(subscribeNever, keptQuery, noQuery);
  const raw = typed ?? keptRaw;
  const text = searchText(raw);
  const folded = useMemo(() => tags.map((t) => t.machineName.toLowerCase()), [tags]);
  const matches = useMemo(() => matchTags(tags, folded, text), [tags, folded, text]);
  // The kept count belongs to the kept search: once the person types, only this page's count counts.
  const shown = Math.min(typed === null ? Math.max(own, kept) : own, matches.length);
  const follow = text && matches.length === 0 ? followableTag(text) : null;
  const fieldId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  // Index of the row to focus once it is rendered, set only by "Show more tags".
  const focusRow = useRef<number | null>(null);
  // What is on screen now, for the leave handlers (added once) and the kept-scroll restore.
  const rendered = useRef({ raw, shown });
  // The kept-scroll restore's attempt while it may still run (see below); null once done or cancelled.
  const restore = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    rendered.current = { raw, shown };
    restore.current?.();
  }, [raw, shown]);

  // The kept scroll, after mount: applied once the kept search and rows are rendered and the list is on screen.
  useEffect(() => {
    const place = readHomePlace();
    const query = place.query ?? "";
    const keptText = searchText(query);
    if ((place.shown ?? 0) <= FIRST_ROWS && !keptText) return;
    const offset = place.listOffset;
    const list = listRef.current;
    if (offset === undefined || !list || typeof ResizeObserver === "undefined") return;
    const rows = Math.min(Math.max(place.shown ?? 0, FIRST_ROWS), matchTags(tags, folded, keptText).length);
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      restore.current = null;
      observer.disconnect();
      for (const type of CANCEL_EVENTS) window.removeEventListener(type, stop, true);
      clearTimeout(timer);
    };
    const attempt = () => {
      const now = rendered.current;
      if (now.raw !== query || now.shown !== rows || list.getClientRects().length === 0) return;
      // The list's top where it is now, plus the kept offset: the same rows at the top of the screen as before.
      window.scrollTo(0, Math.max(0, window.scrollY + list.getBoundingClientRect().top + offset));
      stop();
    };
    // Tried when the list's size changes (the observer's first call, its rows render, it goes from hidden to shown)
    // and after each render of a new search or count (the layout effect above): kept rows can have the same height.
    const observer = new ResizeObserver(attempt);
    observer.observe(list);
    for (const type of CANCEL_EVENTS) window.addEventListener(type, stop, { capture: true, passive: true });
    const timer = setTimeout(stop, RESTORE_WINDOW_MS);
    restore.current = attempt;
    return stop;
  }, [tags, folded]);

  // Leaving the page (a tag link, the info button, Back): keep the search, and the scroll if the list is on screen
  // with more rows or a search.
  useEffect(() => {
    const save = () => {
      const { raw: now, shown: count } = rendered.current;
      const searched = searchText(now) !== "";
      if (count <= FIRST_ROWS && !searched) {
        // Nothing to keep; drop what an earlier search kept, so Back shows the list as it is now.
        const place = readHomePlace();
        if (place.query !== undefined || place.shown !== undefined) {
          writeHomePlace({ query: undefined, shown: undefined, listOffset: undefined });
        }
        return;
      }
      const list = listRef.current;
      const onScreen = !!list && list.getClientRects().length > 0;
      // Relative to the list: what sat above it (the title kept after a first follow, reserved height) is gone after Back.
      writeHomePlace({
        query: searched ? now : undefined,
        shown: count > FIRST_ROWS ? count : undefined,
        listOffset: onScreen ? Math.round(-list.getBoundingClientRect().top) : undefined,
      });
    };
    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("a[href]")) save();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("pagehide", save);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  useEffect(() => {
    const index = focusRow.current;
    if (index === null) return;
    focusRow.current = null;
    const link = listRef.current?.children[index]?.querySelector("a");
    link?.focus({ preventScroll: true });
  }, [shown]);

  // A changed search starts at FIRST_ROWS again. History is written when the page is left, not per keystroke.
  const search = (value: string) => {
    focusRow.current = null;
    setTyped(value);
    setOwn(FIRST_ROWS);
  };

  const clear = () => {
    search("");
    // The × goes away with the text: focus stays in the field.
    inputRef.current?.focus();
  };

  const showMore = () => {
    const next = Math.min(shown + MORE_ROWS, matches.length);
    focusRow.current = shown;
    setOwn(next);
    writeHomePlace({ shown: next, query: text ? raw : undefined });
  };

  return (
    <>
      <div className={styles.search}>
        <label htmlFor={fieldId} className="sr-only">
          {SEARCH_LABEL}
        </label>
        <svg className={styles.searchIcon} width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.75" />
          <path d="m13.5 13.5 4 4" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          id={fieldId}
          className={styles.searchInput}
          type="search"
          placeholder={SEARCH_LABEL}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          maxLength={MAX_QUERY_LENGTH}
          value={raw}
          onChange={(event) => search(event.target.value)}
          // Enter (the phone keyboard's "Search" key): close the keyboard so the results show; the search stays.
          // Not while an IME is composing, where Enter picks the text.
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
          }}
        />
        {raw ? (
          <button type="button" className={styles.searchClear} aria-label={CLEAR_SEARCH} onClick={clear}>
            <span aria-hidden="true">×</span>
          </button>
        ) : null}
      </div>
      {/* Always rendered, so each new count or "No tags match" is announced. */}
      <p className={styles.note} role="status" aria-live="polite">
        {searchCountCopy(tags.length, matches.length, raw)}
      </p>
      {follow ? (
        <div className={styles.noMatch}>
          <TopTagFollow tag={follow} named />
        </div>
      ) : null}
      <ol ref={listRef} className={styles.tags}>
        {matches.slice(0, shown).map((t) => (
          <li key={t.machineName}>
            <a href={MINI_LINKS.tagHref(t.machineName)}>{hashtag(t.display)}</a>
            <span className={styles.count}>{plural(t.recordCount, "cast", "casts")}</span>
            <TopTagFollow tag={{ display: t.display.replace(/^#/, ""), machineName: t.machineName }} />
          </li>
        ))}
      </ol>
      {shown < matches.length ? (
        <button type="button" className={`${styles.button} ${styles.showMore}`} onClick={showMore}>
          {SHOW_MORE_TAGS}
        </button>
      ) : null}
    </>
  );
}
