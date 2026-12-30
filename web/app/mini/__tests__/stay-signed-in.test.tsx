// @vitest-environment happy-dom
//
// Farcaster web with a stored session (tagcaster-88r.52), through the real localStorage store: the home opens on
// Following with no sign-in button at any moment and no getToken; the server render does not depend on storage, so
// hydration matches; a followed tag with no casts shows 'No casts yet' again; the tag page's button knows the follow;
// "delete my data" forgets the session; a stored session for another account is never used.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/mini" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ refresh: () => {} }),
  notFound: () => {
    throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  },
}));

import { DeleteMyData } from "@/app/mini/DeleteMyData";
import { FollowButton } from "@/app/mini/FollowButton";
import { FollowingHome, NO_FOLLOWS_TITLE, SIGN_IN_COPY } from "@/app/mini/FollowingHome";
import { NO_CASTS_COPY, TagNotFound } from "@/app/mini/TagNotFound";
import { TopTagList, type ListTag } from "@/app/mini/TopTagList";
import { createMiniApiClient, createMiniAuthSource, SESSION_PATH } from "@/lib/mini/api-client";
import type { FollowedTag } from "@/lib/mini/following";
import { SESSION_STORAGE_KEY } from "@/lib/mini/session-store";

const DAY = 86_400_000;
const SESSION = `tcs_${"s".repeat(43)}`;
const TAGS: ListTag[] = [
  { display: "#Base", machineName: "base", recordCount: 72 },
  { display: "#NFT", machineName: "nft", recordCount: 46 },
];

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  nav.pathname = "/mini";
});

/**
 * Farcaster web with a session in localStorage (`stored`) for `fid`; the client reports `reported`. The server
 * accepts that session, and the JWT getToken would give; it keeps the follow list.
 */
function host({
  fid = 42,
  reported = fid,
  follows = [],
  stored = true,
}: { fid?: number; reported?: number; follows?: FollowedTag[]; stored?: boolean } = {}) {
  const server = [...follows];
  const sessions = new Map<string, number>();
  if (stored) {
    sessions.set(SESSION, fid);
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token: SESSION, fid, expiresAt: Date.now() + 30 * DAY }));
  }
  const calls: { method: string; path: string; bearer: string }[] = [];
  let token: string | undefined;
  const getToken = vi.fn(() => {
    token = `jwt-${reported}`;
    return Promise.resolve({ token });
  });
  const auth = createMiniAuthSource();
  auth.set({
    getToken,
    get token() {
      return token;
    },
    web: true,
    fid: reported,
  });
  const client = createMiniApiClient({
    auth,
    fetch: async (path, init) => {
      const method = init.method ?? "GET";
      const bearer = String((init.headers as Record<string, string>).Authorization).replace(/^Bearer /, "");
      calls.push({ method, path, bearer });
      const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
      const who = bearer.startsWith("tcs_") ? sessions.get(bearer) : Number(bearer.replace(/^jwt-/, "")) || undefined;
      if (!who) return json(401, { error: { code: "unauthenticated", message: "Sign in with Farcaster." } });
      if (path === SESSION_PATH) return json(503, { error: { code: "unavailable", message: "Down." } });
      if (path === "/api/me/data") {
        const n = server.length;
        server.length = 0;
        for (const [t, owner] of sessions) if (owner === who) sessions.delete(t);
        return json(200, { deleted: { follows: n, events: n ? 1 : 0 } });
      }
      if (path.startsWith("/api/following")) {
        return json(200, { follows: server, count: server.length, limit: 100, tag: null, feed: { cards: [], nextCursor: null, hiddenDeleted: 0 } });
      }
      return json(200, { follows: server.map((f) => ({ ...f, followedAt: "2026-12-30T00:00:00.000Z" })), count: server.length, limit: 100 });
    },
  });
  return { client, getToken, calls, sessions };
}

