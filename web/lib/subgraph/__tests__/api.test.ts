import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeCursor, encodeCursor } from "@/lib/subgraph/cursor";

vi.mock("server-only", () => ({}));

// Stand-in for next/cache's unstable_cache with the same contract: the result
// is stored under keyParts when the function resolves; nothing is stored when
// it throws.
const cacheMock = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const wraps: { keyParts: string[]; options: { revalidate?: number; tags?: string[] } }[] = [];
  return { store, wraps };
});
vi.mock("next/cache", () => ({
  unstable_cache:
    (fn: () => Promise<unknown>, keyParts: string[], options: { revalidate?: number; tags?: string[] }) =>
    async () => {
      cacheMock.wraps.push({ keyParts, options });
      const key = JSON.stringify(keyParts);
      if (cacheMock.store.has(key)) return cacheMock.store.get(key);
      const value = await fn();
      cacheMock.store.set(key, value);
      return value;
    },
}));
import {
  getAllTags,
  getFeed,
  getTag,
  getTagFeed,
  getTaggerFeed,
  getTagsFeed,
  getTopTags,
  getTotals,
  PAGE_SIZE,
  REVALIDATE_ALL_TAGS_S,
  REVALIDATE_NEWEST_S,
  REVALIDATE_OLDER_S,
  SubgraphError,
  type RawRecord,
} from "@/lib/subgraph";

// The gateway URL is key-free; the key travels in a header. Errors must carry neither.
const SECRET_URL = "https://gateway.thegraph.com/api/deployments/id/QmVzYYJzDsEt9oBTLirapZrkYX5HY6SZZNtQ2xP5wik5UF";
const API_KEY = "SECRETKEY123";
const STUDIO_URL = "https://api.studio.thegraph.com/query/87165/ets-base-sepolia-staging/v0.1.2";
const CHANNEL = "0xfbe66d895ce170f96ab0eb859d374f0b2eaac322";

type Call = { url: string; init: RequestInit & { next?: { revalidate?: number; tags?: string[] } } };
let calls: Call[];

function mockFetch(...responses: (Response | Error)[]) {
  const queue = [...responses];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: Call["init"]) => {
      calls.push({ url, init });
      const next = queue.shift();
      if (!next) throw new Error("unexpected fetch");
      if (next instanceof Error) throw next;
      return next;
    }),
  );
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function body(i = 0): { query: string; variables: Record<string, unknown> } {
  return JSON.parse(String(calls[i].init.body));
}

function record(n: number, timestamp = String(2_000_000_000 - n)): RawRecord {
  const hex = n.toString(16).padStart(40, "0");
  return {
    id: String(1000 + n),
    txnHash: `0x${hex.padStart(64, "0")}`,
    timestamp,
    target: { targetURI: `https://warpcast.com/~/conversations/0x${hex}` },
    tags: [{ id: "16", machineName: "farcaster", displayVersion: "#Farcaster" }],
    tagger: { id: "0xABCDEF0000000000000000000000000000000001" },
  };
}

const lastWrap = () => cacheMock.wraps[cacheMock.wraps.length - 1];

