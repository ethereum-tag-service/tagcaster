"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CastCard } from "@/components/cast-card";
import { FeedSkeleton, hiddenDeletedCopy, SUBGRAPH_ERROR_COPY } from "@/components/feed/Feed";
import feedStyles from "@/components/feed/Feed.module.css";
import { miniApiClient, type MiniApiClient } from "@/lib/mini/api-client";
import {
  appendCards,
  loadFollowing,
  matchedNames,
  withoutUnfollowed,
  type FollowedTag,
  type FollowingCard,
  type FollowingResponse,
} from "@/lib/mini/following";
import { sendToggle } from "@/lib/mini/follows";
import { miniTagHref } from "@/lib/view/link-scheme";
import styles from "./following.module.css";
import mini from "./mini.module.css";

export const NO_FOLLOWS_TITLE = "Follow a tag";
export const NO_FOLLOWS_COPY = "Casts with the tags you follow will show here. Start with one of the top tags.";
export const OUTSIDE_COPY = "Open Tagcaster in Farcaster to follow tags.";
export const NO_CASTS_TITLE = "No casts yet";
export const NO_CASTS_COPY = "New casts with the tags you follow will show here.";
export const SEE_TOP_TAGS = "See top tags";
export const LOAD_FAILED_TITLE = "Casts didn't load";
export const TRY_AGAIN = "Try again";

/** "Couldn't unfollow #NFT. Try again soon." */
export function unfollowFailedCopy(display: string): string {
  return `Couldn't unfollow #${display}. Try again soon.`;
}

/** "Open the #Base page →": the chosen tag's slim tag page. */
export function openTagPageCopy(display: string): string {
  return `Open the #${display} page`;
}

type Feed = { cards: FollowingCard[]; nextCursor: string | null; hiddenDeleted: number };

type Home =
  /** The SDK or the follow list has not answered yet. */
  | { kind: "checking" }
  /** Top tags only: outside Farcaster, or the follow list could not be read (`message`). */
  | { kind: "top"; message: string | null }
  /** Inside Farcaster with the follow list read. With no follows the top tags show, with the follow prompt. */
  | { kind: "signed_in" };

type Timeline =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; feed: Feed; more: "idle" | "loading" | { error: string } };

/**
 * The slim home. Inside Farcaster with at least one follow it opens on the Following tab: one timeline across the
 * followed tags, newest first, each cast labelled "You follow #Base". A row of the followed tags (one line, scrolls
 * sideways) filters the timeline to one tag (state on this page, not a URL) and links to that tag's page; the chosen
 * chip's × unfollows it (at once, put back with a message if that fails). The Top tags tab shows the top tags. With no
 * follows ("Follow a tag"), outside Farcaster, or when the follow list can't be read, it shows the top tags
 * (`topTags`, server-rendered) without tabs.
 *
 * The timeline loads from GET /api/following, which reads the person's follows on the server; this page is the same
 * for everyone and holds nothing personal until that call answers.
 */