/** Records whether `text` was ever added to the page, also for a moment. */
function watchFor(text: string) {
  const seen = { added: false };
  const observer = new MutationObserver((records) => {
    for (const r of records) for (const node of r.addedNodes) if (node.textContent?.includes(text)) seen.added = true;
    if (document.body.textContent?.includes(text)) seen.added = true;
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  return { seen, stop: () => observer.disconnect() };
}

describe("Farcaster web, opening with a stored session", () => {
  it("the home opens on Following: never the sign-in button or the no-follows title, no getToken", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    const signIn = watchFor(SIGN_IN_COPY);
    const intro = watchFor(NO_FOLLOWS_TITLE);
    render(<FollowingHome topTags={<TopTagList tags={TAGS} />} client={h.client} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "Following" }).getAttribute("aria-selected")).toBe("true"));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    signIn.stop();
    intro.stop();
    expect(signIn.seen.added).toBe(false);
    expect(intro.seen.added).toBe(false);
    expect(h.getToken).not.toHaveBeenCalled();
    expect(h.calls.length).toBeGreaterThan(0);
    expect(h.calls.every((c) => c.bearer === SESSION)).toBe(true);
  });

  it("the server render is the same with or without a session, and hydrating with one matches", async () => {
    const page = (client: ReturnType<typeof host>["client"]) => <FollowingHome topTags={<TopTagList tags={TAGS} />} client={client} />;
    const without = renderToString(page(host({ stored: false }).client));
    window.localStorage.clear();
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    const markup = renderToString(page(h.client));
    expect(markup).toBe(without);
    expect(markup).not.toContain(SIGN_IN_COPY);
    const container = document.createElement("div");
    container.innerHTML = markup;
    document.body.appendChild(container);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, page(h.client), { onRecoverableError: (e) => recoverable.push(e) });
      });
      await waitFor(() => expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Following"));
      expect(recoverable).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      act(() => root?.unmount());
      container.remove();
    }
  });

  it("a stored session for another account: the signed-out home, no personal data requested, the session forgotten", async () => {
    const h = host({ fid: 42, reported: 7, follows: [{ tag: "base", display: "Base" }] });
    render(<FollowingHome topTags={<TopTagList tags={TAGS} />} client={h.client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
    expect(h.calls).toEqual([]);
    expect(h.getToken).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("an expired stored session: the signed-out home, nothing sent", async () => {
    const h = host({ stored: false, follows: [{ tag: "base", display: "Base" }] });
    window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ token: SESSION, fid: 42, expiresAt: Date.now() - 1 }));
    render(<FollowingHome topTags={<TopTagList tags={TAGS} />} client={h.client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: SIGN_IN_COPY })).toBeTruthy());
    expect(h.calls).toEqual([]);
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });

  it("a followed tag with no casts: 'No casts yet' with Unfollow, no sign-in button, no getToken", async () => {
    nav.pathname = "/mini/tag/base";
    window.history.replaceState(null, "", "/mini/tag/base");
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    render(<TagNotFound client={h.client} />);
    await waitFor(() => expect(screen.getByText(NO_CASTS_COPY)).toBeTruthy());
    expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: SIGN_IN_COPY })).toBeNull();
    expect(h.getToken).not.toHaveBeenCalled();
  });

  it("the tag page's button knows the follow at once, and an unfollow tap needs no sign-in", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    render(<FollowButton tag={{ display: "Base", machineName: "base" }} client={h.client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow #Base" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(h.calls.map((c) => c.method)).toEqual(["GET", "DELETE"]));
    expect(h.getToken).not.toHaveBeenCalled();
  });

  it("'delete my data' with the session: deleted on the server, forgotten in the browser", async () => {
    const h = host({ follows: [{ tag: "base", display: "Base" }] });
    render(<DeleteMyData client={h.client} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow all and delete my data" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Unfollow all and delete my data" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull());
    expect(h.sessions.size).toBe(0);
    expect(h.calls).toEqual([{ method: "DELETE", path: "/api/me/data", bearer: SESSION }]);
    expect(h.getToken).not.toHaveBeenCalled();
  });
});
