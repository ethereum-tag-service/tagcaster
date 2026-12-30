// The follow button's state, apart from React (app/mini/FollowButton.tsx renders it). Client-safe.
//
// Nothing here follows on its own: loadFollowView only reads the list (GET). A follow or unfollow is sent only from
// beginToggle, which the button calls on a click.

import { hashtagProblem } from "@/lib/hashtags";
import { MINI_BASE } from "@/lib/site";
import type { ApiResult, MiniApiClient } from "./api-client";

export type Follow = { tag: string; display: string; followedAt: string };
type FollowList = { follows: Follow[]; count: number; limit: number };

export type FollowView =
  /** Not known yet: the button is shown disabled, never in a guessed state. */
  | { kind: "checking" }
  /** Not inside a Farcaster client: no button. */
  | { kind: "outside" }
  /** The follow list could not be read. */
  | { kind: "unavailable"; message: string }
  /**
   * `display`: the tag as first followed, when followed. `message`: the last failure, until the next click.
   * `signedOut`: Farcaster web, not signed in, so the list was not read (shown as not followed); after a tap
   * (loadFollowView's `tap`), also a read that failed, so the sign-in button can try again.
   */
  | { kind: "ready"; followed: boolean; pending: boolean; display: string | null; message: string | null; signedOut?: boolean };

export type FollowAction = "follow" | "unfollow";

/**
 * The key follows are stored under: no `#`, ASCII A-Z folded, every other character as written. The same rule as
 * normalizeMachineName in lib/subgraph (server-only), so #Base and #base are one follow and #Âmnhạc stays Âmnhạc.
 */
export function followKey(tag: string): string {
  return tag.trim().replace(/^#/, "").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Reads the person's follows (GET only) and says whether `machineName` is one of them. Not signed in on Farcaster web
 * (tagcaster-88r.51): no sign-in prompt; shown as not followed (`signedOut`), so a tap on Follow signs in and follows;
 * the server keeps a tag already followed as followed. A stored session (tagcaster-88r.52) reads the list as signed in.
 *
 * `tap`: the person tapped a sign-in button for this read, so on Farcaster web it may ask them to sign in. A sign-in
 * that did not finish, or a list that could not be read after it, is still `signedOut`, with the failure's message.
 */
export async function loadFollowView(client: MiniApiClient, machineName: string, { tap = false }: { tap?: boolean } = {}): Promise<FollowView> {
  if (!(await client.available())) return { kind: "outside" };
  const list = tap ? await client.request<FollowList>("/api/follows", { tap: true }) : await client.request<FollowList>("/api/follows");
  if (!list.ok && list.code === "sign_in_needed") {
    return { kind: "ready", followed: false, pending: false, display: null, message: null, signedOut: true };
  }
  // After a tap, any failure (the sign-in, or reading the list: 503, 429, timeout, network) keeps the sign-in button
  // with the failure's message, so the same button tries again (with the session or the JWT now held: no second
  // prompt). Without a tap, a failure is `unavailable` as before.
  if (!list.ok && tap && list.code !== "outside_farcaster") {
    return { kind: "ready", followed: false, pending: false, display: null, message: list.message, signedOut: true };
  }
  if (!list.ok) return list.code === "outside_farcaster" ? { kind: "outside" } : { kind: "unavailable", message: list.message };
  const follows = Array.isArray(list.data?.follows) ? list.data.follows : [];
  const key = followKey(machineName);
  const found = follows.find((f) => typeof f?.tag === "string" && followKey(f.tag) === key);
  return { kind: "ready", followed: Boolean(found), pending: false, display: found?.display ?? null, message: null };
}

/** A click: the flipped view to show at once and the request to send; null while one is in flight or not ready. */
export function beginToggle(view: FollowView): { next: FollowView; action: FollowAction } | null {
  if (view.kind !== "ready" || view.pending) return null;
  return { next: { ...view, followed: !view.followed, pending: true, message: null }, action: view.followed ? "unfollow" : "follow" };
}

/** The request's outcome: kept on success; on failure the view goes back and shows the API's message. */
export function settleToggle(view: FollowView, action: FollowAction, result: ApiResult<unknown>): FollowView {
  if (view.kind !== "ready") return view;
  if (result.ok) return { ...view, followed: action === "follow", pending: false, message: null };
  return { ...view, followed: action === "unfollow", pending: false, message: result.message };
}

/**
 * Sends one follow (POST, the tag with its `#`) or unfollow (DELETE by machine name). Always a tap, so on Farcaster
 * web it may ask the person to sign in first.
 */
export function sendToggle(client: MiniApiClient, action: FollowAction, tag: { display: string; machineName: string }) {
  return action === "follow"
    ? client.request("/api/follows", { method: "POST", body: { tag: `#${tag.display.replace(/^#/, "")}` }, tap: true })
    : client.request(`/api/follows/${encodeURIComponent(followKey(tag.machineName))}`, { method: "DELETE", tap: true });
}

/**
 * The tag a not-found slim tag page is for, when 'No casts yet' may apply: the path is /mini/tag/<name>, the name
 * passes the strict hashtag check, and there is no cursor (a bad cursor is a plain not-found, also for a followed tag).
 */
export function notFoundTag(pathname: string, search: string): { display: string; machineName: string } | null {
  const prefix = `${MINI_BASE}/tag/`;
  if (!pathname.startsWith(prefix)) return null;
  const segment = pathname.slice(prefix.length).replace(/\/$/, "");
  if (!segment || segment.includes("/")) return null;
  if (new URLSearchParams(search).has("cursor")) return null;
  let name: string;
  try {
    name = decodeURIComponent(segment).trim().replace(/^#/, "");
  } catch {
    return null;
  }
  if (hashtagProblem(`#${name}`) !== null) return null;
  return { display: name, machineName: followKey(name) };
}
