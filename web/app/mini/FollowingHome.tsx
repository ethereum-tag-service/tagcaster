"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CastCard } from "@/components/cast-card";
import { hiddenDeletedCopy, SUBGRAPH_ERROR_COPY } from "@/components/feed/Feed";
import feedStyles from "@/components/feed/Feed.module.css";
import { miniApiClient, type MiniApiClient } from "@/lib/mini/api-client";
import {
  appendCards,
  loadFollowing,
  matchedLabel,
  withoutUnfollowed,
  type FollowedTag,
  type FollowingCard,
  type FollowingResponse,
} from "@/lib/mini/following";
import { sendToggle } from "@/lib/mini/follows";
import { miniTagHref } from "@/lib/view/link-scheme";
import styles from "./following.module.css";
import mini from "./mini.module.css";

export const FOLLOW_PROMPT_COPY = "Follow tags to see their casts here. Open a tag below to follow it.";
export const NO_CASTS_COPY = "No casts with the tags you follow yet.";
export const NO_TAG_CASTS_COPY = "No casts with this tag yet.";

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
 * The slim home. Inside Farcaster with at least one follow it opens on the Following timeline: one list across the
 * followed tags, newest first, each cast labelled with the followed tags it carries. A row of the followed tags
 * filters the timeline to one tag (state on this page, not a URL) or unfollows one (at once, put back with the API's
 * message if that fails). A tab leads to the top tags. With no follows, outside Farcaster, or when the follow list
 * can't be read, it shows the top tags (`topTags`, server-rendered) as before.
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
        setRowMessage(result.message);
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

  return (
    <>
      {hasFollows ? (
        <div className={styles.tabs} role="group" aria-label="Home view">
          <button type="button" className={styles.tab} aria-pressed={view === "following"} onClick={() => setTab("following")}>
            Following
          </button>
          <button type="button" className={styles.tab} aria-pressed={view === "top"} onClick={() => setTab("top")}>
            Top tags
          </button>
        </div>
      ) : null}

      {view === "checking" ? (
        <p className={mini.quiet} aria-busy="true">
          Loading…
        </p>
      ) : null}

      {view === "following" ? (
        <section aria-labelledby="following-title">
          <h1 id="following-title" className={mini.title}>
            Following
          </h1>
          <div className={styles.row} role="group" aria-label="Tags you follow">
            <button type="button" className={styles.chip} aria-pressed={filter === null} onClick={() => choose(null)}>
              All
            </button>
            {shown.map((f) => (
              <span key={f.tag} className={styles.followed}>
                <button type="button" className={styles.chip} aria-pressed={filter === f.tag} onClick={() => choose(f.tag)}>
                  #{f.display}
                </button>
                <button type="button" className={styles.unfollow} aria-label={`Unfollow #${f.display}`} onClick={() => unfollow(f)}>
                  <span aria-hidden="true">×</span>
                </button>
              </span>
            ))}
          </div>
          {/* Always rendered, so a failed unfollow is announced when its message appears. */}
          <p className={styles.message} role="status" aria-live="polite">
            {rowMessage}
          </p>
          <TimelineView timeline={timeline} follows={follows} filtered={filter !== null} onOlder={loadOlder} />
        </section>
      ) : null}

      <div hidden={view !== "top"}>
        <h1 className={mini.title}>Top tags</h1>
        {home.kind === "signed_in" && follows.length === 0 ? <p className={styles.prompt}>{FOLLOW_PROMPT_COPY}</p> : null}
        {home.kind === "top" && home.message ? <p className={mini.note}>{home.message}</p> : null}
        {topTags}
      </div>
    </>
  );
}

function TimelineView({
  timeline,
  follows,
  filtered,
  onOlder,
}: {
  timeline: Timeline;
  follows: FollowedTag[];
  filtered: boolean;
  onOlder: () => void;
}) {
  if (timeline.kind === "loading") {
    return (
      <p className={feedStyles.state} aria-busy="true">
        Loading casts…
      </p>
    );
  }
  if (timeline.kind === "error") {
    return (
      <p className={`${feedStyles.state} ${feedStyles.error}`} role="alert">
        {timeline.message}
      </p>
    );
  }
  const { cards, nextCursor, hiddenDeleted } = timeline.feed;
  const more = timeline.more;
  const hidden = hiddenDeleted > 0 ? hiddenDeletedCopy(hiddenDeleted) : null;
  return (
    <>
      {cards.length === 0 ? (
        <p className={feedStyles.state}>{hidden ?? (filtered ? NO_TAG_CASTS_COPY : NO_CASTS_COPY)}</p>
      ) : (
        <ol className={feedStyles.list}>
          {cards.map((c) => (
            <li key={c.key}>
              <p className={styles.matched}>{matchedLabel(c.matched, follows)}</p>
              <CastCard {...c.card} tagHref={miniTagHref} />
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
