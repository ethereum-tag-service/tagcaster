import { CastCard, CastCardSkeleton } from "@/components/cast-card";
import type { FeedView, Loaded } from "@/lib/view/types";
import { olderHref } from "@/lib/view/params";
import styles from "./Feed.module.css";

export const SUBGRAPH_ERROR_COPY = "Couldn't load records from the ETS subgraph right now.";
export const EMPTY_COPY = "No records yet.";
export const NO_OLDER_COPY = "No older records.";

type FeedProps = {
  feed: Loaded<FeedView>;
  /** True on a page reached by cursor. */
  older: boolean;
  /** Path of the newest page, for the link back from an older page. */
  newestHref: string;
  emptyCopy?: string;
};

/** A page of records with load-older, or its empty or error state. */
export function Feed({ feed, older, newestHref, emptyCopy = EMPTY_COPY }: FeedProps) {
  if (!feed.ok) {
    return (
      <p className={`${styles.state} ${styles.error}`} role="alert">
        {SUBGRAPH_ERROR_COPY}
      </p>
    );
  }
  const { cards, nextCursor } = feed.value;
  return (
    <>
      {cards.length === 0 ? (
        <p className={styles.state}>{older ? NO_OLDER_COPY : emptyCopy}</p>
      ) : (
        <ol className={styles.list}>
          {cards.map(({ key, props }) => (
            <li key={key}>
              <CastCard {...props} />
            </li>
          ))}
        </ol>
      )}
      {nextCursor || older ? (
        <nav className={styles.more} aria-label="Pages">
          {older ? (
            <a className={styles.button} href={newestHref}>
              Newest casts
            </a>
          ) : null}
          {nextCursor ? (
            <a className={styles.button} href={olderHref(nextCursor)} rel="next">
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
