// @vitest-environment happy-dom
//
// The slim home's Following view mounted in a DOM: effects run and clicks are real React events.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FollowingHome,
  LOAD_FAILED_TITLE,
  NO_CASTS_TITLE,
  NO_FOLLOWS_TITLE,
  OUTSIDE_COPY,
  SEE_TOP_TAGS,
  TRY_AGAIN,
} from "@/app/mini/FollowingHome";
import { TopTagFollow } from "@/app/mini/TopTagFollow";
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
  /** The request body, parsed (POST). */
  body?: unknown;
  respond: (status: number, body: unknown) => void;
  /** GET /api/following only: answers with the page as the fake read it when the request arrived. */
  answer?: () => void;
};

/**
 * A client whose GET /api/following answers from `pages` (by the path's query), at once unless `hold(path)` is true:
 * then it waits for the test to call its `answer()`, in any order with other calls. The follow list is read from
 * `follows` when the request arrives (a test may change the array to move the server on). Anything else (POST,
 * DELETE) waits until the test answers it. `inside: false` is a page outside Farcaster.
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
        const call: Call = { method, path, respond, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined };
        calls.push(call);
        if (method === "GET" && path.startsWith("/api/following")) {
          if (listStatus !== 200) return respond(listStatus, { error: { code: "unavailable", message: "Following is unavailable right now. Try again soon." } });
          const query = path.slice("/api/following".length);
          const tag = new URLSearchParams(query).get("tag");
          const read = [...follows];
          const body: FollowingResponse = { follows: read, count: read.length, limit: 100, tag, feed: pages[query] ?? null };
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
/** Each card's "You follow …" label, in order. */
const cardKeys = () =>
  Array.from(document.querySelectorAll("li > p"))
    .map((p) => p.textContent ?? "")
    .filter((t) => t.startsWith("You follow"));

async function followingShown() {
  await waitFor(() => expect(screen.getByRole("heading", { name: "Following" })).toBeTruthy());
}

/** Chooses a tag in the row and waits until its × is there (the chip is chosen). */
async function choose(display: string) {
  const row = screen.getByRole("group", { name: "Tags you follow" });
  fireEvent.click(within(row).getByRole("button", { name: display }));
  await waitFor(() => expect(screen.getByRole("button", { name: `Unfollow ${display}` })).toBeTruthy());
}

afterEach(() => {
  cleanup();
  // The home keeps its place (tab, rows shown) in history.state; one window serves every test.
  window.history.replaceState(null, "", "/");
});

