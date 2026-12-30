"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { miniApiClient, type MiniApiClient } from "@/lib/mini/api-client";
import { loadFollowView, notFoundTag, type FollowView } from "@/lib/mini/follows";
import { hashtag } from "@/lib/view/format";
import { FollowButton } from "./FollowButton";
import { SeeTopTagsLink } from "./MiniShell";
import styles from "./follow.module.css";

export const NOT_FOUND_COPY = "Page not found.";
export const NO_CASTS_COPY = "No casts yet";

export type TagNotFoundState =
  | { kind: "checking" }
  | { kind: "not_found" }
  | { kind: "no_casts"; tag: { display: string; machineName: string }; view: FollowView };

/**
 * Which not-found to show for a tag: 'No casts yet' only when the person follows it; anything else (not followed,
 * outside Farcaster, the follow list unavailable) is the plain not-found.
 */
export async function resolveTagNotFound(
  client: MiniApiClient,
  tag: { display: string; machineName: string } | null,
): Promise<TagNotFoundState> {
  if (!tag) return { kind: "not_found" };
  const view = await loadFollowView(client, tag.machineName);
  if (view.kind !== "ready" || !view.followed) return { kind: "not_found" };
  return { kind: "no_casts", tag: { display: view.display ?? tag.display, machineName: tag.machineName }, view };
}

/** The not-found body for a state; no state of its own. */
export function TagNotFoundView({ state, titleClassName, messageClassName }: { state: TagNotFoundState; titleClassName?: string; messageClassName?: string }) {
  if (state.kind === "no_casts") {
    const name = hashtag(state.tag.display);
    return (
      <>
        <h1 className={titleClassName}>{name}</h1>
        <p className={styles.empty}>{NO_CASTS_COPY}</p>
        <FollowButton tag={state.tag} initial={state.view} />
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
      <h1 className={messageClassName}>{NOT_FOUND_COPY}</h1>
      <SeeTopTagsLink />
    </>
  );
}

/**
 * The slim tag page's not-found (the response stays a 404). A tag with no records that the person follows — follows
 * carry over to mainnet, which starts empty — shows 'No casts yet' with the unfollow button. Only the follow list is
 * read (GET); nothing follows here. Any other case shows the plain not-found.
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

  useEffect(() => {
    let cancelled = false;
    void resolveTagNotFound(client, notFoundTag(pathname ?? "", window.location.search)).then((resolved) => {
      if (!cancelled) setState(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [client, pathname]);

  return <TagNotFoundView state={state} titleClassName={titleClassName} messageClassName={messageClassName} />;
}
