import { describe, expect, it } from "vitest";
import type { Cast, CastResult } from "@/lib/casts/types";
import type { ViewRecord } from "@/lib/subgraph/types";
import { castResultFor, recordToCard, tagHref, taggerHref } from "@/lib/view/record-to-card";
import { profileFromCards } from "@/lib/view/profile";

const BASE = "https://sepolia.scan.ets.xyz";
const HASH = "0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1";
const TX = "0x4f75572df39928cb7cf80a7072ca325ebc054f000937c8acaff66d1607c133f1";
const TAGGER = "0xc77d66286d8832112225de79717fbaac4727a901";

function record(overrides: Partial<ViewRecord> = {}): ViewRecord {
  return {
    id: "6941",
    txHash: TX,
    timestamp: 1795838700,
    castHash: HASH,
    tagger: TAGGER,
    tags: [
      { id: "16", machineName: "farcaster", display: "#Farcaster", coinAddress: null },
      { id: "20", machineName: "Âmnhạc", display: "#Âmnhạc", coinAddress: "0xc8a0665aea360caebe6e8d18b7d7c9967903cccc" },
    ],
    ...overrides,
  };
}

const CAST: Cast = {
  hash: HASH,
  timestamp: "2026-11-28T04:05:00.000Z",
  text: "hello #Farcaster",
  author: { fid: 1, username: "yerbearserker", displayName: "Yer", pfpUrl: "https://img.example/p.png" },
  embeds: [
    { kind: "image", url: "https://img.example/a.png" },
    { kind: "cast", hash: "0x2c33f80f9f86156a7a455e8679ea199cf9cd12ef", text: "quoted" },
    { kind: "cast", hash: "not-a-hash" },
  ],
  channel: null,
};

const casts = (entries: [string, CastResult][]) => new Map<string, CastResult>(entries);

describe("recordToCard", () => {
  it("maps a found cast, with all links and hrefs", () => {
    const card = recordToCard(record(), casts([[HASH, { status: "found", cast: CAST, stale: false }]]), BASE);
    expect(card.cast).toEqual({
      state: "found",
      author: { username: "yerbearserker", displayName: "Yer", pfpUrl: "https://img.example/p.png" },
      text: "hello #Farcaster",
      timestamp: "2026-11-28T04:05:00.000Z",
      embeds: [
        { kind: "image", url: "https://img.example/a.png" },
        {
          kind: "cast",
          hash: "0x2c33f80f9f86156a7a455e8679ea199cf9cd12ef",
          text: "quoted",
          url: "https://farcaster.xyz/~/conversations/0x2c33f80f9f86156a7a455e8679ea199cf9cd12ef",
        },
        { kind: "cast", hash: "not-a-hash" },
      ],
      stale: false,
    });
    expect(card.links).toEqual({
      etscan: `${BASE}/records/6941`,
      tx: `https://sepolia.basescan.org/tx/${TX}`,
      farcaster: `https://farcaster.xyz/~/conversations/${HASH}`,
    });
    expect(card.tagger).toBe(TAGGER);
    expect(card.recordTime).toBe(1795838700);
    expect(card.taggerHref).toBe(`/tagger/${TAGGER}`);
    expect(card.tags).toEqual([
      { machineName: "farcaster", display: "#Farcaster", hasCoin: false },
      { machineName: "Âmnhạc", display: "#Âmnhạc", hasCoin: true },
    ]);
    expect(card.tagHref("Âmnhạc")).toBe("/tag/%C3%82mnh%E1%BA%A1c");
  });

  it("passes stale through", () => {
    const card = recordToCard(record(), casts([[HASH, { status: "found", cast: CAST, stale: true }]]), BASE);
    expect(card.cast.state === "found" && card.cast.stale).toBe(true);
  });

  it("maps not_found to unavailable not_found with no Farcaster link", () => {
    const card = recordToCard(record(), casts([[HASH, { status: "not_found" }]]), BASE);
    expect(card.cast).toEqual({ state: "unavailable", reason: "not_found" });
    expect(card.links.farcaster).toBeNull();
    expect(card.links.etscan).toBe(`${BASE}/records/6941`);
  });

  it("maps a record without a cast hash to unavailable not_found", () => {
    const card = recordToCard(record({ castHash: null }), casts([]), BASE);
    expect(card.cast).toEqual({ state: "unavailable", reason: "not_found" });
    expect(card.links.farcaster).toBeNull();
  });

  it("maps unavailable, or a missing result, to unavailable fetch_failed", () => {
    for (const map of [casts([[HASH, { status: "unavailable" }]]), casts([])]) {
      const card = recordToCard(record(), map, BASE);
      expect(card.cast).toEqual({ state: "unavailable", reason: "fetch_failed" });
      expect(card.links.farcaster).toBeNull();
    }
  });

  it("looks results up by normalized hash", () => {
    const upper = `0x${HASH.slice(2).toUpperCase()}`;
    const card = recordToCard(
      record({ castHash: upper }),
      casts([[HASH, { status: "found", cast: CAST, stale: false }]]),
      BASE,
    );
    expect(card.cast.state).toBe("found");
    expect(castResultFor(record({ castHash: upper }), casts([[HASH, { status: "not_found" }]]))).toEqual({
      status: "not_found",
    });
  });

  it("gives null links for malformed record ids and tx hashes", () => {
    const card = recordToCard(record({ id: "0xabc", txHash: "0x12" }), casts([[HASH, { status: "not_found" }]]), BASE);
    expect(card.links).toEqual({ etscan: null, tx: null, farcaster: null });
  });
});

describe("hrefs", () => {
  it("encodes tag names and keeps their case", () => {
    expect(tagHref("farcaster")).toBe("/tag/farcaster");
    expect(tagHref("Âmnhạc")).toBe("/tag/%C3%82mnh%E1%BA%A1c");
    expect(tagHref("a/b?c")).toBe("/tag/a%2Fb%3Fc");
  });
  it("builds the tagger path", () => {
    expect(taggerHref(TAGGER)).toBe(`/tagger/${TAGGER}`);
  });
});

describe("profileFromCards", () => {
  it("takes the first found cast's author", () => {
    const cards = [
      { key: "1", props: recordToCard(record({ id: "1" }), casts([[HASH, { status: "not_found" }]]), BASE) },
      { key: "2", props: recordToCard(record({ id: "2" }), casts([[HASH, { status: "found", cast: CAST, stale: false }]]), BASE) },
    ];
    expect(profileFromCards(cards)).toEqual({
      username: "yerbearserker",
      displayName: "Yer",
      pfpUrl: "https://img.example/p.png",
    });
  });
  it("is null when no cast was found", () => {
    expect(profileFromCards([])).toBeNull();
    expect(profileFromCards([{ key: "1", props: recordToCard(record({ castHash: null }), casts([]), BASE) }])).toBeNull();
  });
});
