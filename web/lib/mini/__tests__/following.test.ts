import { describe, expect, it } from "vitest";
import { createMiniApiClient, createMiniAuthSource } from "@/lib/mini/api-client";
import {
  appendCards,
  followingPath,
  isFollowingResponse,
  loadFollowing,
  matchedLabel,
  withoutUnfollowed,
  type FollowingCard,
} from "@/lib/mini/following";

const card = (key: string, matched: string[]): FollowingCard => ({
  key,
  matched,
  card: {
    tags: matched.map((m) => ({ machineName: m, display: m })),
    tagger: "0xabc",
    recordTime: 1,
    links: { etscan: null, tx: null, farcaster: null },
    taggerHref: "https://tagcaster.app/tagger/0xabc",
    cast: { state: "unavailable", reason: "fetch_failed" },
  },
});

describe("followingPath", () => {
  it("sends only a cursor and a tag, the tag as its follow key", () => {
    expect(followingPath()).toBe("/api/following");
    expect(followingPath({ cursor: "abc" })).toBe("/api/following?cursor=abc");
    expect(followingPath({ tag: "#Base", cursor: "abc" })).toBe("/api/following?tag=base&cursor=abc");
    expect(followingPath({ tag: "Âmnhạc" })).toBe(`/api/following?tag=${encodeURIComponent("Âmnhạc")}`);
  });
});

describe("appendCards", () => {
  it("adds older cards after the shown ones, never one twice", () => {
    const shown = [card("3", ["a"]), card("2", ["a"])];
    expect(appendCards(shown, [card("2", ["a"]), card("1", ["b"]), card("1", ["b"])]).map((c) => c.key)).toEqual(["3", "2", "1"]);
    expect(appendCards(shown, [card("3", ["a"])])).toBe(shown);
  });
});

describe("withoutUnfollowed", () => {
  it("drops an unfollowed tag from the labels, and a card left with none", () => {
    const cards = [card("3", ["a", "b"]), card("2", ["b"]), card("1", ["a"])];
    const after = withoutUnfollowed(cards, new Set(["b"]));
    expect(after.map((c) => [c.key, c.matched])).toEqual([
      ["3", ["a"]],
      ["1", ["a"]],
    ]);
    // Unchanged cards are the same objects.
    expect(after[1]).toBe(cards[2]);
  });

  it("keeps tags it was not told about (followed on another device), and the list itself when nothing was unfollowed", () => {
    const cards = [card("2", ["new"]), card("1", ["a"])];
    expect(withoutUnfollowed(cards, new Set(["a"])).map((c) => c.key)).toEqual(["2"]);
    expect(withoutUnfollowed(cards, new Set())).toBe(cards);
  });
});

describe("matchedLabel", () => {
  it("names each followed tag as the person followed it", () => {
    const follows = [
      { tag: "base", display: "Base" },
      { tag: "nft", display: "NFT" },
    ];
    expect(matchedLabel(["base"], follows)).toBe("You follow #Base");
    expect(matchedLabel(["nft", "base"], follows)).toBe("You follow #NFT and #Base");
    expect(matchedLabel(["base", "nft", "other"], follows)).toBe("You follow #Base, #NFT and #other");
    expect(matchedLabel(["other"], follows)).toBe("You follow #other");
  });
});

describe("loadFollowing", () => {
  const client = (body: unknown, status = 200) => {
    const auth = createMiniAuthSource();
    auth.set({ getToken: () => Promise.resolve({ token: "t" }) });
    const paths: string[] = [];
    return {
      paths,
      client: createMiniApiClient({
        auth,
        fetch: async (path) => {
          paths.push(path);
          return new Response(JSON.stringify(body), { status });
        },
      }),
    };
  };

  it("returns a well-formed response", async () => {
    const body = { follows: [{ tag: "a", display: "A" }], count: 1, limit: 100, tag: null, feed: { cards: [card("1", ["a"])], nextCursor: null, hiddenDeleted: 0 } };
    const c = client(body);
    expect(await loadFollowing(c.client, { tag: "A", cursor: "x" })).toEqual({ ok: true, status: 200, data: body });
    expect(c.paths).toEqual(["/api/following?tag=a&cursor=x"]);
  });

  it("a malformed answer is a bad_response failure", async () => {
    expect(isFollowingResponse({ follows: "nope" })).toBe(false);
    expect(isFollowingResponse({ follows: [], feed: { cards: [{}], nextCursor: null } })).toBe(false);
    expect(isFollowingResponse({ follows: [], feed: null })).toBe(true);
    expect(await loadFollowing(client({ follows: [{ tag: 1 }] }).client)).toMatchObject({ ok: false, code: "bad_response" });
  });

  it("passes the API's error through", async () => {
    const res = await loadFollowing(client({ error: { code: "unavailable", message: "Down." } }, 503).client);
    expect(res).toEqual({ ok: false, status: 503, code: "unavailable", message: "Down." });
  });
});