beforeEach(() => {
  calls = [];
  cacheMock.store.clear();
  cacheMock.wraps.length = 0;
  vi.stubEnv("SUBGRAPH_URL", SECRET_URL);
  vi.stubEnv("SUBGRAPH_API_KEY", API_KEY);
  vi.stubEnv("TAGCASTER_CHANNEL_ADDRESS", "0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("getFeed", () => {
  it("POSTs JSON, filters to the lowercased channel, caches the newest page for 30 s", async () => {
    mockFetch(json({ data: { taggingRecords: [record(1)] } }));
    await getFeed();
    expect(calls[0].url).toBe(SECRET_URL);
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("content-type")).toBe("application/json");
    expect(body().variables).toEqual({ where: { channel: CHANNEL }, first: PAGE_SIZE + 1 });
    // The fetch itself is never cached; the cache sits on the parsed result.
    expect(calls[0].init.cache).toBe("no-store");
    expect(calls[0].init.next).toBeUndefined();
    expect(lastWrap().options).toEqual({ revalidate: REVALIDATE_NEWEST_S, tags: ["subgraph", "subgraph:feed"] });
  });

  it("keys the cache on a hashed endpoint, the query and the variables, never the raw URL", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }), json({ data: { taggingRecords: [] } }));
    await getFeed();
    const newest = lastWrap().keyParts;
    expect(newest.join("|")).not.toContain("SECRETKEY123");
    expect(newest).toContain(JSON.stringify({ where: { channel: CHANNEL }, first: PAGE_SIZE + 1 }));
    expect(newest.some((p) => p.includes("TagcasterFeed"))).toBe(true);
    await getFeed({ cursor: encodeCursor({ timestamp: "5", id: "6" }) });
    expect(lastWrap().keyParts).not.toEqual(newest);
  });

  it("serves a repeat call from the cache", async () => {
    mockFetch(json({ data: { taggingRecords: [record(1)] } }));
    const a = await getFeed();
    const b = await getFeed();
    expect(b).toEqual(a);
    expect(calls).toHaveLength(1);
  });

  it("never caches a GraphQL-errors response (HTTP 200)", async () => {
    mockFetch(
      json({ data: null, errors: [{ message: "indexer unavailable" }] }),
      json({ data: { taggingRecords: [record(1)] } }),
    );
    await expect(getFeed()).rejects.toMatchObject({ code: "graphql" });
    expect(cacheMock.store.size).toBe(0);
    const page = await getFeed();
    expect(page.records).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it("never caches a data: null body", async () => {
    mockFetch(json({ data: null }), json({ data: { taggingRecords: [] } }));
    await expect(getFeed({ cursor: encodeCursor({ timestamp: "5", id: "6" }) })).rejects.toMatchObject({
      code: "invalid_response",
    });
    expect(cacheMock.store.size).toBe(0);
    await expect(getFeed({ cursor: encodeCursor({ timestamp: "5", id: "6" }) })).resolves.toBeTruthy();
  });

  it("fails with a typed error when the subgraph hands back an id the cursor cannot carry", async () => {
    const rows = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => record(i));
    rows[PAGE_SIZE - 1] = { ...rows[PAGE_SIZE - 1], id: "bad id!" };
    mockFetch(json({ data: { taggingRecords: rows } }));
    await expect(getFeed()).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("maps records to ViewRecord", async () => {
    const bad = { ...record(2), target: { targetURI: "https://example.com/x" } };
    mockFetch(json({ data: { taggingRecords: [record(1), bad] } }));
    const page = await getFeed();
    expect(page.records[0]).toEqual({
      id: "1001",
      txHash: `0x${"1".padStart(64, "0")}`,
      timestamp: 1_999_999_999,
      castHash: `0x${"1".padStart(40, "0")}`,
      tagger: "0xabcdef0000000000000000000000000000000001",
      tags: [{ id: "16", machineName: "farcaster", display: "#Farcaster", coinAddress: null }],
    });
    expect(page.records[1].castHash).toBeNull();
  });

  it("carries a tag's TAG coin address only when the tag is TOKENIZED with a valid address", async () => {
    const coin = "0xC8A0665AEA360CAEBE6E8D18B7D7C9967903CCCC";
    const withTags = (tags: object[]) => ({ ...record(1), tags });
    mockFetch(
      json({
        data: {
          taggingRecords: [
            withTags([
              { id: "1", machineName: "a", displayVersion: "#a", status: "TOKENIZED", coinAddress: coin },
              { id: "2", machineName: "b", displayVersion: "#b", status: "REGISTERED", coinAddress: null },
              { id: "3", machineName: "c", displayVersion: "#c", status: "TOKENIZED", coinAddress: "0x123" },
              { id: "4", machineName: "d", displayVersion: "#d", status: "REGISTERED", coinAddress: coin },
            ]),
          ],
        },
      }),
    );
    const [rec] = (await getFeed()).records;
    expect(rec.tags.map((t) => t.coinAddress)).toEqual([coin.toLowerCase(), null, null, null]);
  });

  it("returns nextCursor null when the page is the last one", async () => {
    mockFetch(json({ data: { taggingRecords: Array.from({ length: PAGE_SIZE }, (_, i) => record(i)) } }));
    const page = await getFeed();
    expect(page.records).toHaveLength(PAGE_SIZE);
    expect(page.nextCursor).toBeNull();
  });

  it("returns nextCursor null for an empty feed", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    expect(await getFeed()).toEqual({ records: [], nextCursor: null });
  });

  it("returns a cursor at the 20th record when a 21st exists", async () => {
    const rows = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => record(i));
    mockFetch(json({ data: { taggingRecords: rows } }));
    const page = await getFeed();
    expect(page.records).toHaveLength(PAGE_SIZE);
    const last = rows[PAGE_SIZE - 1];
    expect(decodeCursor(page.nextCursor!)).toEqual({ timestamp: last.timestamp, id: last.id });
  });

  it("pages by cursor with the id tie-break and caches older pages for a day", async () => {
    const cursor = encodeCursor({ timestamp: "1795881723", id: "4130" });
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getFeed({ cursor });
    expect(body().variables.where).toEqual({
      and: [{ channel: CHANNEL }, { or: [{ timestamp_lt: "1795881723" }, { timestamp: "1795881723", id_lt: "4130" }] }],
    });
    expect(lastWrap().options.revalidate).toBe(REVALIDATE_OLDER_S);
  });

  it("treats an empty cursor as the newest page", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getFeed({ cursor: "" });
    expect(lastWrap().options.revalidate).toBe(REVALIDATE_NEWEST_S);
  });

  it("rejects an invalid cursor before fetching", async () => {
    mockFetch();
    await expect(getFeed({ cursor: "garbage!" })).rejects.toMatchObject({ code: "invalid_input" });
    expect(calls).toHaveLength(0);
  });
});

