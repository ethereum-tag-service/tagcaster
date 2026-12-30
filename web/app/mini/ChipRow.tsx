"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./chip-row.module.css";

/** Room kept clear at each end for an arrow or the fade, in px: a focused or chosen pill is scrolled out of it. */
export const CHIP_ROW_EDGE = 48;

type Edges = { start: boolean; end: boolean };

/** Which ends of a scrolled row have more content past them (1 px slack for sub-pixel widths). */
export function rowEdges(row: { scrollLeft: number; clientWidth: number; scrollWidth: number }): Edges {
  return { start: row.scrollLeft > 1, end: row.scrollLeft + row.clientWidth < row.scrollWidth - 1 };
}

/**
 * One line of pills that scrolls sideways, usable with a plain mouse: at an end with more pills past it, the row
 * fades (every device) and, with a fine hovering pointer only, shows an arrow that scrolls by most of the visible
 * width. The arrows are hidden from assistive tech and out of the tab order: keyboard users tab through the pills,
 * which brings each into view. A focused pill and the pressed one (`chosen` changes) are kept clear of the ends.
 * Only the row scrolls: never the page.
 */
export function ChipRow({
  className,
  label,
  chosen,
  children,
}: {
  className: string;
  label: string;
  /** The pressed pill's key; when it changes, that pill is scrolled into the clear part of the row. */
  chosen: string | null;
  children: ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edges>({ start: false, end: false });

  const update = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const next = rowEdges(row);
    setEdges((current) => (current.start === next.start && current.end === next.end ? current : next));
  }, []);

  /** Scrolls the row (only) so that `el`, a pill or something in one, sits clear of the ends. */
  const reveal = useCallback((el: Element | null) => {
    const row = rowRef.current;
    if (!row || !el) return;
    let pill: Element | null = el;
    while (pill && pill.parentElement !== row) pill = pill.parentElement;
    if (!(pill instanceof HTMLElement)) return;
    const rowBox = row.getBoundingClientRect();
    const box = pill.getBoundingClientRect();
    const left = box.left - rowBox.left;
    const right = box.right - rowBox.left;
    let delta = 0;
    if (left < CHIP_ROW_EDGE) delta = left - CHIP_ROW_EDGE;
    else if (right > row.clientWidth - CHIP_ROW_EDGE) delta = right - (row.clientWidth - CHIP_ROW_EDGE);
    if (delta !== 0) scrollRow(row, row.scrollLeft + delta);
  }, []);

  // Pills added or removed (follow, unfollow, pending) and size changes: recompute the ends.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    update();
    const mutations = typeof MutationObserver === "undefined" ? null : new MutationObserver(update);
    mutations?.observe(row, { childList: true, subtree: true, characterData: true });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    resize?.observe(row);
    return () => {
      mutations?.disconnect();
      resize?.disconnect();
    };
  }, [update]);

  // The pressed pill changed: bring it clear of the ends.
  useEffect(() => {
    reveal(rowRef.current?.querySelector('[aria-pressed="true"]') ?? null);
  }, [chosen, reveal]);

  const page = (direction: 1 | -1) => {
    const row = rowRef.current;
    if (row) scrollRow(row, row.scrollLeft + direction * Math.max(row.clientWidth * 0.8, row.clientWidth - 2 * CHIP_ROW_EDGE));
  };

  return (
    <div className={styles.wrap}>
      <div
        ref={rowRef}
        className={`${className} ${styles.row}${edges.start ? ` ${styles.fadeStart}` : ""}${edges.end ? ` ${styles.fadeEnd}` : ""}`}
        role="group"
        aria-label={label}
        onScroll={update}
        onFocus={(e) => reveal(e.target)}
      >
        {children}
      </div>
      {/* Mouse only: no focus on click (mouse down), not in the tab order, not announced. */}
      <button
        type="button"
        className={`${styles.arrow} ${styles.prev}`}
        hidden={!edges.start}
        tabIndex={-1}
        aria-hidden="true"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => page(-1)}
      >
        ‹
      </button>
      <button
        type="button"
        className={`${styles.arrow} ${styles.next}`}
        hidden={!edges.end}
        tabIndex={-1}
        aria-hidden="true"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => page(1)}
      >
        ›
      </button>
    </div>
  );
}

function scrollRow(row: HTMLElement, to: number) {
  const left = Math.max(0, Math.min(to, row.scrollWidth - row.clientWidth));
  if (left === row.scrollLeft) return;
  const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof row.scrollTo === "function") row.scrollTo({ left, behavior: reduce ? "auto" : "smooth" });
  else row.scrollLeft = left;
}
