import { useId, type ReactNode } from "react";
import { CoinMark, COIN_LABEL } from "@/components/site/CoinMark";
import { segmentCastText } from "@/lib/hashtags";
import styles from "./CastCard.module.css";
import {
  avatarColor,
  dateFromUnixSeconds,
  formatRelative,
  formatUtc,
  hostOf,
  initialOf,
  isPlayableVideo,
  parseIso,
  safeHttpUrl,
  shortAddress,
} from "./format";
import type { CastAuthor, CastCardProps, Embed, FoundCast } from "./types";

/** rel for links whose target comes from cast content. */
const UGC_REL = "noopener noreferrer nofollow ugc";

const UNAVAILABLE_COPY = {
  not_found: "This cast isn't available on Farcaster. Its author may have deleted it. The onchain record remains.",
  fetch_failed: "Couldn't load this cast from Farcaster right now. The onchain record is below.",
} as const;

/** Screen-reader note for target=_blank links. */
function NewTab() {
  return <span className={styles.srOnly}> (opens in new tab)</span>;
}

/** Footer link; renders nothing when the URL is missing or not http(s). */
function ExternalLink({ href, children }: { href: string | null; children: ReactNode }) {
  const safe = safeHttpUrl(href);
  if (!safe) return null;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer">
      {children}
      <span aria-hidden="true"> ↗</span>
      <NewTab />
    </a>
  );
}

/** The full UTC time; with `now`, the short age, the full time in the title. */
function Time({ date, now }: { date: Date; now?: number }) {
  if (now === undefined) return <time dateTime={date.toISOString()}>{formatUtc(date)}</time>;
  return (
    <time dateTime={date.toISOString()} title={formatUtc(date)}>
      {formatRelative(date, now)}
    </time>
  );
}

/** "· time", linked when href is set; nothing when there is no valid date. */
function When({ date, href, now }: { date: Date | null; href?: string | null; now?: number }) {
  if (!date) return null;
  return (
    <span className={styles.when}>
      <span aria-hidden="true">· </span>
      {href ? (
        <a className={styles.muted} href={href} target="_blank" rel="noopener noreferrer">
          <Time date={date} now={now} />
          <NewTab />
        </a>
      ) : (
        <Time date={date} now={now} />
      )}
    </span>
  );
}

function Avatar({ author }: { author: CastAuthor | null }) {
  // Plain <img>, not next/image: avatars come from arbitrary Farcaster hosts (owner decision).
  const src = safeHttpUrl(author?.pfpUrl);
  if (author && src) {
    // eslint-disable-next-line @next/next/no-img-element -- remote pfp hosts; no image optimization by design
    return <img className={styles.avatar} src={src} alt="" loading="lazy" decoding="async" width={44} height={44} />;
  }
  const seed = author ? author.username : "";
  return (
    <span
      className={`${styles.avatar} ${styles.avatarFallback}`}
      style={author ? { backgroundColor: avatarColor(seed) } : undefined}
      aria-hidden="true"
    >
      {author ? initialOf(author.displayName || author.username) : "?"}
    </span>
  );
}

function CastText({ text, tags, tagHref }: { text: string; tags: CastCardProps["tags"]; tagHref: CastCardProps["tagHref"] }) {
  const segments = segmentCastText(
    text,
    tags.map((t) => t.machineName),
  );
  return (
    <p className={styles.text}>
      {segments.map((segment, i) => {
        switch (segment.kind) {
          case "text":
            return segment.text;
          case "hashtag":
            return (
              <a key={i} className={styles.hashtag} href={tagHref(segment.machineName)}>
                {segment.text}
              </a>
            );
          case "url":
            return (
              <a key={i} href={segment.href} target="_blank" rel={UGC_REL}>
                {segment.text}
                <NewTab />
              </a>
            );
          case "mention":
            return (
              <a key={i} className={styles.mention} href={`https://farcaster.xyz/${encodeURIComponent(segment.username)}`} target="_blank" rel={UGC_REL}>
                {segment.text}
                <NewTab />
              </a>
            );
        }
      })}
    </p>
  );
}

function EmbedView({ embed }: { embed: Embed }) {
  switch (embed.kind) {
    case "image": {
      const src = safeHttpUrl(embed.url);
      if (!src) return null;
      return (
        // eslint-disable-next-line @next/next/no-img-element -- cast images come from arbitrary hosts; no image optimization by design
        <img className={styles.image} src={src} alt="Image attached to the cast" loading="lazy" decoding="async" />
      );
    }
    case "video": {
      const src = safeHttpUrl(embed.url);
      if (!src) return null;
      if (isPlayableVideo(src)) {
        return (
          <video className={styles.video} src={src} controls preload="none" aria-label="Video attached to the cast">
            <a href={src} target="_blank" rel={UGC_REL}>
              Video attached to the cast
              <NewTab />
            </a>
          </video>
        );
      }
      return (
        <a className={styles.preview} href={src} target="_blank" rel={UGC_REL}>
          <span className={styles.previewSite}>{hostOf(src)}</span>
          <span className={styles.previewTitle}>Video attached to the cast</span>
          <NewTab />
        </a>
      );
    }
    case "link": {
      const href = safeHttpUrl(embed.url);
      if (!href) return null;
      const imageSrc = safeHttpUrl(embed.imageUrl);
      return (
        <a className={styles.preview} href={href} target="_blank" rel={UGC_REL}>
          {imageSrc ? (
            // eslint-disable-next-line @next/next/no-img-element -- link preview images come from arbitrary hosts; no image optimization by design
            <img className={styles.previewImage} src={imageSrc} alt="" loading="lazy" decoding="async" />
          ) : null}
          <span className={styles.previewSite}>{embed.siteName || hostOf(href)}</span>
          <span className={styles.previewTitle}>{embed.title || href}</span>
          <NewTab />
        </a>
      );
    }
    case "cast": {
      const href = safeHttpUrl(embed.url);
      return (
        <blockquote className={styles.quote}>
          <p className={styles.quoteHeader}>
            {embed.author ? (
              <>
                <span className={styles.quoteName}>{embed.author.displayName || embed.author.username}</span>{" "}
                <span className={styles.muted}>@{embed.author.username}</span>
              </>
            ) : (
              <span className={styles.muted}>Quoted cast {shortAddress(embed.hash)}</span>
            )}
          </p>
          {embed.text ? <p className={styles.quoteText}>{embed.text}</p> : null}
          {href ? (
            <a className={styles.quoteLink} href={href} target="_blank" rel="noopener noreferrer">
              View quoted cast<span aria-hidden="true"> ↗</span>
              <NewTab />
            </a>
          ) : null}
        </blockquote>
      );
    }
  }
}