describe("getTagFeed / getTaggerFeed", () => {
  it("normalizes the tag name to lowercase without #", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getTagFeed("  #FarCaster ");
    expect(body().variables.where).toEqual({ channel: CHANNEL, tags_: { machineName: "farcaster" } });
    expect(lastWrap().options.tags).toEqual(["subgraph", "subgraph:tag:farcaster"]);
  });

  it("folds ASCII case only, keeping non-ASCII letters as written", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }), json({ data: { taggingRecords: [] } }));
    await getTagFeed("#Âmnhạc");
    expect(body(0).variables.where).toEqual({ channel: CHANNEL, tags_: { machineName: "Âmnhạc" } });
    const first = lastWrap().keyParts;
    await getTagFeed("ÂMNHạC");
    // Same normalized name, same cache entry: served without a second fetch.
    expect(lastWrap().keyParts).toEqual(first);
    expect(calls).toHaveLength(1);
  });

  it("rejects an empty tag name", async () => {
    mockFetch();
    await expect(getTagFeed(" # ")).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("lowercases a valid tagger address", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getTaggerFeed("0x40D016577A4310B2F018C5E39B13AC9D2893EEC0");
    expect(body().variables.where).toEqual({ channel: CHANNEL, tagger: "0x40d016577a4310b2f018c5e39b13ac9d2893eec0" });
  });

  it.each(["0x40d0", "40d016577a4310b2f018c5e39b13ac9d2893eec0", "0xZZd016577a4310b2f018c5e39b13ac9d2893eec0", ""])(
    "rejects tagger %j",
    async (addr) => {
      mockFetch();
      await expect(getTaggerFeed(addr)).rejects.toMatchObject({ code: "invalid_input" });
      expect(calls).toHaveLength(0);
    },
  );
});

