import { describe, expect, it, vi } from "vitest";

// server-only throws outside the react-server condition; server-only.test.ts
// checks that it is wired. Here it is stubbed so the logic can be tested.
vi.mock("server-only", () => ({}));

import {
  type CacheEntry,
  type CacheWrite,
  type CastCacheStore,
  FOUND_FRESH_MS,
  FOUND_TTL_SECONDS,
  NOT_FOUND_TTL_SECONDS,
} from "@/lib/casts/cache";
import { type CastHydratorDeps, createCastHydrator } from "@/lib/casts";
import { normalizeCast } from "@/lib/casts/normalize";
import type { Cast } from "@/lib/casts/types";
import live from "./fixtures/bulk-two-of-three.json";
import notFoundBody from "./fixtures/not-found-404.json";

const LINK = "0xc8d2266737f8fbeabd13334525fda63e479edb27";
const IMAGE = "0xd288759ec33b7591066ddb50e7a8347cedc8857a";
const MISSING = "0x95eb67dd89a31d63ce57864183ff2b101d0da6cb";
const NOW = Date.parse("2026-11-28T20:00:00Z");
const KEY = "test-key";

const liveCasts = live.result.casts;
const linkCast = normalizeCast(liveCasts[0]) as Cast;
const imageCast = normalizeCast(liveCasts[1]) as Cast;

/** Neynar stand-in: answers from the live fixture the way the real API does (200 / 206 / 404). */
function fakeNeynar(overrides: { status?: number; throws?: Error } = {}) {
  const calls: string[][] = [];
  const headers: Array<Record<string, string>> = [];
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const hashes = new URL(input).searchParams.get("casts")!.split(",");
    calls.push(hashes);
    headers.push(init?.headers as Record<string, string>);
    if (overrides.throws) throw overrides.throws;
    if (overrides.status) return Response.json({ message: "boom" }, { status: overrides.status });
    const casts = liveCasts.filter((c) => hashes.includes(c.hash));
    if (casts.length === 0) return Response.json(notFoundBody, { status: 404 });
    return Response.json(
      { result: { casts } },
      { status: casts.length === hashes.length ? 200 : 206 },
    );
  });
  return { fetch, calls, headers };
}

function fakeStore(initial: Record<string, CacheEntry> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  const writes: CacheWrite[] = [];
  const mgetCalls: string[][] = [];
  const store: CastCacheStore = {
    async mget(keys) {
      mgetCalls.push(keys);
      return keys.map((k) => data.get(k) ?? null);
    },
    async setMany(ws) {
      writes.push(...ws);
      for (const w of ws) data.set(w.key, w.value);
    },
  };
  return { store, writes, mgetCalls };
}

const downStore: CastCacheStore = {
  mget: async () => {
    throw new TypeError("fetch failed");
  },
  setMany: async () => {
    throw new TypeError("fetch failed");
  },
};

function hydrator(overrides: Partial<CastHydratorDeps> & Pick<CastHydratorDeps, "fetch">) {
  const warn = vi.fn();
  const getCasts = createCastHydrator({
    store: null,
    apiKey: KEY,
    now: () => NOW,
    warn,
    ...overrides,
  });
  return { getCasts, warn };
}

const found = (cast: Cast, fetchedAt: number): CacheEntry => ({
  v: 1,
  fetchedAt,
  result: { status: "found", cast },
});

