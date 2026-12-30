"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type Ref } from "react";
import { miniApiClient, type MiniApiClient } from "@/lib/mini/api-client";
import { loadFollowView, notFoundTag, type FollowView } from "@/lib/mini/follows";
import { hashtag } from "@/lib/view/format";
import { FollowButton } from "./FollowButton";
import { SeeTopTagsLink, SIGN_IN_COPY } from "./MiniShell";
import styles from "./follow.module.css";
import mini from "./mini.module.css";

export const NOT_FOUND_COPY = "Page not found.";
export const NO_CASTS_COPY = "No casts yet";

type NotFoundTag = { display: string; machineName: string };

export type TagNotFoundState =
  | { kind: "checking" }
  | { kind: "not_found" }
  | { kind: "no_casts"; tag: NotFoundTag; view: FollowView }
  /**
   * Farcaster web, not signed in (no stored session, nothing in memory), so whether the person follows the tag is not
   * known: the tag and the sign-in button (tagcaster-88r.52). `message`: the last tap's failure (a sign-in that did not
   * finish, or the follow list not read after it); the button tries again.
   */
  | { kind: "sign_in"; tag: NotFoundTag; message: string | null; busy: boolean };

/**
 * Which not-found to show for a tag: 'No casts yet' only when the person follows it; not signed in on Farcaster web,
 * the sign-in offer; anything else (not followed, outside Farcaster, the follow list unavailable) is the plain
 * not-found. `tap`: the person tapped the sign-in button, so on Farcaster web it may ask them to sign in.
 */
export async function resolveTagNotFound(
  client: MiniApiClient,
  tag: NotFoundTag | null,
  { tap = false }: { tap?: boolean } = {},
): Promise<TagNotFoundState> {
  if (!tag) return { kind: "not_found" };
  const view = await loadFollowView(client, tag.machineName, { tap });
  if (view.kind === "ready" && view.signedOut) return { kind: "sign_in", tag, message: view.message, busy: false };
  if (view.kind !== "ready" || !view.followed) return { kind: "not_found" };
  return { kind: "no_casts", tag: { display: view.display ?? tag.display, machineName: tag.machineName }, view };
}

/**
 * The not-found body for a state; no state of its own. `onSignIn`: the sign-in button's tap (the sign_in state).
 * `titleRef`: the heading of the state shown, so focus can move to it when the sign-in button goes away.
 */
export function TagNotFoundView({
  state,
  titleClassName,
  messageClassName,
  onSignIn,
  titleRef,
}: {
  state: TagNotFoundState;
  titleClassName?: string;
  messageClassName?: string;
  onSignIn?: () => void;
  titleRef?: Ref<HTMLHeadingElement>;
}) {
  if (state.kind === "no_casts") {
    const name = hashtag(state.tag.display);
    return (
      <>
        <h1 ref={titleRef} tabIndex={-1} className={titleClassName}>
          {name}
        </h1>
        <p className={styles.empty}>{NO_CASTS_COPY}</p>
        <FollowButton tag={state.tag} initial={state.view} />
      </>
    );
  }
  if (state.kind === "sign_in") {
    return (
      <>
        <h1 ref={titleRef} tabIndex={-1} className={titleClassName}>
          {hashtag(state.tag.display)}
        </h1>
        <div className={`${mini.signIn} ${mini.signInUnderTag}`}>
          {/* Kept mounted (and focusable) while the sign-in is out: aria-busy, not disabled. */}
          <button
            type="button"
            className={mini.signInButton}
            aria-busy={state.busy || undefined}
            onClick={() => {
              if (!state.busy) onSignIn?.();
            }}
          >
            {SIGN_IN_COPY}
          </button>
          <p className={mini.signInMessage} role="status" aria-live="polite">
            {state.message}
          </p>
        </div>
        <SeeTopTagsLink />
      </>
    );
  }
  if (state.kind === "checking") {
    return (
      <p className={messageClassName} aria-busy="true">
        <span className="sr-only">Loading…</span>
      </p>
    );
  }
  return (
    <>
      <h1 ref={titleRef} tabIndex={-1} className={messageClassName}>
        {NOT_FOUND_COPY}
      </h1>
      <SeeTopTagsLink />
    </>
  );
}

/**
 * The slim tag page's not-found (the response stays a 404). A tag with no records that the person follows — follows
 * carry over to mainnet, which starts empty — shows 'No casts yet' with the unfollow button. Only the follow list is
 * read (GET); nothing follows here. On Farcaster web without a session it offers sign-in (a tap reads the list), and
 * then shows 'No casts yet' or the plain not-found. Any other case shows the plain not-found.
 */
export function TagNotFound({
  titleClassName,
  messageClassName,
  client = miniApiClient(),
}: {
  titleClassName?: string;
  messageClassName?: string;
  client?: MiniApiClient;
}) {
  const pathname = usePathname();
  // Only a path that could be a followed tag waits for the follow list; any other shows the plain not-found at once.
  const [state, setState] = useState<TagNotFoundState>(() =>
    notFoundTag(pathname ?? "", "") ? { kind: "checking" } : { kind: "not_found" },
  );
  const titleRef = useRef<HTMLHeadingElement>(null);
  // After a sign-in from the button, focus goes to the heading of what replaced it (when the button had focus).
  const focusTitle = useRef(false);
  const live = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const run = ++live.current;
    void resolveTagNotFound(client, notFoundTag(pathname ?? "", window.location.search)).then((resolved) => {
      if (!cancelled && run === live.current) setState(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [client, pathname]);

  useEffect(() => {
    if (!focusTitle.current) return;
    if (state.kind === "sign_in") {
      // Still signed out once the sign-in ended: focus stays on the button, and its message is announced.
      if (!state.busy) focusTitle.current = false;
      return;
    }
    focusTitle.current = false;
    titleRef.current?.focus({ preventScroll: true });
  }, [state]);

  const signIn = () => {
    if (state.kind !== "sign_in" || state.busy) return;
    const tag = state.tag;
    const run = ++live.current;
    focusTitle.current = document.activeElement instanceof HTMLButtonElement;
    setState({ ...state, busy: true, message: null });
    void resolveTagNotFound(client, tag, { tap: true }).then((resolved) => {
      if (run === live.current) setState(resolved);
    });
  };

  return (
    <TagNotFoundView
      state={state}
      titleClassName={titleClassName}
      messageClassName={messageClassName}
      onSignIn={signIn}
      titleRef={titleRef}
    />
  );
}
