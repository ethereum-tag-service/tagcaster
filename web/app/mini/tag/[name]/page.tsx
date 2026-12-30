import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Feed, FeedSkeleton } from "@/components/feed/Feed";
import { FollowButton } from "@/app/mini/FollowButton";
import { MiniHead } from "@/app/mini/MiniShell";
import { BackToFeed } from "@/components/site/BackToFeed";
import { miniPageMetadata, tagImagePath } from "@/lib/site-metadata";
import { getTag, getTagFeed, normalizeMachineName } from "@/lib/subgraph";
import { decodeCursor } from "@/lib/subgraph/cursor";
import { hashtag } from "@/lib/view/format";
import { MINI_LINKS, tagHref } from "@/lib/view/link-scheme";
import { loadFeed, loadSubgraph } from "@/lib/view/load";
import { cursorParam, decodeSegment } from "@/lib/view/params";
import styles from "../../mini.module.css";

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
  return miniPageMetadata(
    name,
    tagHref(machineName),
    tagImagePath(machineName),
    `Farcaster casts tagged ${name}, recorded on the Ethereum Tag Service by Tagcaster.`,
  );
}

/** A tag's casts in the mini app. Hashtags stay in the mini app; taggers open the site. */
export default async function MiniTagPage({ params, searchParams }: Props) {
  const name = decodeSegment((await params).name);
  const cursor = cursorParam((await searchParams).cursor);
  // As on the site tag page: input checks and the tag lookup run before anything streams, so an unknown tag is a
  // real 404.
  if (cursor && !decodeCursor(cursor)) notFound();
  try {
    normalizeMachineName(name);
  } catch {
    notFound();
  }
  const tag = await loadSubgraph("tag", () => getTag(name));
  // No such tag: a 404 (not-found.tsx here shows 'No casts yet' when the person follows it). An outage (!tag.ok) is
  // never a 404: the page renders with the feed's error state.
  if (tag.ok && !tag.value) notFound();
  const info = tag.ok ? tag.value : null;
  const machineName = info?.machineName ?? name;
  const display = hashtag(info?.displayVersion ?? name);

  return (
    <main id="main" className={styles.main}>
      <MiniHead>
        <BackToFeed className={styles.back} href={MINI_LINKS.home} label="Home" />
      </MiniHead>
      <h1 className={`${styles.title} ${styles.tagTitle}`}>{display}</h1>
      <p className={styles.tagSubtitle}>Casts tagged with {display} on Farcaster</p>
      {/* Shown on an outage too: the follow API does not depend on the subgraph. */}
      <FollowButton tag={{ display: display.slice(1), machineName }} />
      <section aria-label={`Casts tagged ${display}`} className={styles.feed}>
        <Suspense key={cursor ?? ""} fallback={<FeedSkeleton />}>
          <TagFeed
            name={name}
            cursor={cursor}
            newestHref={MINI_LINKS.tagHref(machineName)}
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
  const feed = failed
    ? ({ ok: false } as const)
    : await loadFeed("mini tag feed", (refill) => getTagFeed(name, { cursor: refill ?? cursor }), MINI_LINKS);
  return <Feed feed={feed} older={Boolean(cursor)} newestHref={newestHref} emptyCopy={emptyCopy} buttonClassName={styles.feedButton} />;
}
