// @vitest-environment happy-dom
//
// The slim home's Following view mounted in a DOM: effects run and clicks are real React events.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { FOLLOW_PROMPT_COPY, FollowingHome } from "@/app/mini/FollowingHome";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import type { FollowedTag, FollowingCard, FollowingResponse } from "@/lib/mini/following";

const TOP = <p>top tags list</p>;

const card = (key: string, matched: string[]): FollowingCard => ({
  key,
  matched,
  card: {
    tags: matched.map((m) => ({ machineName: m, display: m })),
    tagger: "0xc77d66286d8832112225de79717fbaac4727a901",
    recordTime: 1_800_000_000,
    links: { etscan: null, tx: null, farcaster: null },
    taggerHref: "https://tagcaster.app/tagger/0xc77d66286d8832112225de79717fbaac4727a901",
    cast: { state: "unavailable", reason: "fetch_failed" },
  },
});

type Call = {
  method: string;
  path: string;
  respond: (status: number, body: unknown) => void;
  /** GET /api/following only: answers with the page as the fake reads it (the follow list it was built with). */
  answer?: () => void;
};

/**
 * A client whose GET /api/following answers from `pages` (by the path's query), at once unless `hold(path)` is true:
 * then it waits for the test to call its `answer()`, in any order with other calls. Anything else (DELETE) waits until
 * the test answers it. `inside: false` is a page outside Farcaster.
 */
function fakeApi(
  follows: FollowedTag[],
  pages: Record<string, FollowingResponse["feed"]>,
  { inside = true, listStatus = 200, hold }: { inside?: boolean; listStatus?: number; hold?: (path: string) => boolean } = {},
) {
  const calls: Call[] = [];
  const auth = createMiniAuthSource();
  auth.set(inside ? { getToken: () => Promise.resolve({ token: "t" }) } : null);
  const client = createMiniApiClient({
    auth,
    fetch: (path, init) =>
      new Promise<Response>((resolve) => {
        const method = init.method ?? "GET";
        const respond = (status: number, body: unknown) => resolve(new Response(JSON.stringify(body), { status }));
        const call: Call = { method, path, respond };
        calls.push(call);
        if (method === "GET" && path.startsWith("/api/following")) {
          if (listStatus !== 200) return respond(listStatus, { error: { code: "unavailable", message: "Following is unavailable right now. Try again soon." } });
          const query = path.slice("/api/following".length);
          const tag = new URLSearchParams(query).get("tag");
          const body: FollowingResponse = { follows, count: follows.length, limit: 100, tag, feed: pages[query] ?? null };
          call.answer = () => respond(200, body);
          if (!hold?.(path)) call.answer();
        }
      }),
  });
  const reads = () => calls.filter((c) => c.method === "GET");
  return { client, calls, writes: () => calls.filter((c) => c.method !== "GET"), reads: () => reads().map((c) => c.path), read: (path: string) => reads().find((c) => c.path === path) };
}

const BASE: FollowedTag = { tag: "base", display: "Base" };
const NFT: FollowedTag = { tag: "nft", display: "NFT" };

const feed = (cards: FollowingCard[], nextCursor: string | null = null) => ({ cards, nextCursor, hiddenDeleted: 0 });
const cardKeys = () => screen.queryAllByText(/^Followed tags?:/).map((p) => p.textContent);

async function followingShown() {
  await waitFor(() => expect(screen.getByRole("heading", { name: "Following" })).toBeTruthy());
}

afterEach(() => {
  cleanup();
});