describe("getCasts with Neynar only", () => {
  it("maps found casts and treats an omitted hash as not_found", async () => {
    const neynar = fakeNeynar();
    const { getCasts } = hydrator({ fetch: neynar.fetch });
    const results = await getCasts([LINK, IMAGE, MISSING]);

    expect(neynar.calls).toEqual([[LINK, IMAGE, MISSING]]);
    expect(results.get(LINK)).toEqual({ status: "found", cast: linkCast, stale: false });
    expect(results.get(IMAGE)).toEqual({ status: "found", cast: imageCast, stale: false });
    expect(results.get(MISSING)).toEqual({ status: "not_found" });
  });

  it("treats Neynar's 404 for an all-missing request as not_found", async () => {
    const { getCasts } = hydrator({ fetch: fakeNeynar().fetch });
    expect((await getCasts([MISSING])).get(MISSING)).toEqual({ status: "not_found" });
  });

  it("normalizes and dedupes hashes, and never sends invalid ones", async () => {
    const neynar = fakeNeynar();
    const { getCasts } = hydrator({ fetch: neynar.fetch });
    const results = await getCasts([LINK.toUpperCase().replace("0X", "0x"), ` ${LINK} `, LINK.slice(2), "0xnope"]);

    expect(neynar.calls).toEqual([[LINK]]);
    expect([...results.keys()].sort()).toEqual(["0xnope", LINK].sort());
    expect(results.get("0xnope")).toEqual({ status: "not_found" });
  });

  it("chunks large requests and calls Neynar once per chunk", async () => {
    const neynar = fakeNeynar();
    const { getCasts } = hydrator({ fetch: neynar.fetch, maxHashesPerCall: 2 });
    const filler = Array.from({ length: 3 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    const results = await getCasts([LINK, IMAGE, ...filler]);

    expect(neynar.calls.map((c) => c.length)).toEqual([2, 2, 1]);
    expect(results.get(LINK)?.status).toBe("found");
    expect(results.get(filler[2])).toEqual({ status: "not_found" });
  });

  it("sends the key only as x-api-key and never logs it", async () => {
    const neynar = fakeNeynar({ status: 500 });
    const { getCasts, warn } = hydrator({ fetch: neynar.fetch });
    await getCasts([LINK]);

    expect(neynar.headers[0]["x-api-key"]).toBe(KEY);
    expect(warn).toHaveBeenCalled();
    for (const [message] of warn.mock.calls) expect(message).not.toContain(KEY);
  });

  it("returns unavailable when Neynar fails and nothing is cached", async () => {
    for (const neynar of [fakeNeynar({ status: 500 }), fakeNeynar({ status: 401 }), fakeNeynar({ throws: new TypeError("fetch failed") })]) {
      const { getCasts } = hydrator({ fetch: neynar.fetch });
      const results = await getCasts([LINK, MISSING]);
      expect(results.get(LINK)).toEqual({ status: "unavailable" });
      expect(results.get(MISSING)).toEqual({ status: "unavailable" });
    }
  });

  it("times out a hung Neynar call", async () => {
    const fetch = vi.fn(
      (_input: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const { getCasts, warn } = hydrator({ fetch, neynarTimeoutMs: 10 });
    expect((await getCasts([LINK])).get(LINK)).toEqual({ status: "unavailable" });
    expect(warn.mock.calls[0][0]).toContain("AbortError");
  });

  it("returns unavailable without calling Neynar when the key is missing", async () => {
    const neynar = fakeNeynar();
    const { getCasts } = hydrator({ fetch: neynar.fetch, apiKey: undefined });
    expect((await getCasts([LINK])).get(LINK)).toEqual({ status: "unavailable" });
    expect(neynar.fetch).not.toHaveBeenCalled();
  });

  it("returns an empty map for no hashes", async () => {
    const neynar = fakeNeynar();
    const { getCasts } = hydrator({ fetch: neynar.fetch });
    expect((await getCasts([])).size).toBe(0);
    expect(neynar.fetch).not.toHaveBeenCalled();
  });
});

describe("getCasts with the Redis cache", () => {
  it("on a miss, reads once, fetches, and writes back with TTLs", async () => {
    const neynar = fakeNeynar();
    const cache = fakeStore();
    const { getCasts } = hydrator({ fetch: neynar.fetch, store: cache.store });
    await getCasts([LINK, MISSING]);

    expect(cache.mgetCalls).toEqual([[`tc:cast:v1:${LINK}`, `tc:cast:v1:${MISSING}`]]);
    expect(cache.writes).toEqual([
      { key: `tc:cast:v1:${LINK}`, value: found(linkCast, NOW), ttlSeconds: FOUND_TTL_SECONDS },
      {
        key: `tc:cast:v1:${MISSING}`,
        value: { v: 1, fetchedAt: NOW, result: { status: "not_found" } },
        ttlSeconds: NOT_FOUND_TTL_SECONDS,
      },
    ]);
    expect(FOUND_TTL_SECONDS).toBe(7 * 24 * 3600);
    expect(NOT_FOUND_TTL_SECONDS).toBe(3600);
  });

  it("serves fresh hits and not-found markers without calling Neynar", async () => {
    const neynar = fakeNeynar();
    const cache = fakeStore({
      [`tc:cast:v1:${LINK}`]: found(linkCast, NOW - FOUND_FRESH_MS + 1000),
      [`tc:cast:v1:${MISSING}`]: { v: 1, fetchedAt: NOW - 1000, result: { status: "not_found" } },
    });
    const { getCasts } = hydrator({ fetch: neynar.fetch, store: cache.store });
    const results = await getCasts([LINK, MISSING]);

    expect(neynar.fetch).not.toHaveBeenCalled();
    expect(cache.writes).toEqual([]);
    expect(results.get(LINK)).toEqual({ status: "found", cast: linkCast, stale: false });
    expect(results.get(MISSING)).toEqual({ status: "not_found" });
  });

  it("fetches only misses and stale entries in one call", async () => {
    const neynar = fakeNeynar();
    const cache = fakeStore({
      [`tc:cast:v1:${LINK}`]: found(linkCast, NOW - 1000),
      [`tc:cast:v1:${IMAGE}`]: found(imageCast, NOW - FOUND_FRESH_MS - 1),
    });
    const { getCasts } = hydrator({ fetch: neynar.fetch, store: cache.store });
    await getCasts([LINK, IMAGE, MISSING]);

    expect(neynar.calls).toEqual([[IMAGE, MISSING]]);
  });

  it("refreshes a stale entry when Neynar answers", async () => {
    const oldCopy: Cast = { ...imageCast, text: "old text" };
    const cache = fakeStore({ [`tc:cast:v1:${IMAGE}`]: found(oldCopy, NOW - FOUND_FRESH_MS - 1) });
    const { getCasts } = hydrator({ fetch: fakeNeynar().fetch, store: cache.store });
    const results = await getCasts([IMAGE]);

    expect(results.get(IMAGE)).toEqual({ status: "found", cast: imageCast, stale: false });
    expect(cache.writes).toEqual([
      { key: `tc:cast:v1:${IMAGE}`, value: found(imageCast, NOW), ttlSeconds: FOUND_TTL_SECONDS },
    ]);
  });

  it("serves the stale copy, marked stale, when the refresh fails", async () => {
    const cache = fakeStore({ [`tc:cast:v1:${IMAGE}`]: found(imageCast, NOW - FOUND_FRESH_MS - 1) });
    const { getCasts } = hydrator({ fetch: fakeNeynar({ status: 503 }).fetch, store: cache.store });
    const results = await getCasts([IMAGE, LINK]);

    expect(results.get(IMAGE)).toEqual({ status: "found", cast: imageCast, stale: true });
    expect(results.get(LINK)).toEqual({ status: "unavailable" });
    expect(cache.writes).toEqual([]);
  });

  it("a stale copy that Neynar now omits becomes not_found", async () => {
    const cache = fakeStore({ [`tc:cast:v1:${MISSING}`]: found({ ...linkCast, hash: MISSING }, NOW - FOUND_FRESH_MS - 1) });
    const { getCasts } = hydrator({ fetch: fakeNeynar().fetch, store: cache.store });
    expect((await getCasts([MISSING])).get(MISSING)).toEqual({ status: "not_found" });
  });

  it("ignores malformed or mismatched cache values", async () => {
    const neynar = fakeNeynar();
    const cache = fakeStore({
      [`tc:cast:v1:${LINK}`]: { v: 2, fetchedAt: NOW, result: { status: "not_found" } } as unknown as CacheEntry,
      [`tc:cast:v1:${IMAGE}`]: found(linkCast, NOW),
    });
    const { getCasts } = hydrator({ fetch: neynar.fetch, store: cache.store });
    const results = await getCasts([LINK, IMAGE]);

    expect(neynar.calls).toEqual([[LINK, IMAGE]]);
    expect(results.get(IMAGE)).toEqual({ status: "found", cast: imageCast, stale: false });
  });

  it("falls through to Neynar when Redis is down, and warns", async () => {
    const neynar = fakeNeynar();
    const { getCasts, warn } = hydrator({ fetch: neynar.fetch, store: downStore });
    const results = await getCasts([LINK, MISSING]);

    expect(results.get(LINK)).toEqual({ status: "found", cast: linkCast, stale: false });
    expect(results.get(MISSING)).toEqual({ status: "not_found" });
    expect(warn.mock.calls.map(([m]) => m)).toEqual([
      "[casts] Redis read failed (TypeError); fetching from Neynar",
      "[casts] Redis write failed (TypeError)",
    ]);
  });
});
