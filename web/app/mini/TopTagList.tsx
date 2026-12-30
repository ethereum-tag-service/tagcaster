"use client";

import { useEffect, useRef, useState } from "react";
import { hashtag } from "@/lib/view/format";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import { plural } from "@/lib/view/totals";
import { TopTagFollow } from "./TopTagFollow";
import styles from "./mini.module.css";

/** Rows shown at first, and added by each "Show more tags". */
export const FIRST_ROWS = 20;
export const MORE_ROWS = 50;
export const SHOW_MORE_TAGS = "Show more tags";

/** Only what a row shows: the page passes every tag, so it carries nothing else. */
export type ListTag = { display: string; machineName: string; recordCount: number };

/**
 * The mini home's tag list: every tag, most used first, FIRST_ROWS at a time and then MORE_ROWS per "Show more tags",
 * which goes away at the end. Rows are added below the ones shown, never re-created (keyed by machine name), so the
 * page does not move and a row's Follow button keeps its state. The count survives tab switches because the home
 * keeps this panel mounted. After a reveal, focus moves to the first new row's link without scrolling.
 */
export function TopTagList({ tags }: { tags: ListTag[] }) {
  const [shown, setShown] = useState(Math.min(FIRST_ROWS, tags.length));
  const listRef = useRef<HTMLOListElement>(null);
  // Index of the row to focus once it is rendered, set only by "Show more tags".
  const focusRow = useRef<number | null>(null);

  useEffect(() => {
    const index = focusRow.current;
    if (index === null) return;
    focusRow.current = null;
    const link = listRef.current?.children[index]?.querySelector("a");
    link?.focus({ preventScroll: true });
  }, [shown]);

  const showMore = () => {
    focusRow.current = shown;
    setShown(Math.min(shown + MORE_ROWS, tags.length));
  };

  return (
    <>
      <ol ref={listRef} className={styles.tags}>
        {tags.slice(0, shown).map((t) => (
          <li key={t.machineName}>
            <a href={MINI_LINKS.tagHref(t.machineName)}>{hashtag(t.display)}</a>
            <span className={styles.count}>{plural(t.recordCount, "record", "records")}</span>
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