function FoundHeader({
  cast,
  nameId,
  recordDate,
  taggerHref,
  farcaster,
  now,
}: {
  cast: FoundCast;
  nameId: string;
  recordDate: Date | null;
  taggerHref: string;
  farcaster: string | null;
  now?: number;
}) {
  const castDate = parseIso(cast.timestamp) ?? recordDate;
  const name = cast.author.displayName || cast.author.username;
  return (
    <header className={styles.header}>
      <a className={styles.name} href={taggerHref} id={nameId}>
        {name}
      </a>
      <span className={styles.muted}>@{cast.author.username}</span>
      <When date={castDate} href={farcaster} now={now} />
    </header>
  );
}

/** Tags with duplicate machine names (compared lowercased) removed; first one wins. */
function uniqueTags(tags: CastCardProps["tags"]): CastCardProps["tags"] {
  const seen = new Set<string>();
  return tags.filter((t) => {
    const key = t.machineName.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** One tagging record: the cast (or why it can't be shown) and its onchain tags. */
export function CastCard({ tags, tagger, recordTime, links, tagHref, taggerHref, cast, now, linksAlign }: CastCardProps) {
  const nameId = useId();
  const recordDate = dateFromUnixSeconds(recordTime);
  const found = cast.state === "found" ? cast : null;
  const farcaster = safeHttpUrl(links.farcaster);

  return (
    <article
      aria-labelledby={nameId}
      className={styles.card}
      data-state={cast.state}
      data-reason={cast.state === "unavailable" ? cast.reason : undefined}
      data-stale={found?.stale ? "true" : undefined}
    >
      <Avatar author={found ? found.author : null} />
      <div className={styles.body}>
        {cast.state === "found" ? (
          <>
            <FoundHeader cast={cast} nameId={nameId} recordDate={recordDate} taggerHref={taggerHref} farcaster={farcaster} now={now} />
            {cast.text ? <CastText text={cast.text} tags={tags} tagHref={tagHref} /> : null}
            {cast.embeds.length > 0 ? (
              <div className={styles.embeds}>
                {cast.embeds.map((embed, i) => (
                  <EmbedView key={i} embed={embed} />
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <header className={styles.header}>
              <a className={`${styles.name} ${styles.mono}`} href={taggerHref} title={tagger} id={nameId}>
                {shortAddress(tagger)}
              </a>
              <When date={recordDate} now={now} />
            </header>
            <p className={styles.unavailable}>{UNAVAILABLE_COPY[cast.reason]}</p>
          </>
        )}

        <footer className={styles.footer}>
          <span className={styles.muted}>Tagged onchain</span>
          <ul className={styles.chips}>
            {uniqueTags(tags).map((t) => (
              <li key={t.machineName}>
                <a
                  className={t.hasCoin ? `${styles.chip} ${styles.chipCoin}` : styles.chip}
                  href={tagHref(t.machineName)}
                  title={t.hasCoin ? COIN_LABEL : undefined}
                >
                  {t.hasCoin ? <CoinMark className={styles.chipMark} /> : null}
                  {t.display.startsWith("#") ? t.display : `#${t.display}`}
                  {t.hasCoin ? <span className="sr-only">{`, ${COIN_LABEL.toLowerCase()}`}</span> : null}
                </a>
              </li>
            ))}
          </ul>
          <span className={linksAlign === "start" ? `${styles.links} ${styles.linksStart}` : styles.links}>
            <ExternalLink href={links.etscan}>Tagscan</ExternalLink>
            <ExternalLink href={links.tx}>Tx</ExternalLink>
            <ExternalLink href={farcaster}>Farcaster</ExternalLink>
          </span>
        </footer>
      </div>
    </article>
  );
}

/** Placeholder card for loading states. Hidden from assistive tech; mark the container aria-busy. */
export function CastCardSkeleton() {
  return (
    <div className={`${styles.card} ${styles.skeleton}`} aria-hidden="true" data-skeleton="true">
      <span className={`${styles.avatar} ${styles.bone}`} />
      <div className={styles.body}>
        <span className={styles.bone} style={{ width: "40%", height: "1em" }} />
        <span className={styles.bone} style={{ width: "100%", height: "1em" }} />
        <span className={styles.bone} style={{ width: "85%", height: "1em" }} />
        <span className={styles.bone} style={{ width: "55%", height: "1.4em", marginTop: 8 }} />
      </div>
    </div>
  );
}
