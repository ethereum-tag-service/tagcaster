import Link from "next/link";
import type { ReactNode } from "react";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import styles from "./mini.module.css";

// The mini app's shell pieces (tagcaster-88r.42): no app header (Farcaster's bar shows the name), so each screen's
// first row carries the info button. Mockups: screenshots/r2-* (tagcaster-88r.41). No "use client": the server pages
// and the client home both render these.

export const INFO_LABEL = "About Tagcaster";
export const SEE_TOP_TAGS = "See top tags";

/** The info button: a circled i, 48 px target, to the info page. On every mini screen but the info page. */
export function InfoLink() {
  return (
    <Link href={MINI_LINKS.about} className={styles.info} aria-label={INFO_LABEL}>
      <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 22 22" fill="none">
        <circle cx="11" cy="11" r="9.75" stroke="currentColor" strokeWidth="1.75" />
        <path d="M11 10v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <circle cx="11" cy="6.75" r="1.25" fill="currentColor" />
      </svg>
    </Link>
  );
}

/**
 * A screen's first row: the page title or back link at the left, the info button at the right. Always 48 px tall,
 * with or without the button, so a screen does not move when its row changes. `info={false}`: the info page, and a
 * title that sits under the home's tabs (the tabs row has the button then).
 */
export function MiniHead({ children, info = true }: { children?: ReactNode; info?: boolean }) {
  return (
    <div className={styles.head}>
      {children}
      {info ? <InfoLink /> : null}
    </div>
  );
}

/** The "See top tags" button on "Page not found.": the mini app's home, where the top tags are. */
export function SeeTopTagsLink() {
  return (
    <Link href={MINI_LINKS.home} className={styles.button}>
      {SEE_TOP_TAGS}
    </Link>
  );
}
