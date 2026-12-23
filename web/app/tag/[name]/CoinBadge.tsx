"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CoinMark } from "@/components/site/CoinMark";
import styles from "./tag.module.css";

/** The info bubble's text for a tag with a TAG coin. `display` is the tag with its `#`. */
export function coinTipText(display: string): string {
  return `${display} has a TAG coin, launched on Clanker. One coin per hashtag.`;
}

/**
 * The "TAG coin" pill beside a tag's title, with an info bubble. The bubble
 * shows on hover and keyboard focus (CSS) and on tap or click (state), and
 * closes on Escape or a tap elsewhere. Screen readers get its text as the
 * button's description.
 */
export function CoinBadge({ display }: { display: string }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const tipId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={rootRef} className={styles.badgeWrap} data-open={open ? "true" : undefined}>
      <button
        type="button"
        className={styles.badge}
        aria-describedby={tipId}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <CoinMark /> TAG coin
      </button>
      <span id={tipId} role="tooltip" className={styles.tip}>
        {coinTipText(display)}
      </span>
    </span>
  );
}
