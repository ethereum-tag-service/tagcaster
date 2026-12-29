import type { Metadata } from "next";
import { Suspense } from "react";
import { formatUtcDate } from "@/components/cast-card/format";
import { BackToFeed } from "@/components/site/BackToFeed";
import { CoinMark, COIN_LABEL } from "@/components/site/CoinMark";
import { pageMetadata } from "@/lib/site-metadata";
import { getAllTags } from "@/lib/subgraph";
import { hashtag } from "@/lib/view/format";
import { loadSubgraph } from "@/lib/view/load";
import { tagHref } from "@/lib/view/record-to-card";
import { plural } from "@/lib/view/totals";
import detail from "@/app/detail.module.css";
import styles from "./tags.module.css";

// Per request: a subgraph outage cannot fail `next build`.
export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata(
  "Tags",
  "/tags",
  undefined,
  "Every hashtag Tagcaster has recorded from Farcaster, with how many casts used it.",
);

export default function TagsPage() {
  return (
    <main id="main" className={detail.main}>
      <BackToFeed className={detail.back} />
      <div className={`${detail.head} ${detail.column}`}>
        <h1 className={detail.title}>Tags</h1>
      </div>
      <section aria-label="All tags" className={detail.column}>
        <Suspense fallback={<p className={styles.quiet}>Loading tags…</p>}>
          <TagList />
        </Suspense>
      </section>
    </main>
  );
}

async function TagList() {
  const all = await loadSubgraph("all tags", getAllTags);
  if (!all.ok) return <p className={styles.quiet}>Couldn&apos;t load tags from the ETS subgraph right now.</p>;
  const { tags, firstRecordAt } = all.value;
  if (tags.length === 0) return <p className={styles.quiet}>No tags yet.</p>;
  const since = firstRecordAt ? ` since ${formatUtcDate(new Date(firstRecordAt * 1000))}` : "";
  return (
    <>
      <p className={styles.summary}>
        {plural(tags.length, "tag", "tags")} used on Farcaster protocol{since}.
      </p>
      {/* Column headings. Screen readers get the same from each row's sr-only text. */}
      <div className={styles.key} aria-hidden="true">
        <span>
          Tag
          {tags.some((t) => t.coinAddress) ? (
            <>
              {" ("}
              <CoinMark /> = TAG coin)
            </>
          ) : null}
        </span>
        <span>Casts</span>
      </div>
      <ol className={styles.list}>
        {tags.map((t) => (
          <li key={t.id}>
            <a href={tagHref(t.machineName)} title={t.coinAddress ? COIN_LABEL : undefined}>
              {hashtag(t.display)}
              {t.coinAddress ? (
                <>
                  <CoinMark className={styles.coin} />
                  <span className="sr-only">{`, ${COIN_LABEL.toLowerCase()}`}</span>
                </>
              ) : null}
            </a>
            <span className={styles.count}>
              {t.recordCount.toLocaleString("en-US")}
              <span className="sr-only">{t.recordCount === 1 ? " cast" : " casts"}</span>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}