describe("getTagsFeed", () => {
  const hundred = Array.from({ length: 100 }, (_, i) => `Tag${String(i).padStart(3, "0")}`);

  it("filters with tags_.machineName_in: normalized, deduped and sorted, so order does not change the query", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getTagsFeed(["#Nft", "base", "BASE", "Âmnhạc"]);
    expect(body().variables.where).toEqual({ channel: CHANNEL, tags_: { machineName_in: ["base", "nft", "Âmnhạc"] } });
    expect(lastWrap().options.tags).toEqual(["subgraph", "subgraph:tags"]);
    const first = lastWrap().keyParts;
    await getTagsFeed(["Âmnhạc", "nft", "base"]);
    expect(lastWrap().keyParts).toEqual(first);
    expect(calls).toHaveLength(1);
  });

  it("takes 100 tags; the cursor page wraps the filter in and/or, independent of the tag set", async () => {
    const cursor = encodeCursor({ timestamp: "1999999990", id: "1010" });
    mockFetch(json({ data: { taggingRecords: [] } }), json({ data: { taggingRecords: [] } }));
    await getTagsFeed(hundred, { cursor });
    const names = hundred.map((t) => t.toLowerCase());
    expect(body(0).variables.where).toEqual({
      and: [
        { channel: CHANNEL, tags_: { machineName_in: names } },
        { or: [{ timestamp_lt: "1999999990" }, { timestamp: "1999999990", id_lt: "1010" }] },
      ],
    });
    // After an unfollow the same cursor continues with the smaller set.
    await getTagsFeed(hundred.slice(1), { cursor });
    expect((body(1).variables.where as { and: unknown[] }).and[1]).toEqual({
      or: [{ timestamp_lt: "1999999990" }, { timestamp: "1999999990", id_lt: "1010" }],
    });
  });

  it("refuses no tags, more than 100, or an invalid name before fetching", async () => {
    mockFetch();
    await expect(getTagsFeed([])).rejects.toMatchObject({ code: "invalid_input" });
    await expect(getTagsFeed([...hundred, "one-more"])).rejects.toMatchObject({ code: "invalid_input" });
    await expect(getTagsFeed(["base", " # "])).rejects.toMatchObject({ code: "invalid_input" });
    expect(calls).toHaveLength(0);
  });

  it("returns each record once with a cursor at the 20th, like any feed", async () => {
    const rows = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => record(i));
    mockFetch(json({ data: { taggingRecords: rows } }));
    const page = await getTagsFeed(["farcaster", "base"]);
    expect(page.records).toHaveLength(PAGE_SIZE);
    expect(decodeCursor(page.nextCursor ?? "")).toEqual({ timestamp: rows[PAGE_SIZE - 1].timestamp, id: rows[PAGE_SIZE - 1].id });
  });
});