describe("FollowingHome (mounted)", () => {
  it("outside Farcaster: the top tags, no tabs and no API call", async () => {
    const api = fakeApi([], {}, { inside: false });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Top tags" }).closest("[hidden]")).toBeNull());
    expect(screen.getByText(OUTSIDE_COPY)).toBeTruthy();
    expect(screen.getByText("top tags list")).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(api.calls).toEqual([]);
  });

  it("no follows: the top tags under 'Follow a tag'; only one GET, also under StrictMode", async () => {
    const api = fakeApi([], { "": feed([]) });
    render(
      <StrictMode>
        <FollowingHome topTags={TOP} client={api.client} />
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
    expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE }).closest("[hidden]")).toBeNull();
    // The line under the title is gone (tagcaster-88r.49): the search field follows the title.
    expect(screen.queryByText(/Casts with the tags you follow will show here/)).toBeNull();
    expect(screen.queryByText(OUTSIDE_COPY)).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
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
    expect(cardKeys()).toEqual(["You follow #Base and #NFT", "You follow #NFT"]);
    expect(screen.getByRole("tab", { name: "Following" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("heading", { name: "Top tags", hidden: true }).closest("[hidden]")).not.toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("heading", { name: "Following" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Top tags" }).closest("[hidden]")).toBeNull();
    expect(screen.queryByText(OUTSIDE_COPY)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    await followingShown();
  });

  it("the × shows only on the chosen chip", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([card("1", ["nft"])]), "?tag=nft": feed([card("1", ["nft"])]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    expect(screen.queryAllByRole("button", { name: /^Unfollow/ })).toEqual([]);
    await choose("#NFT");
    expect(screen.getAllByRole("button", { name: /^Unfollow/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Unfollow #NFT"]);
  });

  it("no casts yet: 'See top tags' switches to the Top tags tab", async () => {
    const api = fakeApi([BASE], { "": feed([]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    expect(screen.getByRole("heading", { name: NO_CASTS_TITLE })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: SEE_TOP_TAGS }));
    expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("top tags list").closest("[hidden]")).toBeNull();
  });

  it("casts didn't load: 'Try again' asks for the timeline again", async () => {
    // The subgraph is down (feed null) for the first answer; the second has a cast.
    const pages: Record<string, FollowingResponse["feed"]> = { "": null };
    const api = fakeApi([BASE], pages);
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    await waitFor(() => expect(screen.getByRole("heading", { name: LOAD_FAILED_TITLE })).toBeTruthy());
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load casts right now.");
    pages[""] = feed([card("1", ["base"])]);
    fireEvent.click(screen.getByRole("button", { name: TRY_AGAIN }));
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #Base"]));
    expect(api.reads()).toEqual(["/api/following", "/api/following"]);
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

  it("a tag in the row filters to it and links to its slim tag page; All goes back", async () => {
    const api = fakeApi([BASE, NFT], {
      "": feed([card("2", ["base"]), card("1", ["nft"])]),
      "?tag=nft": feed([card("1", ["nft"])]),
    });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    expect(screen.queryByRole("link", { name: /^Open the/ })).toBeNull();
    const row = screen.getByRole("group", { name: "Tags you follow" });
    fireEvent.click(within(row).getByRole("button", { name: "#NFT" }));
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT"]));
    expect(within(row).getByRole("button", { name: "#NFT" }).getAttribute("aria-pressed")).toBe("true");
    const link = screen.getByRole("link", { name: /^Open the #NFT page/ });
    expect(link.getAttribute("href")).toBe("/mini/tag/nft");
    fireEvent.click(within(row).getByRole("button", { name: "All" }));
    await waitFor(() => expect(cardKeys()).toHaveLength(2));
    expect(screen.queryByRole("link", { name: /^Open the/ })).toBeNull();
    expect(api.reads()).toEqual(["/api/following", "/api/following?tag=nft", "/api/following"]);
  });

  it("unfollow from the chosen chip: gone at once; on failure it comes back with the message", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([card("2", ["base"]), card("1", ["nft"])]), "?tag=base": feed([card("2", ["base"])]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    await choose("#Base");
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #Base"]));
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    expect(screen.queryByRole("button", { name: "#Base" })).toBeNull();
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({ method: "DELETE", path: "/api/follows/base" });

    await act(async () => api.writes()[0].respond(503, { error: { code: "unavailable", message: "Follows are unavailable right now." } }));
    await waitFor(() => expect(screen.getByRole("button", { name: "#Base" })).toBeTruthy());
    expect(screen.getByRole("status").textContent).toBe("Couldn't unfollow #Base. Try again soon.");
    expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBeTruthy();
    expect(cardKeys()).toEqual(["You follow #Base"]);
  });

  it("a successful unfollow goes back to All and drops the casts that carried only that tag", async () => {
    const api = fakeApi([BASE, NFT], {
      // The fake's list still has Base after the DELETE, like an answer read before it.
      "": feed([card("3", ["base", "nft"]), card("2", ["base"]), card("1", ["nft"])]),
      "?tag=base": feed([card("3", ["base", "nft"]), card("2", ["base"])]),
    });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    await choose("#Base");
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT", "You follow #NFT"]));
    expect(screen.queryByRole("button", { name: "#Base" })).toBeNull();
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("unfollowing the last tag shows 'Follow a tag' with the top tags", async () => {
    const api = fakeApi([BASE], { "": feed([card("1", ["base"])]), "?tag=base": feed([card("1", ["base"])]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    await choose("#Base");
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
    expect(screen.queryByRole("heading", { name: "Following" })).toBeNull();
  });

  it("a newest page read before an unfollow, answered after it, does not put the tag back", async () => {
    const api = fakeApi([BASE, NFT], {
      "": feed([card("3", ["nft", "base"]), card("1", ["nft"])]),
      "?tag=base": feed([card("3", ["nft", "base"])]),
    }, { hold: (path) => path === "/api/following?tag=base" });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    await choose("#Base");
    await waitFor(() => expect(api.read("/api/following?tag=base")).toBeTruthy());

    // The GET (which read Base as followed) is still out; the DELETE answers first, and the reload of All (whose
    // answer the fake also reads with Base listed) comes back before the held GET.
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await act(async () => api.read("/api/following?tag=base")!.answer!());

    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT", "You follow #NFT"]));
    expect(screen.queryByRole("button", { name: "#Base" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unfollow #Base" })).toBeNull();
  });

  it("the same with the only follow: the home stays on the top tags under 'Follow a tag'", async () => {
    const api = fakeApi([BASE], {
      "": feed([card("1", ["base"])]),
      "?tag=base": feed([card("1", ["base"])]),
    }, { hold: (path) => path === "/api/following?tag=base" });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    await choose("#Base");
    await waitFor(() => expect(api.read("/api/following?tag=base")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
    await act(async () => api.read("/api/following?tag=base")!.answer!());
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Following" })).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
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
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #Base"]));

    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    fireEvent.click(within(row).getByRole("button", { name: "#NFT" }));
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT"]));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(within(row).getByRole("button", { name: "#NFT" }).getAttribute("aria-pressed")).toBe("true");
    expect(cardKeys()).toEqual(["You follow #NFT"]);
    expect(api.reads()).toEqual(["/api/following", "/api/following?tag=base", "/api/following?tag=nft"]);
  });

  it("an older page keeps casts of a tag followed elsewhere since; only tags unfollowed here are removed", async () => {
    // The page's list never has "fresh": it was followed on another device after the newest page was read.
    const api = fakeApi([BASE, NFT], {
      "": feed([card("4", ["base"]), card("3", ["nft"])], "c1"),
      "?tag=base": feed([card("4", ["base"])]),
      "?cursor=c1": feed([card("2", ["fresh"]), card("1", ["base"])]),
    });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    await choose("#Base");
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT"]));

    const older = await screen.findByRole("button", { name: "Load older casts" });
    await waitFor(() => expect(older).toHaveProperty("disabled", false));
    fireEvent.click(older);
    // The older page was read with Base still listed (the fake's list): its Base card is dropped, Fresh's stays.
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT", "You follow #fresh"]));
  });
});

// ---------------------------------------------------------------------------
// Follow / Unfollow on the Top tags rows (tagcaster-88r.43).

const ONCHAIN: FollowedTag = { tag: "onchain", display: "onchain" };

/** A Top tags list like the server renders: each row links its tag and carries its Follow / Unfollow button. */
const topList = (tags: FollowedTag[]) => (
  <ol data-testid="top-list">
    {tags.map((t) => (
      <li key={t.tag}>
        <a href={`/mini/tag/${t.tag}`}>#{t.display}</a>
        <TopTagFollow tag={{ display: t.display, machineName: t.tag }} />
      </li>
    ))}
  </ol>
);
const TOP_LIST = topList([BASE, NFT, ONCHAIN]);

const rowButton = (display: string) => screen.getByRole("button", { name: new RegExp(`^(Follow|Unfollow) #${display}$`) });
/** The live region of the row whose link is #display. */
const rowStatus = (display: string) =>
  within(screen.getByRole("link", { name: `#${display}`, hidden: true }).closest("li") as HTMLElement).getByRole("status", { hidden: true });
const posts = (api: ReturnType<typeof fakeApi>) => api.writes().filter((c) => c.method === "POST");

async function noFollowsShown() {
  await waitFor(() => expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy());
}

describe("Top tags rows: Follow / Unfollow (mounted)", () => {
  it("no follows: a Follow button on every row, named with its tag; nothing is sent on mount, also under StrictMode", async () => {
    const api = fakeApi([], { "": feed([]) });
    render(
      <StrictMode>
        <FollowingHome topTags={TOP_LIST} client={api.client} />
      </StrictMode>,
    );
    await noFollowsShown();
    expect(rowButton("Base").getAttribute("aria-label")).toBe("Follow #Base");
    expect(rowButton("NFT").textContent).toBe("Follow");
    expect(screen.getByRole("link", { name: "#Base" }).getAttribute("href")).toBe("/mini/tag/base");
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.writes()).toEqual([]);
    expect(api.reads()).toEqual(["/api/following"]);
  });

  it("no buttons outside Farcaster, when the list can't be read, or while it is being read", async () => {
    const outside = fakeApi([], {}, { inside: false });
    render(<FollowingHome topTags={TOP_LIST} client={outside.client} />);
    await waitFor(() => expect(screen.getByText(OUTSIDE_COPY)).toBeTruthy());
    expect(screen.queryAllByRole("button", { name: /^(Follow|Unfollow) #/ })).toEqual([]);
    cleanup();

    const down = fakeApi([], {}, { listStatus: 503 });
    render(<FollowingHome topTags={TOP_LIST} client={down.client} />);
    await waitFor(() => expect(screen.getByText("Following is unavailable right now. Try again soon.")).toBeTruthy());
    expect(screen.queryAllByRole("button", { name: /^(Follow|Unfollow) #/, hidden: true })).toEqual([]);
    cleanup();

    // The SDK has not decided: no button in any state, hidden or not.
    const checking = createMiniApiClient({ auth: createMiniAuthSource(), fetch: () => new Promise<Response>(() => {}) });
    render(<FollowingHome topTags={TOP_LIST} client={checking} />);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(screen.queryAllByRole("button", { name: /^(Follow|Unfollow) #/, hidden: true })).toEqual([]);
  });

  it("first follow from the no-follows home: flips at once, the tabs appear on Top tags, the list stays the same element", async () => {
    const server: FollowedTag[] = [];
    const api = fakeApi(server, { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await noFollowsShown();
    const list = screen.getByTestId("top-list");

    fireEvent.click(rowButton("Base"));
    expect(rowButton("Base").getAttribute("aria-label")).toBe("Unfollow #Base");
    expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("top-list")).toBe(list);
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    expect(posts(api)[0]).toMatchObject({ path: "/api/follows", body: { tag: "#Base" } });

    server.push(BASE);
    await act(async () => posts(api)[0].respond(201, { follow: { tag: "base", display: "Base" }, added: true, firstFollow: true }));
    // The timeline is read again for the new tag; the person stays on Top tags.
    await waitFor(() => expect(api.reads()).toEqual(["/api/following", "/api/following"]));
    expect(screen.getByRole("tab", { name: "Top tags" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("top-list")).toBe(list);
    expect(rowButton("Base").textContent).toBe("Unfollow");

    // The chip is there on the Following tab.
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    const row = screen.getByRole("group", { name: "Tags you follow" });
    expect(within(row).getByRole("button", { name: "#Base" })).toBeTruthy();
  });

  it("two rows pending at once; a second tap on a pending row is ignored; a failure reverts only its own row", async () => {
    const api = fakeApi([], { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await noFollowsShown();
    fireEvent.click(rowButton("Base"));
    fireEvent.click(rowButton("NFT"));
    fireEvent.click(rowButton("Base"));
    await waitFor(() => expect(posts(api)).toHaveLength(2));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(api.writes()).toHaveLength(2);
    expect(rowButton("Base").getAttribute("aria-busy")).toBe("true");
    expect(rowButton("NFT").getAttribute("aria-busy")).toBe("true");

    const base = posts(api).find((c) => (c.body as { tag: string }).tag === "#Base")!;
    const nft = posts(api).find((c) => (c.body as { tag: string }).tag === "#NFT")!;
    const limit = "You can follow up to 100 tags. Unfollow one to follow another.";
    await act(async () => base.respond(409, { error: { code: "limit_reached", message: limit } }));
    await waitFor(() => expect(rowButton("Base").textContent).toBe("Follow"));
    expect(rowStatus("Base").textContent).toBe(limit);
    expect(rowButton("NFT").textContent).toBe("Unfollow");
    expect(rowButton("NFT").getAttribute("aria-busy")).toBe("true");

    await act(async () => nft.respond(201, { follow: { tag: "nft", display: "NFT" }, added: true, firstFollow: true }));
    await waitFor(() => expect(rowButton("NFT").getAttribute("aria-busy")).toBeNull());
    expect(rowButton("NFT").textContent).toBe("Unfollow");
    expect(rowStatus("NFT").textContent).toBe("");
    expect(rowStatus("Base").textContent).toBe(limit);
  });

  it("unfollow from a row updates the chips and the timeline", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([card("2", ["base"]), card("1", ["nft"])]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    fireEvent.click(rowButton("NFT"));
    expect(rowButton("NFT").textContent).toBe("Follow");
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]).toMatchObject({ method: "DELETE", path: "/api/follows/nft" });
    await act(async () => api.writes()[0].respond(200, { tag: "nft", removed: true }));

    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #Base"]));
    const row = screen.getByRole("group", { name: "Tags you follow" });
    expect(within(row).queryByRole("button", { name: "#NFT" })).toBeNull();
  });

  it("unfollow from a chip updates the row", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([card("1", ["nft"])]), "?tag=nft": feed([card("1", ["nft"])]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    await choose("#NFT");
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #NFT" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "nft", removed: true }));
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(rowButton("NFT").getAttribute("aria-label")).toBe("Follow #NFT");
    expect(rowButton("Base").getAttribute("aria-label")).toBe("Unfollow #Base");
  });

  it("unfollowing the last tag from the Top tags tab keeps the list in place: the same element, Follow on every row", async () => {
    const api = fakeApi([BASE], { "": feed([card("1", ["base"])]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    const list = screen.getByTestId("top-list");
    fireEvent.click(rowButton("Base"));
    // While the unfollow is out the tabs stay.
    expect(screen.getByRole("tab", { name: "Top tags" })).toBeTruthy();
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, { tag: "base", removed: true }));
    await noFollowsShown();
    expect(screen.getByTestId("top-list")).toBe(list);
    expect(screen.getByTestId("top-list").closest("[hidden]")).toBeNull();
    expect(rowButton("Base").getAttribute("aria-label")).toBe("Follow #Base");
  });

  it("a page read before a follow, answered after it, does not take the new tag away", async () => {
    const server: FollowedTag[] = [BASE];
    const holding = { on: false };
    const api = fakeApi(server, { "": feed([card("1", ["base"])]), "?tag=base": feed([card("1", ["base"])]) }, { hold: () => holding.on });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    holding.on = true;
    await choose("#Base");
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    fireEvent.click(rowButton("NFT"));
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    // The server has NFT now, but the reload after the POST is read from a replica that does not yet.
    await act(async () => posts(api)[0].respond(201, { follow: { tag: "nft", display: "NFT" }, added: true, firstFollow: false }));
    await waitFor(() => expect(api.reads().filter((p) => p === "/api/following?tag=base")).toHaveLength(2));
    const [early, late] = api.calls.filter((c) => c.path === "/api/following?tag=base");
    await act(async () => late.answer!());
    await act(async () => early.answer!());
    await act(() => new Promise((r) => setTimeout(r, 20)));

    expect(rowButton("NFT").getAttribute("aria-label")).toBe("Unfollow #NFT");
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    expect(within(screen.getByRole("group", { name: "Tags you follow" })).getByRole("button", { name: "#NFT" })).toBeTruthy();
  });

  it("follow, unfollow, follow one tag with answers arriving out of order: the last change wins both ways", async () => {
    const server: FollowedTag[] = [BASE];
    const holding = { on: false };
    const api = fakeApi(server, { "": feed([card("2", ["nft"]), card("1", ["base"])]) }, { hold: () => holding.on });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    holding.on = true;
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    const followingReads = () => api.calls.filter((c) => c.method === "GET" && c.path === "/api/following");

    // 1. Follow: the server has it; the reload (R1) reads a list with NFT and stays out.
    fireEvent.click(rowButton("NFT"));
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    server.push(NFT);
    await act(async () => posts(api)[0].respond(201, { follow: { tag: "nft", display: "NFT" }, added: true, firstFollow: false }));
    await waitFor(() => expect(followingReads()).toHaveLength(2));
    const r1 = followingReads()[1];

    // 2. Unfollow, answered; then R1 (read with NFT) answers: NFT must not come back.
    fireEvent.click(rowButton("NFT"));
    await waitFor(() => expect(api.writes()).toHaveLength(2));
    server.splice(server.indexOf(NFT), 1);
    await act(async () => api.writes()[1].respond(200, { tag: "nft", removed: true }));
    await act(async () => r1.answer!());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(rowButton("NFT").getAttribute("aria-label")).toBe("Follow #NFT");

    // 3. Follow again; its reload (R2) is read from a list without NFT (a lagging read): NFT must stay followed.
    fireEvent.click(rowButton("NFT"));
    await waitFor(() => expect(posts(api)).toHaveLength(2));
    await act(async () => posts(api)[1].respond(201, { follow: { tag: "nft", display: "NFT" }, added: true, firstFollow: false }));
    await waitFor(() => expect(followingReads()).toHaveLength(3));
    await act(async () => followingReads()[2].answer!());
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(rowButton("NFT").getAttribute("aria-label")).toBe("Unfollow #NFT");

    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    expect(within(screen.getByRole("group", { name: "Tags you follow" })).getByRole("button", { name: "#NFT" })).toBeTruthy();
    // The NFT cast is back in the timeline (the reload had it; the unfollow no longer filters it).
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT", "You follow #Base"]));
  });
});

// ---------------------------------------------------------------------------
// Keeping the Top tags list in place, focus, and the review fixes on 2d77e18.

const TABS_HEIGHT = 45;
const TITLE_HEIGHT = 128;

/**
 * happy-dom has no layout. This models what sits above the Top tags list: the tabs, a visible page title with its
 * intro, and the reserved height; window.scrollY moves everything, and scrollBy clamps at 0 and `maxScroll`. An
 * element in a hidden panel has no client rects and a zero rect, as in a browser.
 */
function layoutModel({ maxScroll = 10_000 } = {}) {
  let y = 0;
  const list = () => screen.getByTestId("top-list").parentElement as HTMLElement;
  const above = () => {
    const tabs = document.querySelector('[role="tablist"]') ? TABS_HEIGHT : 0;
    const title = Array.from(document.querySelectorAll("h1")).some((h) => !h.classList.contains("sr-only") && !h.closest("[hidden]"))
      ? TITLE_HEIGHT
      : 0;
    const spacer = list().previousElementSibling as HTMLElement | null;
    const reserve = spacer?.getAttribute("aria-hidden") === "true" ? parseFloat(spacer.style.height) || 0 : 0;
    return tabs + title + reserve;
  };
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (this.closest("[hidden]") ? [] : [{}]) as unknown as DOMRectList;
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = this === list() && !this.closest("[hidden]") ? above() - y : 0;
    return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
  });
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  // Height added below the list (a short page) lets the page scroll that much further.
  const tail = () => {
    const spacer = list().nextElementSibling as HTMLElement | null;
    return spacer?.getAttribute("aria-hidden") === "true" ? parseFloat(spacer.style.height) || 0 : 0;
  };
  const scrollBy = vi.fn((_x: number, dy: number) => {
    y = Math.min(Math.max(y + dy, 0), maxScroll + tail());
  });
  window.scrollBy = scrollBy as unknown as typeof window.scrollBy;
  return {
    scrollBy,
    scrollTo: (to: number) => {
      y = to;
    },
    /** The list's top on screen (so any row's, offset by a constant), or null while hidden. */
    listTop: () => (list().closest("[hidden]") ? null : above() - y),
    tail,
    reserve: () => above() - (document.querySelector('[role="tablist"]') ? TABS_HEIGHT : 0) - (document.querySelector("h1:not(.sr-only)") ? TITLE_HEIGHT : 0),
  };
}

const unfollowedOk = (tag: string) => ({ tag, removed: true });
const followedOk = (tag: string, display: string) => ({ follow: { tag, display }, added: true, firstFollow: false });

describe("FollowingHome: list in place, focus, messages (mounted)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("first follow at the top of the page: the row stays put; the title and intro stay under the tabs", async () => {
    const layout = layoutModel();
    const api = fakeApi([], { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await noFollowsShown();
    const before = layout.listTop();
    fireEvent.click(rowButton("Base"));
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeTruthy();
    expect(layout.listTop()).toBe(before);
    expect(window.scrollY).toBe(TABS_HEIGHT);
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    await act(async () => posts(api)[0].respond(201, followedOk("base", "Base")));
    expect(layout.listTop()).toBe(before);

    // Leaving Top tags drops the intro: back on the tab, only the hidden heading.
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(screen.queryByRole("heading", { name: NO_FOLLOWS_TITLE })).toBeNull();
    expect(screen.getByRole("heading", { name: "Top tags" }).className).toBe("sr-only");
  });

  it("first follow on a page too short to scroll (a search with few results): height is added below; the row stays put", async () => {
    const layout = layoutModel({ maxScroll: 10 });
    const api = fakeApi([], { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await noFollowsShown();
    const before = layout.listTop();
    fireEvent.click(rowButton("Base"));
    expect(layout.listTop()).toBe(before);
    expect(window.scrollY).toBe(TABS_HEIGHT);
    // At least the shortfall (the model's panel has no height, so here it is a screen's worth).
    expect(layout.tail()).toBeGreaterThanOrEqual(TABS_HEIGHT - 10);
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    await act(async () => posts(api)[0].respond(201, followedOk("base", "Base")));
    expect(layout.listTop()).toBe(before);
    // Changing tabs drops it.
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(layout.tail()).toBe(0);
  });

  it("first follow scrolled halfway down: the row stays put", async () => {
    const layout = layoutModel();
    const api = fakeApi([], { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await noFollowsShown();
    layout.scrollTo(300);
    const before = layout.listTop();
    fireEvent.click(rowButton("NFT"));
    expect(layout.listTop()).toBe(before);
    expect(window.scrollY).toBe(300 + TABS_HEIGHT);
  });

  it("last unfollow near the top after a first follow: the page can't scroll back, so the height is reserved; following again takes it back", async () => {
    const layout = layoutModel();
    const api = fakeApi([], { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await noFollowsShown();
    fireEvent.click(rowButton("Base"));
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    await act(async () => posts(api)[0].respond(201, followedOk("base", "Base")));
    layout.scrollTo(0);
    const before = layout.listTop();

    fireEvent.click(rowButton("Base"));
    await waitFor(() => expect(api.writes()).toHaveLength(2));
    await act(async () => api.writes()[1].respond(200, unfollowedOk("base")));
    await noFollowsShown();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(layout.listTop()).toBe(before);
    expect(layout.reserve()).toBe(TABS_HEIGHT);

    fireEvent.click(rowButton("Base"));
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(layout.listTop()).toBe(before);
    expect(layout.reserve()).toBe(0);
    expect(window.scrollY).toBe(0);
  });

  it("last unfollow from a row on the Top tags tab: the title comes in above the list and the scroll makes up for it", async () => {
    const layout = layoutModel();
    const api = fakeApi([BASE], { "": feed([card("1", ["base"])]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    const before = layout.listTop();
    fireEvent.click(rowButton("Base"));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, unfollowedOk("base")));
    await noFollowsShown();
    expect(layout.listTop()).toBe(before);
    expect(window.scrollY).toBe(TITLE_HEIGHT - TABS_HEIGHT);
  });

  it("last unfollow from its chip: no scroll (the list was hidden), focus moves to All, then to the 'Follow a tag' title", async () => {
    const layout = layoutModel();
    const api = fakeApi([BASE], { "": feed([card("1", ["base"])]), "?tag=base": feed([card("1", ["base"])]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    await choose("#Base");
    const x = screen.getByRole("button", { name: "Unfollow #Base" });
    x.focus();
    fireEvent.click(x);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "All" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(200, unfollowedOk("base")));
    await noFollowsShown();
    expect(layout.scrollBy).not.toHaveBeenCalled();
    expect(window.scrollY).toBe(0);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: NO_FOLLOWS_TITLE }));
  });

  it("a first follow that fails after the person moved to Following: no scroll", async () => {
    const layout = layoutModel();
    const api = fakeApi([], { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await noFollowsShown();
    fireEvent.click(rowButton("Base"));
    layout.scrollBy.mockClear();
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    await act(async () => posts(api)[0].respond(503, { error: { code: "unavailable", message: "Something went wrong. Try again soon." } }));
    await noFollowsShown();
    expect(layout.scrollBy).not.toHaveBeenCalled();
  });

  it("a failed follow whose pending chip was chosen: back to All, and the newest page again", async () => {
    const api = fakeApi([NFT], { "": feed([card("1", ["nft"])]), "?tag=base": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    fireEvent.click(rowButton("Base"));
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    await choose("#Base");
    await waitFor(() => expect(posts(api)).toHaveLength(1));
    await act(async () => posts(api)[0].respond(409, { error: { code: "limit_reached", message: "You can follow up to 100 tags." } }));
    const row = screen.getByRole("group", { name: "Tags you follow" });
    await waitFor(() => expect(within(row).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true"));
    expect(within(row).queryByRole("button", { name: "#Base" })).toBeNull();
    expect(api.reads()).toEqual(["/api/following", "/api/following?tag=base", "/api/following"]);
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT"]));
  });

  it("an unfollow that empties the loaded page while other follows remain: the newest page again", async () => {
    const server: FollowedTag[] = [BASE, NFT];
    const pages: Record<string, FollowingResponse["feed"]> = { "": feed([card("2", ["base"]), card("1", ["base"])], "c1") };
    const api = fakeApi(server, pages);
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    fireEvent.click(rowButton("Base"));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    server.splice(0, 1);
    pages[""] = feed([card("0", ["nft"])]);
    await act(async () => api.writes()[0].respond(200, unfollowedOk("base")));
    await waitFor(() => expect(api.reads()).toEqual(["/api/following", "/api/following"]));
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    await waitFor(() => expect(cardKeys()).toEqual(["You follow #NFT"]));
    expect(screen.queryByText(NO_CASTS_TITLE)).toBeNull();
  });

  it("messages: a toggle clears its own tag's chip and row messages, never another tag's", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([]), "?tag=base": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    // A chip failure on Base.
    await choose("#Base");
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #Base" }));
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    await act(async () => api.writes()[0].respond(503, { error: { code: "unavailable", message: "x" } }));
    await waitFor(() => expect(screen.getByText("Couldn't unfollow #Base. Try again soon.")).toBeTruthy());

    // A row failure on NFT, then a row success on Base: Base's chip message goes, NFT's row message stays.
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    fireEvent.click(rowButton("NFT"));
    await waitFor(() => expect(api.writes()).toHaveLength(2));
    await act(async () => api.writes()[1].respond(503, { error: { code: "unavailable", message: "NFT failed." } }));
    await waitFor(() => expect(rowStatus("NFT").textContent).toBe("NFT failed."));
    fireEvent.click(rowButton("Base"));
    await waitFor(() => expect(api.writes()).toHaveLength(3));
    await act(async () => api.writes()[2].respond(200, unfollowedOk("base")));
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    expect(screen.queryByText("Couldn't unfollow #Base. Try again soon.")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(rowStatus("NFT").textContent).toBe("NFT failed.");

    // The reverse: NFT's row message goes when NFT is toggled from its chip.
    fireEvent.click(screen.getByRole("tab", { name: "Following" }));
    await choose("#NFT");
    fireEvent.click(screen.getByRole("button", { name: "Unfollow #NFT" }));
    expect(rowStatus("NFT").textContent).toBe("");
  });

  it("choosing a pill by keyboard keeps focus on it: one element per tag, the label button stays, only the × is added", async () => {
    const api = fakeApi([BASE, NFT], { "": feed([]), "?tag=base": feed([]), "?tag=nft": feed([]) });
    render(<FollowingHome topTags={TOP} client={api.client} />);
    await followingShown();
    const row = screen.getByRole("group", { name: "Tags you follow" });
    const base = within(row).getByRole("button", { name: "#Base" });
    const pill = base.parentElement as HTMLElement;
    base.focus();
    fireEvent.click(base);
    await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow #Base" })).toBeTruthy());
    expect(within(row).getByRole("button", { name: "#Base" })).toBe(base);
    expect(base.parentElement).toBe(pill);
    expect(document.activeElement).toBe(base);
    expect(base.getAttribute("aria-pressed")).toBe("true");

    // Choosing another: Base loses its × and stays the same element; NFT's label keeps focus.
    const nft = within(row).getByRole("button", { name: "#NFT" });
    nft.focus();
    fireEvent.click(nft);
    await waitFor(() => expect(screen.getByRole("button", { name: "Unfollow #NFT" })).toBeTruthy());
    expect(document.activeElement).toBe(nft);
    expect(screen.queryByRole("button", { name: "Unfollow #Base" })).toBeNull();
    expect(within(row).getByRole("button", { name: "#Base" })).toBe(base);
    expect(base.getAttribute("aria-pressed")).toBe("false");
    // Same wrapper for chosen and not chosen.
    expect(nft.parentElement?.tagName).toBe(pill.tagName);
  });

  it("ARIA: the Following tab controls its panel only while that panel is in the page", async () => {
    const api = fakeApi([BASE], { "": feed([]) });
    render(<FollowingHome topTags={TOP_LIST} client={api.client} />);
    await followingShown();
    const tab = screen.getByRole("tab", { name: "Following" });
    expect(document.getElementById(tab.getAttribute("aria-controls") ?? "")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Top tags" }));
    expect(screen.getByRole("tab", { name: "Following" }).hasAttribute("aria-controls")).toBe(false);
    const top = screen.getByRole("tab", { name: "Top tags" });
    expect(document.getElementById(top.getAttribute("aria-controls") ?? "")).toBeTruthy();
  });
});
