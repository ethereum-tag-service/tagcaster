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
  /** `display`: the tag as first followed, when followed. `message`: the last failure, until the next click. */
  | { kind: "ready"; followed: boolean; pending: boolean; display: string | null; message: string | null };

export type FollowAction = "follow" | "unfollow";

/**
 * The key follows are stored under: no `#`, ASCII A-Z folded, every other character as written. The same rule as
 * normalizeMachineName in lib/subgraph (server-only), so #Base and #base are one follow and #Âmnhạc stays Âmnhạc.
 */
export function followKey(tag: string): string {
  return tag.trim().replace(/^#/, "").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Reads the person's follows (GET only) and says whether `machineName` is one of them. */
export async function loadFollowView(client: MiniApiClient, machineName: string): Promise<FollowView> {
  if (!(await client.available())) return { kind: "outside" };
  const list = await client.request<FollowList>("/api/follows");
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

/** Sends one follow (POST, the tag with its `#`) or unfollow (DELETE by machine name). */
export function sendToggle(client: MiniApiClient, action: FollowAction, tag: { display: string; machineName: string }) {
  return action === "follow"
    ? client.request("/api/follows", { method: "POST", body: { tag: `#${tag.display.replace(/^#/, "")}` } })
    : client.request(`/api/follows/${encodeURIComponent(followKey(tag.machineName))}`, { method: "DELETE" });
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
