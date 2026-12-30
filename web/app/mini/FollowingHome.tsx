"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { sendToggle, type FollowAction } from "@/lib/mini/follows";
import { readHomePlace, writeHomePlace } from "@/lib/mini/home-place";
import { homeTabParam, miniTagHref } from "@/lib/view/link-scheme";
import styles from "./following.module.css";
import mini from "./mini.module.css";
import { ChipRow } from "./ChipRow";
import { InfoLink, MiniHead, SEE_TOP_TAGS } from "./MiniShell";
import { HomeFollowsContext, type HomeFollows } from "./TopTagFollow";

export const NO_FOLLOWS_TITLE = "Follow a tag";
/** Farcaster web, not signed in: the button that asks for sign-in (tagcaster-88r.51). */
export const SIGN_IN_COPY = "Sign in to see your tags";
export const OUTSIDE_COPY = "Open Tagcaster in Farcaster to follow tags.";
export const NO_CASTS_TITLE = "No casts yet";
export const NO_CASTS_COPY = "New casts with the tags you follow will show here.";
export { SEE_TOP_TAGS };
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

/** An element's top on screen, or null while it is not rendered (in a hidden panel): nothing to keep in place then. */
function positionOf(el: HTMLElement | null): number | null {
  return el && el.getClientRects().length > 0 ? el.getBoundingClientRect().top : null;
}

/** A follow or unfollow sent and not answered yet. `display`: the tag as shown (for a chip while a follow is out). */
type Pending = { action: FollowAction; display: string };

type Home =
  /** The SDK or the follow list has not answered yet. */
  | { kind: "checking" }
  /** Top tags only: outside Farcaster, or the follow list could not be read (`message`). */
  | { kind: "top"; message: string | null }
  /** Farcaster web, not signed in (tagcaster-88r.51): "Follow a tag", the sign-in button, the top tags with Follow. */
  | { kind: "signed_out" }
  /** Inside Farcaster with the follow list read. With no follows the top tags show, under "Follow a tag". */
  | { kind: "signed_in" };

/**
 * `signIn`: the sign-in ended on Farcaster web and a page needs it; a tap on the button signs in. `signIn` is its
 * last failure; `busy` while the sign-in it started is out (the button stays, so focus and its live region stay).
 */
type More = "idle" | "loading" | { error: string } | { signIn: string | null; busy?: boolean };

type Timeline =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "sign_in"; message: string | null; busy?: boolean }
  | { kind: "ready"; feed: Feed; more: More };

/**
 * The slim home. Inside Farcaster with at least one follow it opens on the Following tab: one timeline across the
 * followed tags, newest first, each cast labelled "You follow #Base". A row of the followed tags (one line, scrolls
 * sideways) filters the timeline to one tag (state on this page, not a URL) and links to that tag's page; the chosen
 * chip's × unfollows it (at once, put back with a message if that fails). The Top tags tab shows the top tags. With no
 * follows ("Follow a tag"), outside Farcaster, or when the follow list can't be read, it shows the top tags
 * (`topTags`, server-rendered) without tabs.
 *
 * Signed in, every Top tags row has a Follow / Unfollow button (TopTagFollow), on the no-follows home and on the Top
 * tags tab. Rows and chips share this component's one follow state (HomeFollowsContext): a follow from a row adds the
 * chip and reloads the timeline; an unfollow from either place updates both. A first follow from the no-follows home
 * brings the tabs with Top tags chosen, and the list is kept in place.
 *
 * The timeline loads from GET /api/following, which reads the person's follows on the server; this page is the same
 * for everyone and holds nothing personal until that call answers.
 */
