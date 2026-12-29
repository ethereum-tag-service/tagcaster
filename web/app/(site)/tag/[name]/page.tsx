import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Feed, FeedSkeleton } from "@/components/feed/Feed";
import { formatUtcDate, shortAddress } from "@/components/cast-card/format";
import { BackToFeed } from "@/components/site/BackToFeed";
import { NewTabLink } from "@/components/site/NewTabLink";
import { basescanTokenUrl, etscanTagUrl, t4agTagUrl } from "@/lib/links";
import { miniAppEmbedMetadata, tagMiniAppEmbed } from "@/lib/miniapp-embed";
import { pageMetadata, tagImagePath } from "@/lib/site-metadata";
import { getAllTags, getTag, getTagFeed, normalizeMachineName, type TagInfo } from "@/lib/subgraph";
import { decodeCursor } from "@/lib/subgraph/cursor";
import { hashtag } from "@/lib/view/format";
import { loadFeed, loadSubgraph } from "@/lib/view/load";
import { cursorParam, decodeSegment } from "@/lib/view/params";
import { tagHref } from "@/lib/view/record-to-card";
import styles from "@/app/detail.module.css";
import { CoinBadge } from "./CoinBadge";
import tagStyles from "./tag.module.css";

// Per request: a subgraph outage cannot fail `next build`.
export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ name: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const raw = decodeSegment((await params).name);
  let machineName: string;
  try {
    machineName = normalizeMachineName(raw);
  } catch {
    return { title: "Tag not found" };
  }
  const name = hashtag(raw.trim().replace(/^#/, ""));
  return {
    ...pageMetadata(
      name,
      tagHref(machineName),
      tagImagePath(machineName),
      `Farcaster casts tagged ${name}, recorded on the Ethereum Tag Service by Tagcaster.`,
    ),
    // A shared tag link in a cast: a button that opens the tag's slim page in the mini app.
    ...miniAppEmbedMetadata(tagMiniAppEmbed(machineName, name)),
  };
}

export default async function TagPage({ params, searchParams }: Props) {
  const name = decodeSegment((await params).name);
  const cursor = cursorParam((await searchParams).cursor);
  // Input checks and the tag lookup run before anything streams, so an
  // unknown tag is a real 404.
  if (cursor && !decodeCursor(cursor)) notFound();
  try {
    normalizeMachineName(name);
  } catch {
    notFound();
  }
  const tag = await loadSubgraph("tag", () => getTag(name));
  if (tag.ok && !tag.value) notFound();
  const info: TagInfo | null = tag.ok ? tag.value : null;
  const display = hashtag(info?.displayVersion ?? name);
  const etscan = info ? etscanTagUrl(info.id) : null;
  // t4.ag has a page for every tag: its coin, or the way to mint one.
  const t4ag = info ? t4agTagUrl(info.machineName) : null;

  return (
    <main id="main" className={styles.main}>
      <BackToFeed className={styles.back} />
      <div className={`${styles.head} ${styles.column}`}>
        <h1 className={styles.title}>{display}</h1>
        {info?.coin ? <CoinBadge display={display} /> : null}
        {info ? (
          <dl className={styles.facts}>
            <Suspense fallback={null}>
              <TagCount tagId={info.id} />
            </Suspense>
            <div>
              <dt>Tag ID</dt>
              <dd>{info.id}</dd>
            </div>
            {info.coin ? <CoinFacts coin={info.coin} /> : null}
          </dl>
        ) : null}
        {etscan || t4ag ? (
          <ul className={tagStyles.links}>
            {etscan ? (
              <li>
                <NewTabLink href={etscan}>{display} on Tagscan</NewTabLink>
              </li>
            ) : null}
            {t4ag ? (
              <li>
                <NewTabLink href={t4ag}>{display} on t4.ag</NewTabLink>
              </li>
            ) : null}
            {info?.coin ? (
              // Clanker does not list Base Sepolia coins yet; link it once ETS is on mainnet.
              <li className={tagStyles.soon}>Trade {display} on Clanker (soon)</li>
            ) : null}
          </ul>
        ) : null}
      </div>

      <section aria-label={`Casts tagged ${display}`} className={styles.column}>
        <Suspense key={cursor ?? ""} fallback={<FeedSkeleton />}>
          <TagFeed
            name={name}
            cursor={cursor}
            newestHref={tagHref(info?.machineName ?? name)}
            emptyCopy={`No Tagcaster records for ${display}.`}
            failed={!tag.ok}
          />
        </Suspense>
      </section>
    </main>
  );
}

async function TagFeed({
  name,
  cursor,
  newestHref,
  emptyCopy,
  failed,
}: {
  name: string;
  cursor: string | undefined;
  newestHref: string;
  emptyCopy: string;
  failed: boolean;
}) {
  // The tag lookup already failed: show the outage without a second wait.
  const feed = failed ? ({ ok: false } as const) : await loadFeed("tag feed", (refill) => getTagFeed(name, { cursor: refill ?? cursor }));
  return <Feed feed={feed} older={Boolean(cursor)} newestHref={newestHref} emptyCopy={emptyCopy} />;
}

/** The tag's TAG coin: its address (linked to Basescan) and when it was minted. */
function CoinFacts({ coin }: { coin: NonNullable<TagInfo["coin"]> }) {
  const href = basescanTokenUrl(coin.address);
  const short = shortAddress(coin.address);
  return (
    <>
      <div>
        <dt>TAG coin</dt>
        <dd>
          {href ? (
            <NewTabLink href={href}>
              <span title={coin.address}>{short}</span>
            </NewTabLink>
          ) : (
            short
          )}
        </dd>
      </div>
      {coin.mintedAt ? (
        <div>
          <dt>Minted</dt>
          <dd>{formatUtcDate(new Date(coin.mintedAt * 1000))}</dd>
        </div>
      ) : null}
    </>
  );
}

/** Records on the channel that carry the tag, counted from every record (shared with /tags). */
async function TagCount({ tagId }: { tagId: string }) {
  const all = await loadSubgraph("tag count", getAllTags);
  const count = all.ok ? all.value.tags.find((t) => t.id === tagId)?.recordCount : undefined;
  if (count === undefined) return null;
  return (
    <div>
      <dt>Records</dt>
      <dd>{count.toLocaleString("en-US")}</dd>
    </div>
  );
}
