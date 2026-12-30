import { CastCard, CastCardSkeleton } from "@/components/cast-card";
import type { FeedView, Loaded } from "@/lib/view/types";
import { olderHref } from "@/lib/view/params";
import styles from "./Feed.module.css";

// Owner-approved wording (tagcaster-88r.48): people see casts; "records" stays only where it means the onchain entry.
export const SUBGRAPH_ERROR_COPY = "Couldn't load casts right now.";
export const EMPTY_COPY = "No casts yet.";
export const NO_OLDER_COPY = "No older casts.";

/** Shown when records on the page are left out because their cast was deleted. */
export function hiddenDeletedCopy(count: number): string {
  return count === 1
    ? "1 record on this page is not shown: its cast was deleted on Farcaster."
    : `${count} records on this page are not shown: their casts were deleted on Farcaster.`;
}

type FeedProps = {
  feed: Loaded<FeedView>;
  /** True on a page reached by cursor. */
  older: boolean;
  /** Path of the newest page, for the link back from an older page. */
  newestHref: string;
  emptyCopy?: string;
  /** Added to the page buttons' class (the mini app's type, app/mini/mini.module.css .feedButton); none on the site. */
  buttonClassName?: string;
};

/** A page of records with load-older, or its empty or error state. */
export function Feed({ feed, older, newestHref, emptyCopy = EMPTY_COPY, buttonClassName }: FeedProps) {
  const button = buttonClassName ? `${styles.button} ${buttonClassName}` : styles.button;
  if (!feed.ok) {
    return (
      <p className={`${styles.state} ${styles.error}`} role="alert">
        {SUBGRAPH_ERROR_COPY}
      </p>
    );
  }
  const { cards, nextCursor, hiddenDeleted = 0 } = feed.value;
  return (
    <>
      {cards.length === 0 ? (
        <p className={styles.state}>{hiddenDeleted > 0 ? hiddenDeletedCopy(hiddenDeleted) : older ? NO_OLDER_COPY : emptyCopy}</p>
      ) : (
        <ol className={styles.list}>
          {cards.map(({ key, props }) => (
            <li key={key}>
              <CastCard {...props} />
            </li>
          ))}
        </ol>
      )}
      {cards.length > 0 && hiddenDeleted > 0 ? <p className={styles.note}>{hiddenDeletedCopy(hiddenDeleted)}</p> : null}
      {nextCursor || older ? (
        <nav className={styles.more} aria-label="Pages">
          {older ? (
            <a className={button} href={newestHref}>
              Newest casts
            </a>
          ) : null}
          {nextCursor ? (
            <a className={button} href={olderHref(nextCursor)} rel="next">
              Load older casts
            </a>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}

/** Loading placeholder. */
export function FeedSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading records…</span>
      <div className={styles.list}>
        {Array.from({ length: count }, (_, i) => (
          <CastCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}