describe("FollowingHome (mounted)", () => {
  it("outside Farcaster: the top tags, no tabs and no API call", async () => {
    const api = fakeApi([], {}, { inside: false });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Top tags" }).closest("[hidden]")).toBeNull());
    expect(screen.getByText("top tags list")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Following" })).toBeNull();
    expect(api.calls).toEqual([]);
  });

  it("no follows: the top tags with the follow prompt; only one GET, also under StrictMode", async () => {
    const api = fakeApi([], { "": feed([]) });
    render(
      <StrictMode>
        <FollowingHome topTags={TOP} client={api.client} />
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByText(FOLLOW_PROMPT_COPY)).toBeTruthy());
    expect(screen.getByRole("heading", { name: "Top tags" }).closest("[hidden]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Following" })).toBeNull();
    // The effect StrictMode cleans up sends nothing: one GET.
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.reads()).toEqual(["/api/following"]);
    expect(api.writes()).toEqual([]);
  });

  it("the follow list unavailable: the top tags with the API's message", async () => {
    const api = fakeApi([], {}, { listStatus: 503 });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await waitFor(() => expect(screen.getByText("Following is unavailable right now. Try again soon.")).toBeTruthy());
    expect(screen.getByText("top tags list")).toBeTruthy();
  });

  it("with follows: opens on Following, each cast labelled with its followed tags; the tab shows the top tags", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([card("2", ["base", "nft"]), card("1", ["nft"])]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    expect(cardKeys()).toEqual(["Followed tags: #Base, #NFT", "Followed tag: #NFT"]);
    expect(screen.getByRole("heading", { name: "Top tags", hidden: true }).closest("[hidden]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Top tags" }));
    expect(screen.queryByRole("heading", { name: "Following" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Top tags" }).closest("[hidden]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Following" }));
    await followingShown();
  });

  it("load older appends the next page by cursor, never a card twice", async () => {
    const api = fakeApi([BASE], {
      "": feed([card("3", ["base"]), card("2", ["base"])], "c1"),
      "?cursor=c1": feed([card("2", ["base"]), card("1", ["base"])]),
    });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    const older = await screen.findByRole("button", { name: "Load older casts" });
    await waitFor(() => expect(older).toHaveProperty("disabled", false));
    fireEvent.click(older);
    await waitFor(() => expect(cardKeys()).toHaveLength(3));
    expect(api.reads()).toEqual(["/api/following", "/api/following?cursor=c1"]);
    expect(screen.queryByRole("button", { name: "Load older casts" })).toBeNull();
  });

  it("a tag in the row filters to it; All goes back", async () => {
    const api = fakeApi([BASE, NFT], {
      "": feed([card("2", ["base"]), card("1", ["nft"])]),
      "?tag=nft": feed([card("1", ["nft"])]),
    });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    const row = screen.getByRole("group", { name: "Tags you follow" });
    fireEvent.click(within(row).getByRole("button", { name: "#NFT" }));
    await waitFor(() => expect(cardKeys()).toEqual(["Followed tag: #NFT"]));
    expect(within(row).getByRole("button", { name: "#NFT" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(row).getByRole("button", { name: "All" }));
    await waitFor(() => expect(cardKeys()).toHaveLength(2));
    expect(api.reads()).toEqual(["/api/following", "/api/following?tag=nft", "/api/following"]);
  });

  it("unfollow from the row: gone at once; on failure it comes back with the API's message", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([card("2", ["base"]), card("1", ["nft"])]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    expect(screen.queryByRole("button", { name: "#Base" })).toBeNull();
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({ method: "DELETE", path: "/api/follows/base" });

    const message = "Follows are unavailable right now. Try again soon.";
    await act(async () => api.writes()[0].respond(503, { error: { code: "unavailable", message } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "#Base" })).toBeTruthy());
    expect(screen.getByRole("status").textContent).toBe(message);
    expect(cardKeys()).toHaveLength(2);
  });

  it("a successful unfollow drops the casts that carried only that tag and keeps the rest", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([card("3", ["base", "nft"]), card("2", ["base"]), card("1", ["nft"])]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(cardKeys()).toEqual(["Followed tag: #NFT", "Followed tag: #NFT"]));
    expect(screen.queryByRole("button", { name: "#Base" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("unfollowing the last tag shows the top tags with the follow prompt", async () => {
    const api = fakeApi([BASE], { "": feed([card("1", ["base"])]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(screen.getByText(FOLLOW_PROMPT_COPY)).toBeTruthy());
    expect(screen.queryByRole("heading", { name: "Following" })).toBeNull();
  });

  it("a newest page read before an unfollow, answered after it, does not put the tag back", async () => {
    const api = fakeApi([BASE, NFT], {
      "": feed([card("2", ["base"]), card("1", ["nft"])]),
      "?tag=nft": feed([card("3", ["nft", "base"]), card("1", ["nft"])]),
    }, { hold: (path) => path === "/api/following?tag=nft" });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    const row = screen.getByRole("group", { name: "Tags you follow" });
    fireEvent.click(within(row).getByRole("button", { name: "#NFT" }));
    await waitFor(() => expect(api.read("/api/following?tag=nft")).toBeTruthy());

    // The GET (which read Base as followed) is still out; the DELETE answers first.
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await act(async () => api.read("/api/following?tag=nft")!.answer!());

    await waitFor(() => expect(cardKeys()).toEqual(["Followed tag: #NFT", "Followed tag: #NFT"]));
    expect(screen.queryByRole("button", { name: "#Base" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unfollow #Base" })).toBeNull();
  });

  it("the same with the only follow: the home stays on the top tags with the prompt", async () => {
    const api = fakeApi([BASE], {
      "": feed([card("1", ["base"])]),
      "?tag=base": feed([card("1", ["base"])]),
    }, { hold: (path) => path === "/api/following?tag=base" });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("button", { name: "#Base" }));
    await waitFor(() => expect(api.read("/api/following?tag=base")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(screen.getByText(FOLLOW_PROMPT_COPY)).toBeTruthy());
    await act(async () => api.read("/api/following?tag=base")!.answer!());
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(screen.getByText(FOLLOW_PROMPT_COPY)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Following" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Following" })).toBeNull();
  });

  it("a tag chosen while an unfollow of the filtered tag is out stays chosen when it answers", async () => {
    const api = fakeApi([BASE, NFT], {
      "": feed([card("2", ["base"]), card("1", ["nft"])]),
      "?tag=base": feed([card("2", ["base"])]),
      "?tag=nft": feed([card("1", ["nft"])]),
    });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    const row = screen.getByRole("group", { name: "Tags you follow" });
    fireEvent.click(within(row).getByRole("button", { name: "#Base" }));
    await waitFor(() => expect(cardKeys()).toEqual(["Followed tag: #Base"]));

    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    fireEvent.click(within(row).getByRole("button", { name: "#NFT" }));
    await waitFor(() => expect(cardKeys()).toEqual(["Followed tag: #NFT"]));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(within(row).getByRole("button", { name: "#NFT" }).getAttribute("aria-pressed")).toBe("true");
    expect(cardKeys()).toEqual(["Followed tag: #NFT"]);
    expect(api.reads()).toEqual(["/api/following", "/api/following?tag=base", "/api/following?tag=nft"]);
  });

  it("an older page keeps casts of a tag followed elsewhere since; only tags unfollowed here are removed", async () => {
    // The page's list never has "fresh": it was followed on another device after the newest page was read.
    const api = fakeApi([BASE, NFT], {
      "": feed([card("4", ["base"]), card("3", ["nft"])], "c1"),
      "?cursor=c1": feed([card("2", ["fresh"]), card("1", ["base"])]),
    });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(cardKeys()).toEqual(["Followed tag: #NFT"]));

    const older = screen.getByRole("button", { name: "Load older casts" });
    fireEvent.click(older);
    // The older page was read with Base still listed (the fake's list): its Base card is dropped, Fresh's stays.
    await waitFor(() => expect(cardKeys()).toEqual(["Followed tag: #NFT", "Followed tag: #fresh"]));
  });
});
