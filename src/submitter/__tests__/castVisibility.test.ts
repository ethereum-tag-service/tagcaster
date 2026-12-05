import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FarcasterAppCastVisibility,
  type VisibilityFetchFn,
  classifyVisibilityResponse,
  normalizeCastHash,
} from "../castVisibility.js";

// tag_jobs stores the hash without a prefix.
const STORED = "ff05dc8deb53e56c600b1aa0bdb496e8dca5bf5b";
const HASH = `0x${STORED}`;
const OTHER = "0x144a2d52401e9d1b14cfd09a694a8a3414899c32";
const BASE = "https://farcaster-app.test";

type Call = { url: string; headers: Record<string, string>; signal: AbortSignal };

/** A fetch that answers every request with `status` and `body` (a function body may throw). */
function fetchReturning(status: number, body: unknown): VisibilityFetchFn & { calls: Call[] } {
  const fn = (async (url, init) => {
    fn.calls.push({ url, ...init });
    return { status, json: async () => (typeof body === "function" ? body() : body) };
  }) as VisibilityFetchFn & { calls: Call[] };
  fn.calls = [];
  return fn;
}

const hiddenBody = (hash: string) => ({ errors: [{ message: `Cast ${hash} is not available` }] });
const shownBody = (...hashes: string[]) => ({
  result: { casts: hashes.map((hash) => ({ hash, text: "never read" })), hasHiddenReplies: false },
});

const check = (fetch: VisibilityFetchFn, hash = STORED) => new FarcasterAppCastVisibility(BASE, { fetch }).check(hash);

afterEach(() => {
  vi.useRealTimers();
});

