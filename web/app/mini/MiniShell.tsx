import Link from "next/link";
import type { ReactNode } from "react";
import { MINI_LINKS } from "@/lib/view/link-scheme";
import styles from "./mini.module.css";

// The mini app's shell pieces (tagcaster-88r.42): no app header (Farcaster's bar shows the name), so each screen's
// first row carries the info button. Mockups: screenshots/r2-* (tagcaster-88r.41). No "use client": the server pages
// and the client home both render these.

export const INFO_LABEL = "About Tagcaster";
export const SEE_TOP_TAGS = "See top tags";
/** Farcaster web, not signed in: the button that asks for sign-in (tagcaster-88r.51; the home and the tag not-found). */
export const SIGN_IN_COPY = "Sign in to see your tags";

/**
 * The info button: a circled i, 48 px target, to the info page. On every mini screen but the info page. `className`:
 * added to its own (the home positions one element over its first row).
 */
export function InfoLink({ className }: { className?: string } = {}) {
  return (
    <Link href={MINI_LINKS.about} className={className ? `${styles.info} ${className}` : styles.info} aria-label={INFO_LABEL}>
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
 * with or without the button, so a screen does not move when its row changes. `info={false}`: the info page, and the
 * home (which has one info button for all its states). `top` (default): the screen's first row, pulled up into the
 * page's top padding to the same place as the home's tabs row; false for the home's title kept under the tabs.
 */
export function MiniHead({
  children,
  info = true,
  top = true,
  className,
}: {
  children?: ReactNode;
  info?: boolean;
  top?: boolean;
  className?: string;
}) {
  const classes = [styles.head, top ? styles.headTop : null, className].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      {children}
      {info ? <InfoLink /> : null}
    </div>
  );
}

/** The "See top tags" button on "Page not found.": the mini home on its Top tags tab. */
export function SeeTopTagsLink() {
  return (
    <Link href={MINI_LINKS.topTags} className={styles.button}>
      {SEE_TOP_TAGS}
    </Link>
  );
}