describe("getTag", () => {
  it("returns the tag or null", async () => {
    mockFetch(
      json({ data: { tags: [{ id: "16", machineName: "farcaster", displayVersion: "#Farcaster" }] } }),
      json({ data: { tags: [] } }),
    );
    expect(await getTag("Farcaster")).toEqual({
      id: "16",
      machineName: "farcaster",
      displayVersion: "#Farcaster",
      coin: null,
    });
    expect(body().variables).toEqual({ machineName: "farcaster" });
    expect(await getTag("nope")).toBeNull();
  });

  it("returns the tag's TAG coin and its mint time", async () => {
    const raw = {
      id: "9",
      machineName: "bitcoin",
      displayVersion: "#bitcoin",
      status: "TOKENIZED",
      coinAddress: "0xC8A0665AEA360CAEBE6E8D18B7D7C9967903CCCC",
    };
    mockFetch(
      json({ data: { tags: [{ ...raw, mintedAt: "1797566144" }] } }),
      json({ data: { tags: [{ ...raw, machineName: "bitcoin2", mintedAt: "0" }] } }),
    );
    expect((await getTag("bitcoin"))?.coin).toEqual({
      address: "0xc8a0665aea360caebe6e8d18b7d7c9967903cccc",
      mintedAt: 1797566144,
    });
    expect((await getTag("bitcoin2"))?.coin).toEqual({
      address: "0xc8a0665aea360caebe6e8d18b7d7c9967903cccc",
      mintedAt: null,
    });
  });

  it("caches a lookup, including a null one, for 30 s at most", async () => {
    mockFetch(json({ data: { tags: [] } }));
    await getTag("later");
    expect(lastWrap().options.revalidate).toBeLessThanOrEqual(30);
  });

  it("finds a tag whose machine name keeps non-ASCII letters", async () => {
    mockFetch(json({ data: { tags: [{ id: "20", machineName: "Âmnhạc", displayVersion: "#Âmnhạc" }] } }));
    expect(await getTag("#ÂMNHạC")).toEqual({ id: "20", machineName: "Âmnhạc", displayVersion: "#Âmnhạc", coin: null });
    expect(body().variables).toEqual({ machineName: "Âmnhạc" });
  });
});