describe("FarcasterAppCastVisibility", () => {
  it("requests /v2/thread-casts with the 0x-prefixed hash and no credentials", async () => {
    const fetch = fetchReturning(200, shownBody(HASH));
    expect(await new FarcasterAppCastVisibility(`${BASE}/`, { fetch }).check(STORED)).toBe("visible");
    expect(fetch.calls).toHaveLength(1);
    expect(fetch.calls[0].url).toBe(`${BASE}/v2/thread-casts?castHash=${HASH}`);
    expect(fetch.calls[0].headers).toEqual({ Accept: "application/json" });
  });

  it("accepts a prefixed or upper-case hash", async () => {
    const fetch = fetchReturning(200, shownBody(HASH));
    expect(await check(fetch, HASH.toUpperCase().replace("0X", "0x"))).toBe("visible");
    expect(fetch.calls[0].url).toBe(`${BASE}/v2/thread-casts?castHash=${HASH}`);
  });

  it("visible: 200 and the cast is in result.casts (a reply is listed with its thread)", async () => {
    expect(await check(fetchReturning(200, shownBody(HASH)))).toBe("visible");
    expect(await check(fetchReturning(200, shownBody(OTHER, HASH.toUpperCase())))).toBe("visible");
  });

  it("hidden: the 'is not available' error for this hash (HTTP 404 as observed)", async () => {
    expect(await check(fetchReturning(404, hiddenBody(HASH)))).toBe("hidden");
  });

  it("hidden is decided on the body: the same error with another 4xx or 200 status", async () => {
    expect(await check(fetchReturning(400, hiddenBody(HASH)))).toBe("hidden");
    expect(await check(fetchReturning(200, hiddenBody(HASH)))).toBe("hidden");
  });

  it("unknown: the error names another cast", async () => {
    expect(await check(fetchReturning(404, hiddenBody(OTHER)))).toBe("unknown");
  });

  it("unknown: any other error body", async () => {
    expect(await check(fetchReturning(404, { errors: [{ message: "Not found" }] }))).toBe("unknown");
    expect(await check(fetchReturning(400, { errors: [{ message: 'must match pattern "^0[xX][0-9a-fA-F]+$"' }] }))).toBe(
      "unknown",
    );
    expect(await check(fetchReturning(404, { errors: [] }))).toBe("unknown");
    expect(await check(fetchReturning(404, { errors: [null, { message: 42 }] }))).toBe("unknown");
    expect(await check(fetchReturning(401, { errors: [{ message: "Unauthorized" }] }))).toBe("unknown");
  });

  it("unknown: 200 with no casts (a hash the app does not know yet)", async () => {
    expect(await check(fetchReturning(200, { result: { casts: [] } }))).toBe("unknown");
  });

  it("unknown: 200 with casts that do not include this one", async () => {
    expect(await check(fetchReturning(200, shownBody(OTHER)))).toBe("unknown");
  });

  it("unknown: any other shape", async () => {
    for (const body of [null, "ok", 7, [], {}, { result: null }, { result: {} }, { result: { casts: "x" } }, { result: { casts: [null, {}] } }]) {
      expect(await check(fetchReturning(200, body))).toBe("unknown");
    }
  });

  it("unknown: HTTP 429 and 5xx, whatever the body, without reading it", async () => {
    for (const status of [429, 500, 502, 503, 504]) {
      for (const body of [hiddenBody(HASH), shownBody(HASH)]) {
        const fetch = fetchReturning(status, () => {
          throw new Error("body must not be read");
        });
        expect(await check(fetch)).toBe("unknown");
        expect(classifyVisibilityResponse(status, body, HASH)).toBe("unknown");
      }
    }
  });

  it("unknown: a 404 that is not a 2xx result is never visible", async () => {
    expect(await check(fetchReturning(404, shownBody(HASH)))).toBe("unknown");
  });

  it("unknown: body is not JSON", async () => {
    const fetch = fetchReturning(200, () => {
      throw new SyntaxError("Unexpected token < in JSON");
    });
    expect(await check(fetch)).toBe("unknown");
  });

  it("unknown: network error (fetch rejects or throws)", async () => {
    const rejecting: VisibilityFetchFn = async () => {
      throw new TypeError("fetch failed");
    };
    const throwing = (() => {
      throw new Error("sync failure");
    }) as unknown as VisibilityFetchFn;
    expect(await check(rejecting)).toBe("unknown");
    expect(await check(throwing)).toBe("unknown");
  });

  it("unknown after the timeout, and the request is aborted", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hanging: VisibilityFetchFn = (_url, init) => {
      signal = init.signal;
      return new Promise(() => {}); // never settles, ignores the signal
    };
    const result = new FarcasterAppCastVisibility(BASE, { fetch: hanging, timeoutMs: 5000 }).check(STORED);
    await vi.advanceTimersByTimeAsync(4999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("unknown");
    expect(signal?.aborted).toBe(true);
  });

  it("unknown when the body hangs past the timeout", async () => {
    vi.useFakeTimers();
    const slowBody: VisibilityFetchFn = async () => ({ status: 200, json: () => new Promise(() => {}) });
    const result = new FarcasterAppCastVisibility(BASE, { fetch: slowBody, timeoutMs: 100 }).check(STORED);
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toBe("unknown");
  });

  it("the default timeout is 5 seconds", async () => {
    vi.useFakeTimers();
    const hanging: VisibilityFetchFn = () => new Promise(() => {});
    let settled = false;
    const result = new FarcasterAppCastVisibility(BASE, { fetch: hanging }).check(STORED).then((r) => {
      settled = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("unknown");
  });

  it("a malformed hash is unknown and is never sent", async () => {
    const fetch = fetchReturning(200, shownBody(HASH));
    for (const bad of ["", "0x", "st-job", STORED.slice(1), `${STORED}00`, `${STORED.slice(0, 39)}g`, `${STORED}&x=1`]) {
      expect(await check(fetch, bad)).toBe("unknown");
    }
    expect(fetch.calls).toHaveLength(0);
  });

  it("uses globalThis.fetch when none is injected (stubbed here; no real request)", async () => {
    const stub = vi.fn(async () => ({ status: 404, json: async () => hiddenBody(HASH) }));
    vi.stubGlobal("fetch", stub);
    try {
      expect(await new FarcasterAppCastVisibility().check(STORED)).toBe("hidden");
      expect(stub).toHaveBeenCalledTimes(1);
      expect((stub.mock.calls[0] as unknown[])[0]).toBe(`https://api.farcaster.xyz/v2/thread-casts?castHash=${HASH}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("normalizeCastHash", () => {
  it("returns 0x + 40 lower-case hex, or undefined", () => {
    expect(normalizeCastHash(STORED)).toBe(HASH);
    expect(normalizeCastHash(HASH)).toBe(HASH);
    expect(normalizeCastHash(`0X${STORED.toUpperCase()}`)).toBe(HASH);
    expect(normalizeCastHash("0xzz")).toBeUndefined();
    expect(normalizeCastHash(`0x${STORED}ab`)).toBeUndefined();
  });
});
