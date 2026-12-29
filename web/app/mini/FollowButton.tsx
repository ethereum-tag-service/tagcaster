"use client";

import { useEffect, useState } from "react";
import { miniApiClient, type MiniApiClient } from "@/lib/mini/api-client";
import { beginToggle, loadFollowView, sendToggle, settleToggle, type FollowView } from "@/lib/mini/follows";
import styles from "./follow.module.css";

export const OUTSIDE_COPY = "Open in Farcaster to follow this tag.";

type Tag = { display: string; machineName: string };

/** The button for a view; no state of its own. */
export function FollowButtonView({ view, tag, onToggle }: { view: FollowView; tag: Tag; onToggle?: () => void }) {
  if (view.kind === "outside") return <p className={styles.note}>{OUTSIDE_COPY}</p>;
  const ready = view.kind === "ready";
  const followed = ready && view.followed;
  const message = view.kind === "unavailable" ? view.message : ready ? view.message : null;
  return (
    <div className={styles.follow}>
      <button
        type="button"
        className={followed ? `${styles.button} ${styles.followed}` : styles.button}
        // Disabled only while the follow state is unknown, so the button never shows a guessed state.
        disabled={!ready}
        aria-busy={view.kind === "checking" || (ready && view.pending) || undefined}
        aria-label={`${followed ? "Unfollow" : "Follow"} #${tag.display}`}
        onClick={onToggle}
      >
        {followed ? "Unfollow" : "Follow"}
      </button>
      {/* Always rendered, so a failure message is announced when it appears. */}
      <p className={styles.message} role="status" aria-live="polite">
        {message}
      </p>
    </div>
  );
}

/**
 * Follow or unfollow one tag, inside a Farcaster client. After the page is shown it reads the person's follows (never
 * a write); only a click follows or unfollows. A click flips the button at once, then saves; if saving fails the
 * button flips back and shows the API's message. Outside a client it shows a one-line note instead.
 *
 * `initial`: a view already loaded (the 'No casts yet' page has read the list), so it is not read again.
 */
export function FollowButton({ tag, initial, client = miniApiClient() }: { tag: Tag; initial?: FollowView; client?: MiniApiClient }) {
  const [view, setView] = useState<FollowView>(initial ?? { kind: "checking" });

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    void loadFollowView(client, tag.machineName).then((loaded) => {
      if (!cancelled) setView(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [client, tag.machineName, initial]);

  const onToggle = () => {
    const started = beginToggle(view);
    if (!started) return;
    setView(started.next);
    void sendToggle(client, started.action, tag).then((result) => setView((current) => settleToggle(current, started.action, result)));
  };

  return <FollowButtonView view={view} tag={tag} onToggle={onToggle} />;
}