export function FollowingHome({ topTags, client = miniApiClient() }: { topTags: ReactNode; client?: MiniApiClient }) {
  const [home, setHome] = useState<Home>({ kind: "checking" });
  // The follow list as last confirmed: the server's answers, corrected by the follows and unfollows made here.
  const [follows, setFollows] = useState<FollowedTag[]>([]);
  // Follows and unfollows sent and not yet answered, by tag. One per tag: taps on a pending tag are ignored.
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(new Map());
  const pendingRef = useRef<ReadonlyMap<string, Pending>>(pending);
  // The chip row's last failure (with its tag), and each Top tags row's.
  const [rowMessage, setRowMessage] = useState<{ tag: string; text: string } | null>(null);
  const [tagMessages, setTagMessages] = useState<ReadonlyMap<string, string>>(new Map());
  const [filter, setFilter] = useState<string | null>(null);
  const [tab, setTab] = useState<"following" | "top">("following");
  // Whether the URL asked for Top tags (`?tab=top`); null until read, once, after mount.
  const askedTop = useRef<boolean | null>(null);
  // After a first follow from the no-follows home, its title stays under the tabs until the person leaves the Top
  // tags tab, so the list only moves down (by the tabs) and the scroll can make up for it.
  const [keepIntro, setKeepIntro] = useState(false);
  // The signed-out home's sign-in button (Farcaster web): a sign-in it started is out, and its last failure.
  const [signingIn, setSigningIn] = useState(false);
  const signingInRef = useRef(false);
  const [signInMessage, setSignInMessage] = useState<string | null>(null);
  const signInRef = useRef<HTMLButtonElement>(null);
  // Where focus goes once a sign-in from a sign-in button has shown what it was for (the button is gone then).
  const focusTab = useRef(false);
  // A Follow was tapped on the signed-out home: when the sign-in lands, the person stays on the list with that row
  // in place (Top tags, the title kept), whatever answers first and whether the follow worked.
  const followedSignedOut = useRef(false);
  const homeRef = useRef<Home>(home);
  useEffect(() => {
    homeRef.current = home;
  }, [home]);
  // Height kept above the Top tags list when the list moved up by more than the page could scroll (near the top of
  // the page). Taken back when the list next moves down; cleared when the person changes tabs.
  const [reserve, setReserve] = useState(0);
  // Height added below the Top tags list when the list moved down by more than the page could scroll (a short page,
  // such as a tag search with few results, tagcaster-88r.49), and the scroll still owed once it is there. Cleared
  // when the person changes tabs.
  const [tail, setTail] = useState(0);
  const owedScroll = useRef(0);
  const [timeline, setTimeline] = useState<Timeline>({ kind: "loading" });
  const timelineRef = useRef<Timeline>(timeline);
  useEffect(() => {
    timelineRef.current = timeline;
  }, [timeline]);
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
  // What this page last confirmed for each tag it followed or unfollowed. Any GET answer may have been read before
  // that change (the server reads the list per request), so every answer is corrected by it: a tag unfollowed here
  // is taken out of the list and the cards; a tag followed here is kept in the list. A tag is in at most one of the
  // two sets, the one of its latest confirmed change (follow, unfollow, follow again: followed).
  const unfollowed = useRef<Set<string>>(new Set());
  const followedHere = useRef<Map<string, FollowedTag>>(new Map());
  // Where the Top tags list sat before a change that adds or removes the tabs above it (see the layout effect).
  const listRef = useRef<HTMLDivElement>(null);
  const topPanelRef = useRef<HTMLDivElement>(null);
  const listTop = useRef<number | null>(null);
  // Focus targets for when the focused control goes away: the All chip (after a chip's ×), the no-follows title
  // (after the last unfollow from the Following tab).
  const allRef = useRef<HTMLButtonElement>(null);
  const followingRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focusTitle = useRef(false);

  const listPosition = () => positionOf(listRef.current);

  const applyFirst = useCallback((data: FollowingResponse) => {
    const server = data.follows.filter((f) => !unfollowed.current.has(f.tag));
    const missing = [...followedHere.current.values()].filter((f) => !server.some((s) => s.tag === f.tag));
    setFollows([...server, ...missing]);
    setNow(Date.now());
    setTimeline(
      data.feed
        ? { kind: "ready", feed: { ...data.feed, cards: withoutUnfollowed(data.feed.cards, unfollowed.current) }, more: "idle" }
        : { kind: "error", message: SUBGRAPH_ERROR_COPY },
    );
  }, []);

  // `tap`: from the timeline's sign-in button. Without it, a sign-in that ended on Farcaster web shows that button
  // instead of asking (tagcaster-88r.51).
  const loadNewest = useCallback(
    (tag: string | null, tap = false) => {
      // From the timeline's sign-in button: it stays (busy) while the sign-in is out, not swapped for the skeleton.
      const fromButton = tap && timelineRef.current.kind === "sign_in";
      if (fromButton && (timelineRef.current as { busy?: boolean }).busy) return;
      const n = ++load.current;
      setTimeline(fromButton ? { kind: "sign_in", message: null, busy: true } : { kind: "loading" });
      void loadFollowing(client, { tag, tap }).then((result) => {
        if (n !== load.current) return;
        if (result.ok) {
          // The button had focus and goes: the Following tab takes it.
          if (fromButton && document.activeElement?.closest("[data-timeline-sign-in]")) focusTab.current = true;
          applyFirst(result.data);
        } else if (result.code === "sign_in_needed") setTimeline({ kind: "sign_in", message: null });
        else if (tap && result.code === "sign_in_failed") setTimeline({ kind: "sign_in", message: result.message });
        else setTimeline({ kind: "error", message: result.message });
      });
    },
    [client, applyFirst],
  );

  useEffect(() => {
    let cancelled = false;
    const n = ++load.current;
    // `/mini?tab=top` ("See top tags", "Find a tag to follow") asks for Top tags. Read once, never on the server, then
    // dropped from the URL and kept as this entry's tab: Back to this entry finds the tab chosen since, not the query.
    if (askedTop.current === null) {
      askedTop.current = homeTabParam(window.location.search) === "top";
      const url = new URL(window.location.href);
      if (url.searchParams.has("tab")) {
        url.searchParams.delete("tab");
        writeHomePlace(askedTop.current ? { tab: "top" } : {}, `${url.pathname}${url.search}${url.hash}`);
      }
    }
    void (async () => {
      if (!(await client.available())) {
        if (!cancelled) setHome({ kind: "top", message: null });
        return;
      }
      // A cleaned-up effect (StrictMode runs effects twice) sends nothing.
      if (cancelled) return;
      const result = await loadFollowing(client);
      if (cancelled || n !== load.current) return;
      // Farcaster web without a token in memory: nothing asks; the person signs in with a tap.
      if (!result.ok && result.code === "sign_in_needed") {
        setHome({ kind: "signed_out" });
        return;
      }
      if (!result.ok) {
        setHome(result.code === "outside_farcaster" ? { kind: "top", message: null } : { kind: "top", message: result.message });
        return;
      }
      applyFirst(result.data);
      // This entry's tab (chosen here before leaving, or asked for by `?tab=top`); the query alone if history is blocked.
      const placeTab = readHomePlace().tab ?? (askedTop.current ? "top" : undefined);
      if (placeTab) setTab(placeTab);
      setHome({ kind: "signed_in" });
    })();
    return () => {
      cancelled = true;
    };
  }, [client, applyFirst]);

  // `tap`: from the sign-in button that replaces "Load older casts" when the sign-in ended on Farcaster web.
  const loadOlder = (tap = false) => {
    if (timeline.kind !== "ready" || timeline.more === "loading" || !timeline.feed.nextCursor) return;
    const more = timeline.more;
    const fromButton = tap && typeof more === "object" && "signIn" in more;
    if (fromButton && more.busy) return;
    const n = load.current;
    const cursor = timeline.feed.nextCursor;
    // From the sign-in button: it stays (busy), with its live region, while the sign-in is out. On success the same
    // button becomes "Load older casts" again, so focus stays on it.
    setTimeline({ ...timeline, more: fromButton ? { signIn: null, busy: true } : "loading" });
    void loadFollowing(client, { cursor, tag: filter, tap }).then((result) => {
      if (n !== load.current) return;
      setNow(Date.now());
      // The last page came: the button goes, so the Following tab takes its focus.
      if (fromButton && result.ok && result.data.feed && !result.data.feed.nextCursor && document.activeElement?.closest("[data-more-sign-in]")) {
        focusTab.current = true;
      }
      setTimeline((current) => {
        if (current.kind !== "ready") return current;
        if (!result.ok && result.code === "sign_in_needed") return { ...current, more: { signIn: null } };
        if (!result.ok && tap && result.code === "sign_in_failed") return { ...current, more: { signIn: result.message } };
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

  /** A tab chosen by the person. Leaving Top tags drops the kept intro; any change drops the reserved height. */
  const selectTab = (next: "following" | "top") => {
    setTab(next);
    // Kept in this history entry, so Back to the home opens this tab again.
    writeHomePlace({ tab: next });
    setReserve(0);
    setTail(0);
    if (next === "following") setKeepIntro(false);
  };

  /**
   * The signed-out home's "Sign in to see your tags" (Farcaster web). Reads the follow list with a tap, so Farcaster
   * may ask; then shows what a signed-in person sees: Following with follows, else the no-follows home in place.
   * Failed, declined or timed out: the message under the button, and nothing asks again until the next tap. Taps
   * while it is out are ignored (the client shares one sign-in with any Follow tapped meanwhile).
   */
  const signIn = () => {
    if (signingInRef.current) return;
    signingInRef.current = true;
    setSigningIn(true);
    setSignInMessage(null);
    // Only a Follow still out keeps the person on the list; one that failed earlier (declined) no longer counts.
    followedSignedOut.current = pendingRef.current.size > 0;
    const n = ++load.current;
    void loadFollowing(client, { tap: true }).then((result) => {
      signingInRef.current = false;
      setSigningIn(false);
      // Superseded (a follow tapped meanwhile signed in and reloaded): that answer stands.
      if (n !== load.current) return;
      if (!result.ok) {
        setSignInMessage(result.message);
        return;
      }
      enterSignedIn(result.data);
    });
  };

  /**
   * The signed-in home from a follow list read after a sign-in on Farcaster web. From the sign-in button alone:
   * Following with follows (focus on its tab if the button had it), else the no-follows home (focus on the title).
   * After a Follow tapped on the signed-out home (answered or not, worked or not): Top tags as that tap set it, the
   * title kept and the list in place, as after a first follow.
   */
  const enterSignedIn = (data: FollowingResponse) => {
    const hadFocus = !!signInRef.current && document.activeElement === signInRef.current;
    listTop.current = listPosition();
    applyFirst(data);
    if (followedSignedOut.current) {
      if (hadFocus) focusTitle.current = true;
    } else {
      const any = data.follows.some((f) => !unfollowed.current.has(f.tag)) || followedHere.current.size > 0;
      setTab(any ? "following" : "top");
      if (any) writeHomePlace({ tab: "following" });
      setKeepIntro(false);
      if (hadFocus) {
        if (any) focusTab.current = true;
        else focusTitle.current = true;
      }
    }
    setHome({ kind: "signed_in" });
  };

  const setPendingFor = (tag: string, value: Pending | null) => {
    const next = new Map(pendingRef.current);
    if (value) next.set(tag, value);
    else next.delete(tag);
    pendingRef.current = next;
    setPending(next);
  };

  const setTagMessage = (tag: string, message: string | null) =>
    setTagMessages((current) => {
      const next = new Map(current);
      if (message) next.set(tag, message);
      else next.delete(tag);
      return next;
    });

  /**
   * One follow or unfollow, from a chip's × or a Top tags row: shown at once, sent, then kept or put back. Only a tap
   * calls this. Taps on a tag whose request is pending are ignored; different tags can be pending at once.
   */
  const toggle = (tag: { display: string; machineName: string }, action: FollowAction, from: "chip" | "row") => {
    const key = tag.machineName;
    if (pendingRef.current.has(key)) return;
    // This tag's old messages, chip and row, go; other tags' stay.
    setRowMessage((m) => (m?.tag === key ? null : m));
    setTagMessage(key, null);
    // Keep the Top tags list where it is if this adds or removes the tabs above it.
    listTop.current = listPosition();
    if (action === "follow" && homeRef.current.kind === "signed_out") followedSignedOut.current = true;
    // A first follow from the no-follows home: the tabs appear with Top tags chosen (so the person can follow more),
    // above the title, which stays.
    if (action === "follow" && !hasFollows) {
      setTab("top");
      setKeepIntro(true);
      // Kept in this history entry too, so Back to the home opens Top tags with the rows shown here.
      writeHomePlace({ tab: "top" });
    }
    // The × goes away with its chip at once: focus moves to All rather than to the page.
    if (from === "chip") allRef.current?.focus();
    setPendingFor(key, { action, display: tag.display });
    void sendToggle(client, action, tag).then((result) => {
      listTop.current = listPosition();
      setPendingFor(key, null);
      if (!result.ok) {
        if (from === "chip") setRowMessage({ tag: key, text: unfollowFailedCopy(tag.display) });
        else setTagMessage(key, result.message);
        // A pending follow's chip chosen as the filter goes with it: back to All.
        if (action === "follow" && filterRef.current === key) {
          filterRef.current = null;
          setFilter(null);
          if (followsRef.current.length > 0) loadNewest(null);
        }
        // Signed out on Farcaster web, the tap may have signed in before the follow failed (the limit, the network):
        // with a token now held, the list loads without asking and the signed-in home shows, the message kept by the
        // row. Not when the sign-in itself failed: nothing was signed in, and a sign-in from the button that shares it
        // keeps its own answer (its message, or a late approval within its own time).
        if (homeRef.current.kind === "signed_out" && result.code !== "sign_in_failed") {
          const n = ++load.current;
          void loadFollowing(client).then((list) => {
            if (n !== load.current || !list.ok || homeRef.current.kind !== "signed_out") return;
            enterSignedIn(list.data);
          });
        }
        return;
      }
      if (action === "follow") {
        unfollowed.current.delete(key);
        const added = { tag: key, display: tag.display };
        followedHere.current.set(key, added);
        const next = followsRef.current.some((f) => f.tag === key) ? followsRef.current : [...followsRef.current, added];
        followsRef.current = next;
        setFollows(next);
        // A follow from the signed-out home (Farcaster web) signed in on the way: the signed-in home from here on,
        // as after a first follow (the tabs come with Top tags chosen; the list stays where it is).
        // The sign-in button goes with it: if it had focus (tapped while this sign-in was out), the kept title takes it.
        if (signInRef.current && document.activeElement === signInRef.current) focusTitle.current = true;
        setHome((current) => (current.kind === "signed_out" ? { kind: "signed_in" } : current));
        // The new tag's casts: the newest page again, with the filter as it is now.
        loadNewest(filterRef.current);
        return;
      }
      followedHere.current.delete(key);
      unfollowed.current.add(key);
      const remaining = followsRef.current.filter((x) => x.tag !== key);
      followsRef.current = remaining;
      setFollows(remaining);
      const loaded = timelineRef.current;
      const emptied =
        loaded.kind === "ready" &&
        loaded.feed.cards.length > 0 &&
        withoutUnfollowed(loaded.feed.cards, unfollowed.current).length === 0;
      setTimeline((current) =>
        current.kind === "ready"
          ? { ...current, feed: { ...current.feed, cards: withoutUnfollowed(current.feed.cards, unfollowed.current) } }
          : current,
      );
      // The last tag from the Following tab: that panel goes, so focus moves to the no-follows title.
      if (remaining.length === 0 && followingRef.current?.contains(document.activeElement)) focusTitle.current = true;
      // The filter as it is now: a tag chosen while the DELETE was out stays chosen.
      if (filterRef.current === key) {
        filterRef.current = null;
        setFilter(null);
        if (remaining.length > 0) loadNewest(null);
      } else if (emptied && remaining.length > 0) {
        // Every loaded card was this tag's: the newest page again, rather than "No casts yet" over "Load older".
        loadNewest(filterRef.current);
      }
    });
  };

  // Shown now: the confirmed list with pending unfollows taken out and pending follows added at the end.
  const isFollowed = (tag: string) => {
    const p = pending.get(tag);
    return p ? p.action === "follow" : follows.some((f) => f.tag === tag);
  };
  const shown = [
    ...follows.filter((f) => pending.get(f.tag)?.action !== "unfollow"),
    ...[...pending]
      .filter(([tag, p]) => p.action === "follow" && !follows.some((f) => f.tag === tag))
      .map(([tag, p]) => ({ tag, display: p.display })),
  ];
  // The tabs come with the first follow (at the tap) and go only when the last unfollow is confirmed, so a pending
  // unfollow of the last tag does not move the page.
  const hasFollows = home.kind === "signed_in" && (follows.length > 0 || shown.length > 0);
  const view = home.kind === "checking" ? "checking" : hasFollows ? tab : "top";
  const chosen = filter === null ? null : (shown.find((f) => f.tag === filter) ?? null);

  const rowFollows: HomeFollows = {
    // Signed out on Farcaster web the rows show Follow too: a tap signs in, then follows.
    ready: home.kind === "signed_in" || home.kind === "signed_out",
    isFollowed,
    isPending: (tag) => pending.has(tag),
    messageFor: (tag) => tagMessages.get(tag) ?? null,
    toggle: (tag) => toggle(tag, isFollowed(tag.machineName) ? "unfollow" : "follow", "row"),
  };

  // A sign-in button that had focus is gone (the home's, or the timeline's once its page came): the Following tab.
  useLayoutEffect(() => {
    if (!focusTab.current) return;
    focusTab.current = false;
    // No scroll: the paging button sat at the bottom of the timeline; the page stays where it is.
    document.getElementById("home-tab-following")?.focus({ preventScroll: true });
  }, [home, timeline]);

  // After a change that added or removed the tabs (or the no-follows title) above the Top tags list, keep the list,
  // and so the row the person tapped, where it was on screen. Down: take back reserved height first, then scroll; if
  // the page is too short to scroll that far, add the rest below the list and scroll once it is there (the next run,
  // before paint). Up: scroll back as far as the page allows, and reserve the rest above the list. Only when the list
  // was shown before and after (a hidden panel has no position). Every tap and every answer changes `pending`, so
  // this runs after each of them; `listTop` is set only just before those changes.
  useLayoutEffect(() => {
    if (focusTitle.current && titleRef.current) {
      focusTitle.current = false;
      titleRef.current.focus();
    }
    if (owedScroll.current > 0) {
      window.scrollBy(0, owedScroll.current);
      owedScroll.current = 0;
    }
    const before = listTop.current;
    listTop.current = null;
    const after = before === null ? null : positionOf(listRef.current);
    if (before === null || after === null) return;
    const moved = after - before;
    if (moved > 0) {
      const taken = Math.min(reserve, moved);
      if (taken > 0) setReserve(reserve - taken);
      const down = moved - taken;
      if (down > 0) {
        const from = window.scrollY;
        window.scrollBy(0, down);
        const short = down - (window.scrollY - from);
        if (short > 0) {
          // Enough for the page to reach the scroll it needs: the panel's bottom a screen below that point. (A page
          // shorter than the screen is held at the screen's height, so adding only the shortfall would not do.)
          const target = from + down;
          const panel = topPanelRef.current;
          const bottom = panel ? panel.getBoundingClientRect().bottom + window.scrollY : 0;
          owedScroll.current = target - window.scrollY;
          setTail(tail + Math.max(short, Math.ceil(target + window.innerHeight - bottom)));
        }
      }
    } else if (moved < 0) {
      const scrolled = Math.max(moved, -window.scrollY);
      if (scrolled < 0) window.scrollBy(0, scrolled);
      if (scrolled > moved) setReserve(reserve + (scrolled - moved));
    }
    // `home`: a sign-in from the button takes the button away above the list (listTop is set just before).
  }, [pending, reserve, tail, home]);

  return (
    <HomeFollowsContext.Provider value={rowFollows}>
      {/* The first row: the tabs, the page title, or (while checking) nothing yet. The info button is one element for
          every state (below), so it neither moves nor loses keyboard focus when the row changes. */}
      {hasFollows ? (
        <div className={styles.tabsRow}>
          <div className={styles.tabs} role="tablist" aria-label="Home">
            <button
              type="button"
              role="tab"
              id="home-tab-following"
              // Only while that panel is in the page (it is not rendered under Top tags).
              aria-controls={view === "following" ? "home-panel-following" : undefined}
              aria-selected={view === "following"}
              className={styles.tab}
              onClick={() => selectTab("following")}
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
              onClick={() => selectTab("top")}
            >
              Top tags
            </button>
          </div>
        </div>
      ) : null}

      {view === "checking" ? (
        <>
          <MiniHead info={false} />
          <FeedSkeleton count={3} />
        </>
      ) : null}

      {/* Always in this place in the tree: the same element from checking to the final state and across a first or
          last follow. Positioned over the first row's right end (mini.module.css .homeInfo). */}
      <InfoLink className={mini.homeInfo} />

      {view === "following" ? (
        <section ref={followingRef} role="tabpanel" id="home-panel-following" aria-labelledby="home-tab-following">
          <h1 className="sr-only">Following</h1>
          <ChipRow className={styles.row} label="Tags you follow" chosen={filter}>
            <button ref={allRef} type="button" className={styles.chip} aria-pressed={filter === null} onClick={() => choose(null)}>
              All
            </button>
            {shown.map((f) => (
              // One element per tag, chosen or not, with its label button always mounted: choosing a pill by keyboard
              // keeps focus on it. The chosen pill adds the ×: unfollow is one tap from the tag being looked at.
              <span key={f.tag} className={`${styles.chip} ${styles.tagChip}${f.tag === filter ? ` ${styles.chosen}` : ""}`}>
                <button type="button" className={styles.chipLabel} aria-pressed={f.tag === filter} onClick={() => choose(f.tag)}>
                  #{f.display}
                </button>
                {f.tag === filter ? (
                  <button
                    type="button"
                    className={styles.unfollow}
                    aria-label={`Unfollow #${f.display}`}
                    onClick={() => toggle({ display: f.display, machineName: f.tag }, "unfollow", "chip")}
                  >
                    <span aria-hidden="true">×</span>
                  </button>
                ) : null}
              </span>
            ))}
          </ChipRow>
          {/* Always rendered, so a failed unfollow is announced when its message appears. */}
          <p className={styles.message} role="status" aria-live="polite">
            {rowMessage?.text}
          </p>
          {chosen ? (
            <a className={styles.tagPage} href={miniTagHref(chosen.tag)}>
              {openTagPageCopy(chosen.display)} <span aria-hidden="true">→</span>
            </a>
          ) : null}
          <div className={styles.timeline}>
            <TimelineView
              timeline={timeline}
              follows={follows}
              now={now}
              onOlder={(tap) => loadOlder(tap)}
              onRetry={(tap) => loadNewest(filterRef.current, tap)}
              onSeeTopTags={() => selectTab("top")}
            />
          </div>
        </section>
      ) : null}

      <div
        ref={topPanelRef}
        hidden={view !== "top"}
        role={hasFollows ? "tabpanel" : undefined}
        id="home-panel-top"
        aria-labelledby={hasFollows ? "home-tab-top" : undefined}
        // No top padding while the kept title is under the tabs: a first follow then adds only the tabs row above the list.
        className={hasFollows && !keepIntro ? styles.topPanel : undefined}
      >
        {hasFollows && !keepIntro ? (
          <h1 className="sr-only">Top tags</h1>
        ) : home.kind === "signed_in" || home.kind === "signed_out" ? (
          <>
            {/* Focusable from script only: where focus goes when the last unfollow takes the Following tab away. */}
            {/* The first row, or under the tabs after a first follow. */}
            {/* The gap above the search field is on this row, the same element before and after a first follow, and
                signed out or in (Farcaster web). */}
            <MiniHead info={false} top={!hasFollows} className={mini.headGap}>
              <h1 ref={titleRef} tabIndex={-1} className={mini.title}>
                {NO_FOLLOWS_TITLE}
              </h1>
            </MiniHead>
            {home.kind === "signed_out" ? (
              <div className={mini.signIn}>
                <button
                  ref={signInRef}
                  type="button"
                  className={mini.signInButton}
                  aria-busy={signingIn || undefined}
                  onClick={signIn}
                >
                  {SIGN_IN_COPY}
                </button>
                {/* Always rendered, so a failed sign-in is announced when its message appears. */}
                <p className={mini.signInMessage} role="status" aria-live="polite">
                  {signInMessage}
                </p>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <MiniHead info={false}>
              <h1 className={mini.title}>Top tags</h1>
            </MiniHead>
            {home.kind === "top" ? <p className={styles.intro}>{home.message ?? OUTSIDE_COPY}</p> : null}
          </>
        )}
        {/* One element for the life of the page, so following from a row never remounts or jumps the list. */}
        {reserve > 0 ? <div aria-hidden="true" style={{ height: reserve }} /> : null}
        <div ref={listRef}>{topTags}</div>
        {tail > 0 ? <div aria-hidden="true" style={{ height: tail }} /> : null}
      </div>
    </HomeFollowsContext.Provider>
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
  /** `tap`: from a sign-in button, so Farcaster web may ask for sign-in. */
  onOlder: (tap: boolean) => void;
  onRetry: (tap: boolean) => void;
  onSeeTopTags: () => void;
}) {
  if (timeline.kind === "loading") return <FeedSkeleton count={3} />;
  if (timeline.kind === "sign_in") {
    // The sign-in ended on Farcaster web (tagcaster-88r.51): nothing asks until this tap. The button and its live
    // region stay while the sign-in is out (busy), so focus stays and a failure is announced where it was tapped.
    return (
      <div className={styles.state}>
        <button
          type="button"
          data-timeline-sign-in=""
          className={`${feedStyles.button} ${mini.feedButton}`}
          aria-busy={timeline.busy || undefined}
          onClick={() => {
            if (!timeline.busy) onRetry(true);
          }}
        >
          {SIGN_IN_COPY}
        </button>
        <p className={styles.stateText} role="status" aria-live="polite">
          {timeline.message}
        </p>
      </div>
    );
  }
  if (timeline.kind === "error") {
    return (
      <div className={styles.state} role="alert">
        <h2 className={styles.stateTitle}>{LOAD_FAILED_TITLE}</h2>
        <p className={styles.stateText}>{timeline.message}</p>
        <button type="button" className={`${feedStyles.button} ${mini.feedButton}`} onClick={() => onRetry(false)}>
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
            <button type="button" className={`${feedStyles.button} ${mini.feedButton}`} onClick={onSeeTopTags}>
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
          {typeof more === "object" && "signIn" in more ? (
            // The sign-in ended on Farcaster web: paging does not ask; this tap does. Busy (not disabled, which would
            // drop focus) while the sign-in is out; on success this same button becomes "Load older casts".
            <button
              type="button"
              data-more-sign-in=""
              className={`${feedStyles.button} ${mini.feedButton}`}
              aria-busy={more.busy || undefined}
              onClick={() => {
                if (!more.busy) onOlder(true);
              }}
            >
              {SIGN_IN_COPY}
            </button>
          ) : (
            <button
              type="button"
              className={`${feedStyles.button} ${mini.feedButton}`}
              onClick={() => onOlder(false)}
              disabled={more === "loading"}
              aria-busy={more === "loading" || undefined}
            >
              {more === "loading" ? "Loading…" : "Load older casts"}
            </button>
          )}
        </div>
      ) : null}
      {typeof more === "object" ? (
        <p className={feedStyles.note} role={"signIn" in more ? "status" : "alert"}>
          {"signIn" in more ? more.signIn : more.error}
        </p>
      ) : null}
    </>
  );
}
