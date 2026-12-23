import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { avatarColor, initialOf, safeHttpUrl, shortAddress } from "@/components/cast-card/format";
import type { CastAuthor } from "@/components/cast-card/types";
import { Feed, FeedSkeleton } from "@/components/feed/Feed";
import { NewTabLink } from "@/components/site/NewTabLink";
import { etscanUserUrl, farcasterProfileUrl } from "@/lib/links";
import { pageMetadata, taggerImagePath } from "@/lib/site-metadata";
import { getTaggerFeed, normalizeAddress } from "@/lib/subgraph";
import { decodeCursor } from "@/lib/subgraph/cursor";
import { loadFeed } from "@/lib/view/load";
import { cursorParam } from "@/lib/view/params";
import { profileFromCards } from "@/lib/view/profile";
import { taggerHref } from "@/lib/view/record-to-card";
import styles from "../../detail.module.css";
import own from "./tagger.module.css";

// Per request: a subgraph outage cannot fail `next build`.
export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ address: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function validAddress(raw: string): string | null {
  try {
    return normalizeAddress(raw);
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const address = validAddress((await params).address);
  if (!address) return { title: "Tagger not found" };
  return pageMetadata(
    `Tagger ${shortAddress(address)}`,
    taggerHref(address),
    taggerImagePath(address),
    `Farcaster casts tagged by ${address}, recorded on the Ethereum Tag Service by Tagcaster.`,
  );
}

export default async function TaggerPage({ params, searchParams }: Props) {
  const address = validAddress((await params).address);
  const cursor = cursorParam((await searchParams).cursor);
  // Checked before anything streams, so a bad address or cursor is a real 404.
  if (!address) notFound();
  if (cursor && !decodeCursor(cursor)) notFound();

  return (
    <main id="main" className={styles.main}>
      <div className={styles.column}>
        <Suspense key={cursor ?? ""} fallback={<TaggerSkeleton address={address} />}>
          <TaggerContent address={address} cursor={cursor} />
        </Suspense>
      </div>
    </main>
  );
}

async function TaggerContent({ address, cursor }: { address: string; cursor: string | undefined }) {
  const feed = await loadFeed("tagger feed", (refill) => getTaggerFeed(address, { cursor: refill ?? cursor }));
  const author = feed.ok ? profileFromCards(feed.value.cards) : null;
  return (
    <>
      <Profile address={address} author={author} />
      <section aria-label="Casts this tagger tagged">
        <Feed feed={feed} older={Boolean(cursor)} newestHref={taggerHref(address)} />
      </section>
    </>
  );
}

function Profile({ address, author }: { address: string; author: CastAuthor | null }) {
  const etscan = etscanUserUrl(address);
  const profile = author ? farcasterProfileUrl(author.username) : null;
  return (
    <section className={own.profile} aria-labelledby="tagger-name">
      {author ? (
        <div className={own.identity}>
          <ProfileAvatar author={author} />
          <div className={own.names}>
            <h1 id="tagger-name" className={own.name}>
              {author.displayName || author.username}
            </h1>
            <p className={own.username}>@{author.username}</p>
          </div>
        </div>
      ) : (
        <h1 id="tagger-name" className={own.addressTitle}>
          <span className="sr-only">Tagger </span>
          {address}
        </h1>
      )}
      {author ? <p className={own.address}>Tagger {address}</p> : null}
      {profile || etscan ? (
        <div className={own.links}>
          {profile ? <NewTabLink href={profile}>Farcaster profile</NewTabLink> : null}
          {etscan ? <NewTabLink href={etscan}>Tagscan</NewTabLink> : null}
        </div>
      ) : null}
    </section>
  );
}

function ProfileAvatar({ author }: { author: CastAuthor }) {
  // Plain <img> loaded by the browser; the server never fetches avatar URLs.
  const src = safeHttpUrl(author.pfpUrl);
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element -- remote pfp hosts; no image optimization by design
    return <img className={own.avatar} src={src} alt="" width={64} height={64} decoding="async" />;
  }
  return (
    <span
      className={`${own.avatar} ${own.avatarFallback}`}
      style={{ backgroundColor: avatarColor(author.username) }}
      aria-hidden="true"
    >
      {initialOf(author.displayName || author.username)}
    </span>
  );
}

function TaggerSkeleton({ address }: { address: string }) {
  return (
    <>
      <section className={own.profile} aria-labelledby="tagger-name">
        <h1 id="tagger-name" className={own.addressTitle}>
          <span className="sr-only">Tagger </span>
          {address}
        </h1>
      </section>
      <FeedSkeleton />
    </>
  );
}