export function FollowingHome({ topTags, client = miniApiClient() }: { topTags: ReactNode; client?: MiniApiClient }) {
  const [home, setHome] = useState<Home>({ kind: "checking" });
  const [follows, setFollows] = useState<FollowedTag[]>([]);
  const [unfollowing, setUnfollowing] = useState<ReadonlySet<string>>(new Set());
  const [rowMessage, setRowMessage] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [tab, setTab] = useState<"following" | "top">("following");
  const [timeline, setTimeline] = useState<Timeline>({ kind: "loading" });
  // The clock for the cards' short ages ("12m"), read when a page arrives, not on every render.
  const [now, setNow] = useState(() => Date.now());
  // Each newest-page load gets a number; an answer for an older number (a filter changed since) is dropped.
  const load = useRef(0);
  // The follow list as of the last change, for an unfollow's answer.
  const followsRef = useRef<FollowedTag[]>([]);
  useEffect(() => {
    followsRef.current = follows;
  }, [follows]);
  // The filter now, for answers that arrive after it changed (an unfollow's).
  const filterRef = useRef<string | null>(null);
  // Tags unfollowed on this page. Any answer may have been read before the unfollow (the server reads the list per
  // request), so they are taken out of every answer: the row and the cards. This page cannot follow a tag again (that
  // is on the tag page, a new page load of the home), so the set only grows while it is shown.
  const unfollowed = useRef<Set<string>>(new Set());

  const applyFirst = useCallback((data: FollowingResponse) => {
    setFollows(data.follows.filter((f) => !unfollowed.current.has(f.tag)));
    setNow(Date.now());
    setTimeline(
      data.feed
        ? { kind: "ready", feed: { ...data.feed, cards: withoutUnfollowed(data.feed.cards, unfollowed.current) }, more: "idle" }
        : { kind: "error", message: SUBGRAPH_ERROR_COPY },
    );
  }, []);

  const loadNewest = useCallback(
    (tag: string | null) => {
      const n = ++load.current;
      setTimeline({ kind: "loading" });
      void loadFollowing(client, { tag }).then((result) => {
        if (n !== load.current) return;
        if (result.ok) applyFirst(result.data);
        else setTimeline({ kind: "error", message: result.message });
      });
    },
    [client, applyFirst],
  );

  useEffect(() => {
    let cancelled = false;
    const n = ++load.current;
    void (async () => {
      if (!(await client.available())) {
        if (!cancelled) setHome({ kind: "top", message: null });
        return;
      }
      // A cleaned-up effect (StrictMode runs effects twice) sends nothing.
      if (cancelled) return;
      const result = await loadFollowing(client);
      if (cancelled || n !== load.current) return;
      if (!result.ok) {
        setHome(result.code === "outside_farcaster" ? { kind: "top", message: null } : { kind: "top", message: result.message });
        return;
      }
      applyFirst(result.data);
      setHome({ kind: "signed_in" });
    })();
    return () => {
      cancelled = true;
    };
  }, [client, applyFirst]);

  const loadOlder = () => {
    if (timeline.kind !== "ready" || timeline.more === "loading" || !timeline.feed.nextCursor) return;
    const n = load.current;
    const cursor = timeline.feed.nextCursor;
    setTimeline({ ...timeline, more: "loading" });
    void loadFollowing(client, { cursor, tag: filter }).then((result) => {
      if (n !== load.current) return;
      setNow(Date.now());
      setTimeline((current) => {
        if (current.kind !== "ready") return current;
        if (!result.ok) return { ...current, more: { error: result.message } };
        if (!result.data.feed) return { ...current, more: { error: SUBGRAPH_ERROR_COPY } };
        // Only tags unfollowed here are removed: a tag followed elsewhere since keeps its casts, as the cursor moves on.
        const older = withoutUnfollowed(result.data.feed.cards, unfollowed.current);
        return {
          kind: "ready",
          more: "idle",
          feed: {
            cards: appendCards(current.feed.cards, older),
            nextCursor: result.data.feed.nextCursor,
            hiddenDeleted: current.feed.hiddenDeleted + result.data.feed.hiddenDeleted,
          },
        };
      });
    });
  };

  const choose = (tag: string | null) => {
    if (tag === filterRef.current) return;
    filterRef.current = tag;
    setFilter(tag);
    loadNewest(tag);
  };

  const unfollow = (f: FollowedTag) => {
    if (unfollowing.has(f.tag)) return;
    setRowMessage(null);
    setUnfollowing((s) => new Set(s).add(f.tag));
    void sendToggle(client, "unfollow", { display: f.display, machineName: f.tag }).then((result) => {
      setUnfollowing((s) => {
        const next = new Set(s);
        next.delete(f.tag);
        return next;
      });
      if (!result.ok) {
        setRowMessage(unfollowFailedCopy(f.display));
        return;
      }
      unfollowed.current.add(f.tag);
      const remaining = followsRef.current.filter((x) => x.tag !== f.tag);
      followsRef.current = remaining;
      setFollows(remaining);
      setTimeline((current) =>
        current.kind === "ready"
          ? { ...current, feed: { ...current.feed, cards: withoutUnfollowed(current.feed.cards, unfollowed.current) } }
          : current,
      );
      // The filter as it is now: a tag chosen while the DELETE was out stays chosen.
      if (filterRef.current === f.tag) {
        filterRef.current = null;
        setFilter(null);
        if (remaining.length > 0) loadNewest(null);
      }
    });
  };

  const shown = follows.filter((f) => !unfollowing.has(f.tag));
  const hasFollows = home.kind === "signed_in" && follows.length > 0;
  const view = home.kind === "checking" ? "checking" : hasFollows ? tab : "top";
  const chosen = filter === null ? null : (follows.find((f) => f.tag === filter) ?? null);

  return (
    <>
      {hasFollows ? (
        <div className={styles.tabs} role="tablist" aria-label="Home">
          <button
            type="button"
            role="tab"
            id="home-tab-following"
            aria-controls="home-panel-following"
            aria-selected={view === "following"}
            className={styles.tab}
            onClick={() => setTab("following")}
          >
            Following
          </button>
          <button
            type="button"
            role="tab"
            id="home-tab-top"
            aria-controls="home-panel-top"
            aria-selected={view === "top"}
            className={styles.tab}
            onClick={() => setTab("top")}
          >
            Top tags
          </button>
        </div>
      ) : null}

      {view === "checking" ? <FeedSkeleton count={3} /> : null}

      {view === "following" ? (
        <section role="tabpanel" id="home-panel-following" aria-labelledby="home-tab-following">
          <h1 className="sr-only">Following</h1>
          <div className={styles.row} role="group" aria-label="Tags you follow">
            <button type="button" className={styles.chip} aria-pressed={filter === null} onClick={() => choose(null)}>
              All
            </button>
            {shown.map((f) =>
              f.tag === filter ? (
                // The chosen chip carries the ×: unfollow is one tap from the tag being looked at, never from the others.
                <span key={f.tag} className={`${styles.chip} ${styles.chosen}`}>
                  <button type="button" className={styles.chipLabel} aria-pressed onClick={() => choose(f.tag)}>
                    #{f.display}
                  </button>
                  <button type="button" className={styles.unfollow} aria-label={`Unfollow #${f.display}`} onClick={() => unfollow(f)}>
                    <span aria-hidden="true">×</span>
                  </button>
                </span>
              ) : (
                <button key={f.tag} type="button" className={styles.chip} aria-pressed={false} onClick={() => choose(f.tag)}>
                  #{f.display}
                </button>
              ),
            )}
          </div>
          {/* Always rendered, so a failed unfollow is announced when its message appears. */}
          <p className={styles.message} role="status" aria-live="polite">
            {rowMessage}
          </p>
          {chosen && !unfollowing.has(chosen.tag) ? (
            <a className={styles.tagPage} href={miniTagHref(chosen.tag)}>
              {openTagPageCopy(chosen.display)} <span aria-hidden="true">→</span>
            </a>
          ) : null}
          <div className={styles.timeline}>
            <TimelineView
              timeline={timeline}
              follows={follows}
              now={now}
              onOlder={loadOlder}
              onRetry={() => loadNewest(filterRef.current)}
              onSeeTopTags={() => setTab("top")}
            />
          </div>
        </section>
      ) : null}

      <div
        hidden={view !== "top"}
        role={hasFollows ? "tabpanel" : undefined}
        id="home-panel-top"
        aria-labelledby={hasFollows ? "home-tab-top" : undefined}
        className={hasFollows ? styles.topPanel : undefined}
      >
        {hasFollows ? (
          <h1 className="sr-only">Top tags</h1>
        ) : home.kind === "signed_in" ? (
          <>
            <h1 className={mini.title}>{NO_FOLLOWS_TITLE}</h1>
            <p className={styles.intro}>{NO_FOLLOWS_COPY}</p>
          </>
        ) : (
          <>
            <h1 className={mini.title}>Top tags</h1>
            {home.kind === "top" ? <p className={styles.intro}>{home.message ?? OUTSIDE_COPY}</p> : null}
          </>
        )}
        {topTags}
      </div>
    </>
  );
}

