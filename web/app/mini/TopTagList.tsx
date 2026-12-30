"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { readHomePlace, writeHomePlace } from "@/lib/mini/home-place";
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

// The kept count as an external store read once per render; it changes only when this list writes it.
const subscribeNever = () => () => {};
const keptShown = () => readHomePlace().shown ?? 0;
const noneKept = () => 0;

/** Only what a row shows: the page passes every tag, so it carries nothing else. */
export type ListTag = { display: string; machineName: string; recordCount: number };

/**
 * The mini home's tag list: every tag, most used first, FIRST_ROWS at a time and then MORE_ROWS per "Show more tags",
 * which goes away at the end. Rows are added below the ones shown, never re-created (keyed by machine name), so the
 * page does not move and a row's Follow button keeps its state. The count survives tab switches because the home
 * keeps this panel mounted. After a reveal, focus moves to the first new row's link without scrolling.
 *
 * Back to the home (tagcaster-88r.47): the rows shown and the scroll are kept in the history entry (home-place.ts).
 * The server and the first render always show FIRST_ROWS; the kept count is restored after mount, and the kept scroll
 * once those rows are on screen (the home shows the list only when it knows the follow state), unless the person
 * acts first or RESTORE_WINDOW_MS passes. Kept only after "Show more tags": otherwise the browser's own restore stands.
 */
export function TopTagList({ tags }: { tags: ListTag[] }) {
  // Rows revealed on this page, and the count kept in this history entry: the server snapshot (0) is used to hydrate,
  // then React renders again with the kept count, so the first render always matches the server's.
  const [own, setOwn] = useState(FIRST_ROWS);
  const kept = useSyncExternalStore(subscribeNever, keptShown, noneKept);
  const shown = Math.min(Math.max(own, kept), tags.length);
  const listRef = useRef<HTMLOListElement>(null);
  // Index of the row to focus once it is rendered, set only by "Show more tags".
  const focusRow = useRef<number | null>(null);
  // The count for the leave handlers below, which are added once.
  const shownRef = useRef(shown);
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  // The kept scroll, after mount: applied once the kept rows are rendered and the list is on screen.
  useEffect(() => {
    const place = readHomePlace();
    const restored = Math.min(place.shown ?? 0, tags.length);
    if (restored <= FIRST_ROWS) return;
    const offset = place.listOffset;
    const list = listRef.current;
    if (offset === undefined || !list || typeof ResizeObserver === "undefined") return;
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      observer.disconnect();
      for (const type of CANCEL_EVENTS) window.removeEventListener(type, stop, true);
      clearTimeout(timer);
    };
    // Fires when the list's size changes: its rows render, or it goes from hidden to shown.
    const observer = new ResizeObserver(() => {
      if (list.getClientRects().length === 0 || list.children.length < restored) return;
      // The list's top where it is now, plus the kept offset: the same rows at the top of the screen as before.
      window.scrollTo(0, Math.max(0, window.scrollY + list.getBoundingClientRect().top + offset));
      stop();
    });
    observer.observe(list);
    for (const type of CANCEL_EVENTS) window.addEventListener(type, stop, { capture: true, passive: true });
    const timer = setTimeout(stop, RESTORE_WINDOW_MS);
    return stop;
  }, [tags.length]);

  // Leaving the page (a tag link, the info button, Back): keep the scroll if the list is on screen with more rows.
  useEffect(() => {
    const save = () => {
      if (shownRef.current <= FIRST_ROWS) return;
      const list = listRef.current;
      const onScreen = !!list && list.getClientRects().length > 0;
      // Relative to the list: what sat above it (the intro kept after a first follow, reserved height) is gone after Back.
      writeHomePlace({ listOffset: onScreen ? Math.round(-list.getBoundingClientRect().top) : undefined });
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

  const showMore = () => {
    const next = Math.min(shown + MORE_ROWS, tags.length);
    focusRow.current = shown;
    setOwn(next);
    writeHomePlace({ shown: next });
  };

  return (
    <>
      <ol ref={listRef} className={styles.tags}>
        {tags.slice(0, shown).map((t) => (
          <li key={t.machineName}>
            <a href={MINI_LINKS.tagHref(t.machineName)}>{hashtag(t.display)}</a>
            <span className={styles.count}>{plural(t.recordCount, "cast", "casts")}</span>
            <TopTagFollow tag={{ display: t.display.replace(/^#/, ""), machineName: t.machineName }} />
          </li>
        ))}
      </ol>
      {shown < tags.length ? (
        <button type="button" className={`${styles.button} ${styles.showMore}`} onClick={showMore}>
          {SHOW_MORE_TAGS}
        </button>
      ) : null}
    </>
  );
}
