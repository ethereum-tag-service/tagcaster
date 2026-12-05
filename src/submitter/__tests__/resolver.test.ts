import { describe, expect, it } from "vitest";
import { type FetchFn, NeynarTaggerResolver } from "../resolver.js";

const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";

function fetchReturning(users: unknown[]): FetchFn & { calls: number } {
  const fn = (async () => {
    fn.calls++;
    return { ok: true, status: 200, json: async () => ({ users }) };
  }) as FetchFn & { calls: number };
  fn.calls = 0;
  return fn;
}

describe("NeynarTaggerResolver (fix 7)", () => {
  it("uses only the user whose fid matches; a different user is not_found", async () => {
    const resolver = new NeynarTaggerResolver("key", {
      fetch: fetchReturning([{ fid: 999, verified_addresses: { eth_addresses: [A] }, custody_address: B }]),
    });
    expect(await resolver.resolve(1)).toMatchObject({ status: "not_found" });
  });

  it("prefers the verified address, falls back to custody", async () => {
    const verified = new NeynarTaggerResolver("key", {
      fetch: fetchReturning([{ fid: 1, verified_addresses: { eth_addresses: [A] }, custody_address: B }]),
    });
    expect(await verified.resolve(1)).toEqual({ status: "ok", address: A });
    const custody = new NeynarTaggerResolver("key", { fetch: fetchReturning([{ fid: 1, custody_address: B }]) });
    expect(await custody.resolve(1)).toEqual({ status: "ok", address: B });
  });

  it("caches within the TTL and refetches after it", async () => {
    let now = 0;
    const fetch = fetchReturning([{ fid: 1, custody_address: A }]);
    const resolver = new NeynarTaggerResolver("key", { fetch, ttlMs: 1000, now: () => now });
    await resolver.resolve(1);
    await resolver.resolve(1);
    expect(fetch.calls).toBe(1);
    now = 1001;
    await resolver.resolve(1);
    expect(fetch.calls).toBe(2);
  });

  it("bounds the cache: sweeps expired entries, then evicts the oldest", async () => {
    let now = 0;
    const fetchFn: FetchFn = async (url) => {
      const fid = Number(new URL(url).searchParams.get("fids"));
      return { ok: true, status: 200, json: async () => ({ users: [{ fid, custody_address: A }] }) };
    };
    const resolver = new NeynarTaggerResolver("key", { fetch: fetchFn, ttlMs: 100, maxEntries: 3, now: () => now });
    for (const fid of [1, 2, 3]) await resolver.resolve(fid);
    expect(resolver.cacheSize).toBe(3);
    await resolver.resolve(4); // full, nothing expired: evict the oldest
    expect(resolver.cacheSize).toBe(3);
    now = 200; // all expired
    await resolver.resolve(5);
    expect(resolver.cacheSize).toBe(1);
  });

  it("a 200 with a non-JSON body is unavailable, not a thrown cycle (round 2 C)", async () => {
    const html: FetchFn = async () => ({
      ok: true,
      status: 200,
      json: async () => JSON.parse("<html>bad gateway</html>"),
    });
    const result = await new NeynarTaggerResolver("key", { fetch: html }).resolve(1);
    expect(result).toMatchObject({ status: "unavailable" });
    expect((result as { error: string }).error).toMatch(/not JSON/);
  });

  it("returns the username from the same response, for the target-data title", async () => {
    const resolver = new NeynarTaggerResolver("key", {
      fetch: fetchReturning([{ fid: 1, username: "alice.eth", custody_address: A }]),
    });
    expect(await resolver.resolve(1)).toEqual({ status: "ok", address: A, username: "alice.eth" });
  });

  it("returns no username for a placeholder, malformed or missing one; the address still resolves", async () => {
    for (const username of ["!1", "Not Valid", "", undefined, 42]) {
      const resolver = new NeynarTaggerResolver("key", { fetch: fetchReturning([{ fid: 1, username, custody_address: A }]) });
      expect(await resolver.resolve(1)).toEqual({ status: "ok", address: A });
    }
  });

  it("serves the cached username within the TTL even after a rename upstream", async () => {
    let name = "alice";
    let calls = 0;
    const fetchFn: FetchFn = async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ users: [{ fid: 1, username: name, custody_address: A }] }) };
    };
    const resolver = new NeynarTaggerResolver("key", { fetch: fetchFn });
    expect(await resolver.resolve(1)).toMatchObject({ username: "alice" });
    name = "renamed";
    expect(await resolver.resolve(1)).toMatchObject({ username: "alice" });
    expect(calls).toBe(1);
  });

  it("is unavailable (job waits) without an API key or on HTTP errors", async () => {
    expect((await new NeynarTaggerResolver(undefined).resolve(1)).status).toBe("unavailable");
    const down: FetchFn = async () => ({ ok: false, status: 503, json: async () => ({}) });
    expect((await new NeynarTaggerResolver("key", { fetch: down }).resolve(1)).status).toBe("unavailable");
  });
});
