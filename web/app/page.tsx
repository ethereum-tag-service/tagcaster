import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Feed, FeedSkeleton } from "@/components/feed/Feed";
import { FARCASTER_PROFILE_URL, SITE_TAGLINE } from "@/lib/site";
import { getFeed, getTopTags, getTotals } from "@/lib/subgraph";
import { decodeCursor } from "@/lib/subgraph/cursor";
import { hashtag } from "@/lib/view/format";
import { loadFeed, loadSubgraph } from "@/lib/view/load";
import { cursorParam } from "@/lib/view/params";
import { tagHref } from "@/lib/view/record-to-card";
import { totalsStats, windowNote } from "@/lib/view/totals";
import styles from "./page.module.css";

// Rendered per request so a subgraph outage cannot fail `next build`.
// unstable_cache in lib/subgraph still caches the data.
export const dynamic = "force-dynamic";

const TOP_TAGS = 8;

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function FeedPage({ searchParams }: Props) {
  const cursor = cursorParam((await searchParams).cursor);
  // Checked before anything streams, so a bad cursor is a real 404.
  if (cursor && !decodeCursor(cursor)) notFound();

  return (
    <main id="main" className={styles.main}>
      <section aria-labelledby="feed-title" className={styles.feed}>
        <h1 id="feed-title" className="sr-only">
          {cursor ? "Older tagged casts" : "Latest tagged casts"}
        </h1>
        <Suspense fallback={<FeedSkeleton />}>
          <FeedSection cursor={cursor} />
        </Suspense>
      </section>

      <aside className={styles.aside} aria-label="About, top tags and feedback">
        <section className={styles.card} aria-labelledby="about-title">
          <h2 id="about-title" className={styles.lede}>
            {SITE_TAGLINE}
          </h2>
          <p className={styles.explain}>
            Tagcaster writes each hashtagged cast to the Ethereum Tag Service. Linked hashtags open that tag&apos;s feed.
          </p>
          <Suspense fallback={null}>
            <TotalsLine />
          </Suspense>
          <p className={styles.social}>
            <a href={FARCASTER_PROFILE_URL} target="_blank" rel="noopener noreferrer">
              @tagcaster on Farcaster
              <span className="sr-only"> (opens in new tab)</span>
            </a>
          </p>
        </section>
        <section className={styles.card} aria-labelledby="top-tags">
          <h2 id="top-tags" className={styles.cardTitle}>
            Top tags
          </h2>
          <Suspense fallback={<p className={styles.quiet}>Loading tags…</p>}>
            <TopTags />
          </Suspense>
          <Link href="/tags" className={styles.allTags}>
            All tags
          </Link>
        </section>
        <Link href="/about#feedback" className={styles.feedback}>
          Feedback
        </Link>
      </aside>
    </main>
  );
}

async function FeedSection({ cursor }: { cursor: string | undefined }) {
  const feed = await loadFeed("feed", (refill) => getFeed({ cursor: refill ?? cursor }));
  return <Feed feed={feed} older={Boolean(cursor)} newestHref="/" />;
}

async function TotalsLine() {
  const totals = await loadSubgraph("totals", getTotals);
  // Without totals the card still reads correctly; the outage shows in the feed.
  if (!totals.ok) return null;
  const { last24h, allTime } = totalsStats(totals.value);
  return (
    <section className={styles.totals} aria-labelledby="totals-title">
      <h3 id="totals-title" className={styles.totalsTitle}>
        Casts with tags
      </h3>
      <dl className={styles.stats}>
        {[last24h, allTime].map((stat) => (
          <div key={stat.label} className={styles.stat}>
            <dt className={styles.statLabel}>{stat.label}</dt>
            <dd className={styles.statValue}>{stat.value}</dd>
            {stat.detail ? <dd className={styles.statDetail}>{stat.detail}</dd> : null}
          </div>
        ))}
      </dl>
    </section>
  );
}

async function TopTags() {
  const top = await loadSubgraph("top tags", () => getTopTags(TOP_TAGS));
  if (!top.ok) return <p className={styles.quiet}>Couldn&apos;t load tags from the ETS subgraph right now.</p>;
  if (top.value.tags.length === 0) return <p className={styles.quiet}>No tags yet.</p>;
  const note = windowNote(top.value);
  return (
    <>
      {note ? <p className={styles.note}>{note}</p> : null}
      <ol className={styles.topTags}>
        {top.value.tags.map((t) => (
          <li key={t.id}>
            <a href={tagHref(t.machineName)}>{hashtag(t.display)}</a>
            <span className={styles.count}>
              {t.recordCount}
              <span className="sr-only">{t.recordCount === 1 ? " record" : " records"}</span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