describe("getTopTags / getTotals", () => {
  const tag = (id: string, m: string) => ({ id, machineName: m, displayVersion: `#${m}` });
  const windowData = {
    channel: { taggingRecordsPublished: "5" },
    taggingRecords: [
      { tags: [tag("1", "base"), tag("2", "farcaster")], tagger: { id: "0xA" } },
      { tags: [tag("2", "farcaster")], tagger: { id: "0xa" } },
      { tags: [tag("3", "art"), tag("2", "farcaster")], tagger: { id: "0xb" } },
      { tags: [tag("1", "base")], tagger: { id: "0xc" } },
      { tags: null, tagger: null },
    ],
  };

  it("counts tags over the window, most used first, ties by name", async () => {
    mockFetch(json({ data: windowData }));
    const top = await getTopTags(3);
    expect(body().variables).toEqual({ channel: CHANNEL, channelRef: CHANNEL, first: 1000 });
    expect(top).toEqual({
      windowSize: 5,
      complete: true,
      tags: [
        { id: "2", machineName: "farcaster", display: "#farcaster", coinAddress: null, recordCount: 3 },
        { id: "1", machineName: "base", display: "#base", coinAddress: null, recordCount: 2 },
        { id: "3", machineName: "art", display: "#art", coinAddress: null, recordCount: 1 },
      ],
    });
  });

  it("marks the window incomplete when it is full", async () => {
    const full = Array.from({ length: 1000 }, () => ({ tags: [tag("1", "base")], tagger: { id: "0xa" } }));
    mockFetch(json({ data: { channel: { taggingRecordsPublished: "5000" }, taggingRecords: full } }));
    expect(await getTopTags(1)).toMatchObject({ windowSize: 1000, complete: false });
  });

  it("marks a window of exactly 1000 records complete when the channel has 1000", async () => {
    const full = Array.from({ length: 1000 }, () => ({ tags: [tag("1", "base")], tagger: { id: "0xa" } }));
    mockFetch(json({ data: { channel: { taggingRecordsPublished: "1000" }, taggingRecords: full } }));
    expect(await getTopTags(1)).toMatchObject({ windowSize: 1000, complete: true });
  });

  it("rejects a bad limit", async () => {
    mockFetch();
    await expect(getTopTags(0)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(getTopTags(1.5)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("takes the record count from the channel counter and taggers from the window", async () => {
    mockFetch(json({ data: { ...windowData, firstRecord: [{ timestamp: "1795828745" }] } }));
    expect(await getTotals()).toEqual({
      recordCount: 5,
      firstRecordAt: 1795828745,
      last24h: { count: 0, atLeast: false },
      taggers: { count: 3, windowSize: 5, complete: true },
    });
    expect(body().query).toContain("firstRecord: taggingRecords(first: 1, orderBy: timestamp, orderDirection: asc");
  });

  describe("last 24 hours", () => {
    const NOW = 1_800_000_000_000; // ms
    const at = (secondsAgo: number) => ({ timestamp: String(NOW / 1000 - secondsAgo), tags: [], tagger: { id: "0xa" } });
    const full = Array.from({ length: 1000 }, () => at(60));

    it("counts records in the 24 hours before now", async () => {
      mockFetch(
        json({
          data: { channel: { taggingRecordsPublished: "4" }, taggingRecords: [at(10), at(86_399), at(86_400), at(90_000)] },
        }),
      );
      expect((await getTotals(NOW)).last24h).toEqual({ count: 2, atLeast: false });
      expect(body().query).toMatch(/taggingRecords\(\s*first: \$first[\s\S]*?\{\s*timestamp/);
    });

    it("marks a full window that is all that recent as a lower bound", async () => {
      mockFetch(json({ data: { channel: { taggingRecordsPublished: "5000" }, taggingRecords: full } }));
      expect((await getTotals(NOW)).last24h).toEqual({ count: 1000, atLeast: true });
    });

    it("does not when the full window reaches past the 24 hours", async () => {
      mockFetch(json({ data: { channel: { taggingRecordsPublished: "5000" }, taggingRecords: [...full.slice(1), at(90_000)] } }));
      expect((await getTotals(NOW)).last24h).toEqual({ count: 999, atLeast: false });
    });
  });

  it("leaves the first-record time null when it is missing or malformed, without failing", async () => {
    for (const firstRecord of [undefined, null, [], [{ timestamp: "abc" }], [{ timestamp: "0" }]]) {
      mockFetch(json({ data: { ...windowData, firstRecord } }));
      expect(await getTotals()).toMatchObject({ recordCount: 5, firstRecordAt: null });
    }
  });

  it("reports zero for a channel the subgraph has not indexed", async () => {
    mockFetch(json({ data: { channel: null, taggingRecords: [] } }));
    expect(await getTotals()).toEqual({
      recordCount: 0,
      firstRecordAt: null,
      last24h: { count: 0, atLeast: false },
      taggers: { count: 0, windowSize: 0, complete: true },
    });
  });

  it("errors on a malformed counter instead of inventing a count", async () => {
    mockFetch(json({ data: { channel: { taggingRecordsPublished: "abc" }, taggingRecords: [] } }));
    await expect(getTotals()).rejects.toMatchObject({ code: "invalid_response" });
  });
});

describe("getAllTags", () => {
  const tag = (id: string, m: string) => ({ id, machineName: m, displayVersion: `#${m}` });
  // ids sort as strings; zero-padding keeps page order and id order the same.
  const rec = (n: number, tags: ReturnType<typeof tag>[], timestamp = String(1_795_828_745 + n)) => ({
    id: String(n).padStart(6, "0"),
    timestamp,
    tags,
  });

  it("counts every record across pages, most used first, ties by name", async () => {
    const first = Array.from({ length: 1000 }, (_, i) => rec(i + 1, [tag("1", "base")]));
    first[0] = rec(1, [tag("2", "farcaster"), tag("1", "base")], "1795828745");
    const second = [rec(1001, [tag("3", "art")]), rec(1002, [tag("2", "farcaster")]), rec(1003, [])];
    mockFetch(json({ data: { taggingRecords: first } }), json({ data: { taggingRecords: second } }));
    const all = await getAllTags();
    expect(all).toEqual({
      recordCount: 1003,
      firstRecordAt: 1795828745,
      tags: [
        { id: "1", machineName: "base", display: "#base", coinAddress: null, recordCount: 1000 },
        { id: "2", machineName: "farcaster", display: "#farcaster", coinAddress: null, recordCount: 2 },
        { id: "3", machineName: "art", display: "#art", coinAddress: null, recordCount: 1 },
      ],
    });
    expect(body(0).variables).toEqual({ channelRef: CHANNEL, after: "", first: 1000 });
    expect(body(1).variables).toEqual({ channelRef: CHANNEL, after: "001000", first: 1000 });
    expect(lastWrap().options.revalidate).toBe(REVALIDATE_ALL_TAGS_S);
  });

  it("is empty for a channel with no records", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    expect(await getAllTags()).toEqual({ recordCount: 0, firstRecordAt: null, tags: [] });
  });

  it("errors when a full page does not move the id cursor forward", async () => {
    const page = Array.from({ length: 1000 }, () => rec(0, [tag("1", "base")]));
    mockFetch(json({ data: { taggingRecords: page } }), json({ data: { taggingRecords: page } }));
    await expect(getAllTags()).rejects.toMatchObject({ code: "invalid_response" });
    expect(calls).toHaveLength(2);
  });
});

describe("errors", () => {
  async function failure(...responses: (Response | Error)[]): Promise<SubgraphError> {
    mockFetch(...responses);
    try {
      await getFeed();
    } catch (err) {
      expect(err).toBeInstanceOf(SubgraphError);
      const e = err as SubgraphError;
      expect(e.message).not.toContain("SECRETKEY123");
      expect(e.message).not.toContain(SECRET_URL);
      expect(JSON.stringify({ ...e, stack: undefined })).not.toContain("SECRETKEY123");
      return e;
    }
    throw new Error("expected a SubgraphError");
  }

  it("maps a non-200 status", async () => {
    const e = await failure(new Response("bad gateway", { status: 502 }));
    expect(e.code).toBe("http");
    expect(e.status).toBe(502);
    expect(e.message).toContain("gateway.thegraph.com");
  });

  it("maps a GraphQL errors array, redacting the URL", async () => {
    const e = await failure(
      json({ errors: [{ message: `indexer at ${SECRET_URL} failed` }, { message: "second" }] }),
    );
    expect(e.code).toBe("graphql");
    expect(e.message).toContain("indexer at <subgraph-url> failed");
    expect(e.message).toContain("+1 more");
  });

  it("maps a 200 with errors and partial data to graphql", async () => {
    const e = await failure(json({ data: { taggingRecords: [] }, errors: [{ message: "store error" }] }));
    expect(e.code).toBe("graphql");
  });

  it("maps a body without data", async () => {
    expect((await failure(json({}))).code).toBe("invalid_response");
  });

  it("maps a non-JSON body", async () => {
    expect((await failure(new Response("<html>", { status: 200 }))).code).toBe("invalid_response");
  });

  it("maps a network failure without echoing its message", async () => {
    const err = new TypeError(`fetch failed for ${SECRET_URL}`, {
      cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
    });
    const e = await failure(err);
    expect(e.code).toBe("network");
    expect(e.message).toBe("Subgraph request to gateway.thegraph.com failed (ECONNREFUSED)");
  });

  it("maps a timeout", async () => {
    const err = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    expect((await failure(err)).code).toBe("timeout");
  });

  it("fails clearly when SUBGRAPH_URL is missing", async () => {
    vi.stubEnv("SUBGRAPH_URL", "");
    mockFetch();
    await expect(getFeed()).rejects.toMatchObject({ code: "config", message: "SUBGRAPH_URL is not set" });
  });

  it("fails before fetching when the gateway has no SUBGRAPH_API_KEY", async () => {
    vi.stubEnv("SUBGRAPH_API_KEY", "");
    mockFetch();
    await expect(getFeed()).rejects.toMatchObject({ code: "config", message: /SUBGRAPH_API_KEY is not set/ });
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["auth error: invalid bearer token", "API key"],
    ["auth error: API key not found", "API key"],
    ["Payment required for subsequent requests for this API key", "billing"],
    ["Spending limit reached", "billing"],
    ["monthly free query limit exceeded", "billing"],
  ])("maps a 200 with %j to upstream_auth (%s), fixed text, uncached", async (message, category) => {
    const e = await failure(json({ errors: [{ message }] }));
    expect(e.code).toBe("upstream_auth");
    expect(e.message).toBe(`Subgraph endpoint gateway.thegraph.com refused the request (HTTP 200 with errors): ${category}`);
    expect(cacheMock.store.size).toBe(0);
  });

  it("keeps a partial or masked key echoed with an auth error out of the message", async () => {
    const partial = `${API_KEY.slice(0, 8)}…`;
    const e = await failure(json({ errors: [{ message: `auth error: API key ${partial} (${API_KEY.slice(4)}) invalid` }] }));
    expect(e.code).toBe("upstream_auth");
    expect(e.message).not.toContain(API_KEY.slice(0, 8));
    expect(e.message).not.toContain(API_KEY.slice(4));
  });

  it("finds an auth error that is not the first entry", async () => {
    const e = await failure(json({ errors: [{ message: "store error" }, { message: "payment required" }] }));
    expect(e.code).toBe("upstream_auth");
  });

  it("keeps an ordinary GraphQL error that mentions an author field as graphql", async () => {
    const e = await failure(json({ errors: [{ message: "Type `Query` has no field `author`" }] }));
    expect(e.code).toBe("graphql");
  });

  it.each([401, 402, 403])("maps HTTP %i to upstream_auth with its status", async (status) => {
    const e = await failure(new Response("no", { status }));
    expect(e.code).toBe("upstream_auth");
    expect(e.status).toBe(status);
  });

  it("redacts a bare key echoed by the upstream", async () => {
    const auth = await failure(json({ errors: [{ message: `auth error: API key ${API_KEY} is invalid` }] }));
    expect(auth.message).not.toContain(API_KEY);
    const plain = await failure(json({ errors: [{ message: `token=${API_KEY}; indexer down` }] }));
    expect(plain.code).toBe("graphql");
    expect(plain.message).toContain("<redacted-key>");
  });
});

describe("gateway auth and redirects", () => {
  const authHeader = (i = 0) => new Headers(calls[i].init.headers).get("authorization");

  it("sends the key as a Bearer header to the gateway, never in the URL", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getFeed();
    expect(authHeader()).toBe(`Bearer ${API_KEY}`);
    expect(calls[0].url).toBe(SECRET_URL);
    expect(calls[0].url).not.toContain(API_KEY);
  });

  it("does not send the key to Studio or any other host", async () => {
    for (const url of [STUDIO_URL, "https://example.test/subgraphs/name/ets", "http://localhost:8000/subgraphs/name/x"]) {
      calls = [];
      cacheMock.store.clear();
      vi.stubEnv("SUBGRAPH_URL", url);
      mockFetch(json({ data: { taggingRecords: [] } }));
      await getFeed();
      expect(calls[0].url).toBe(url);
      expect(authHeader()).toBeNull();
      expect(JSON.stringify(calls[0].init)).not.toContain(API_KEY);
    }
  });

  it("refuses redirects on every request", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getFeed();
    expect(calls[0].init.redirect).toBe("error");
  });

  it("maps a refused redirect to network without echoing its message", async () => {
    mockFetch(new TypeError(`fetch failed: unexpected redirect to https://evil.test/?k=${API_KEY}`));
    await expect(getFeed()).rejects.toMatchObject({
      code: "network",
      message: "Subgraph request to gateway.thegraph.com failed",
    });
    expect(cacheMock.store.size).toBe(0);
  });

  it("keeps the API key out of the cache key", async () => {
    mockFetch(json({ data: { taggingRecords: [] } }));
    await getFeed();
    expect(lastWrap().keyParts.join("|")).not.toContain(API_KEY);
  });
});