function TimelineView({
  timeline,
  follows,
  now,
  onOlder,
  onRetry,
  onSeeTopTags,
}: {
  timeline: Timeline;
  follows: FollowedTag[];
  now: number;
  onOlder: () => void;
  onRetry: () => void;
  onSeeTopTags: () => void;
}) {
  if (timeline.kind === "loading") return <FeedSkeleton count={3} />;
  if (timeline.kind === "error") {
    return (
      <div className={styles.state} role="alert">
        <h2 className={styles.stateTitle}>{LOAD_FAILED_TITLE}</h2>
        <p className={styles.stateText}>{timeline.message}</p>
        <button type="button" className={feedStyles.button} onClick={onRetry}>
          {TRY_AGAIN}
        </button>
      </div>
    );
  }
  const { cards, nextCursor, hiddenDeleted } = timeline.feed;
  const more = timeline.more;
  const hidden = hiddenDeleted > 0 ? hiddenDeletedCopy(hiddenDeleted) : null;
  return (
    <>
      {cards.length === 0 ? (
        hidden ? (
          <p className={feedStyles.state}>{hidden}</p>
        ) : (
          <div className={styles.state}>
            <h2 className={styles.stateTitle}>{NO_CASTS_TITLE}</h2>
            <p className={styles.stateText}>{NO_CASTS_COPY}</p>
            <button type="button" className={feedStyles.button} onClick={onSeeTopTags}>
              {SEE_TOP_TAGS}
            </button>
          </div>
        )
      ) : (
        <ol className={feedStyles.list}>
          {cards.map((c) => (
            <li key={c.key}>
              {/* Reads as matchedLabel: "You follow #onchain and #Base", the tags in bold. */}
              <p className={styles.matched}>
                You follow{" "}
                {matchedNames(c.matched, follows).map((name, i, all) => (
                  <span key={name}>
                    {i > 0 ? (i === all.length - 1 ? " and " : ", ") : null}
                    <strong className={styles.matchedTag}>{name}</strong>
                  </span>
                ))}
              </p>
              <CastCard {...c.card} tagHref={miniTagHref} now={now} linksAlign="start" />
            </li>
          ))}
        </ol>
      )}
      {cards.length > 0 && hidden ? <p className={feedStyles.note}>{hidden}</p> : null}
      {nextCursor ? (
        <div className={feedStyles.more}>
          <button
            type="button"
            className={feedStyles.button}
            onClick={onOlder}
            disabled={more === "loading"}
            aria-busy={more === "loading" || undefined}
          >
            {more === "loading" ? "Loading…" : "Load older casts"}
          </button>
        </div>
      ) : null}
      {typeof more === "object" ? (
        <p className={feedStyles.note} role="alert">
          {more.error}
        </p>
      ) : null}
    </>
  );
}
