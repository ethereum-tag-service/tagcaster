"use client";

import { createContext, useContext } from "react";
import styles from "./following.module.css";

/** A tag as a Top tags row knows it: `display` without its `#`, `machineName` the follow key. */
export type RowTag = { display: string; machineName: string };

/**
 * The home's one follow state, shared with the Top tags rows (FollowingHome provides it). Rows read it and call
 * `toggle`; they never read the follow list themselves, so a row costs no request.
 */
export type HomeFollows = {
  /** True inside Farcaster with the follow list read; otherwise rows show no button. */
  ready: boolean;
  /** Followed as shown now (a pending follow or unfollow already counts). */
  isFollowed: (machineName: string) => boolean;
  isPending: (machineName: string) => boolean;
  /** The last failure for this row, until its next tap. */
  messageFor: (machineName: string) => string | null;
  /** A tap: follow or unfollow; ignored while this tag's request is pending. */
  toggle: (tag: RowTag) => void;
};

export const HomeFollowsContext = createContext<HomeFollows | null>(null);

/**
 * The Follow / Unfollow button on a Top tags row, with its live region. Nothing outside Farcaster, while the follow
 * list is being read, or when it couldn't be read: never a guessed state. Only a tap follows. `named`: the button
 * says the tag too ("Follow #surfboard", the tag search's no-match button), as its label always does.
 */
export function TopTagFollow({ tag, named = false }: { tag: RowTag; named?: boolean }) {
  const follows = useContext(HomeFollowsContext);
  if (!follows?.ready) return null;
  const followed = follows.isFollowed(tag.machineName);
  const pending = follows.isPending(tag.machineName);
  const label = `${followed ? "Unfollow" : "Follow"} #${tag.display}`;
  return (
    <>
      <button
        type="button"
        className={followed ? `${styles.rowButton} ${styles.rowUnfollow}` : styles.rowButton}
        aria-label={label}
        aria-busy={pending || undefined}
        onClick={() => follows.toggle(tag)}
      >
        {named ? label : followed ? "Unfollow" : "Follow"}
      </button>
      {/* Always rendered, so a failure is announced when it appears. */}
      <p className={styles.rowMessage} role="status" aria-live="polite">
        {follows.messageFor(tag.machineName)}
      </p>
    </>
  );
}
