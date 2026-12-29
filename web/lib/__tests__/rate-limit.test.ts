import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { fixedWindowLimiter, upstashWindowCounter } = await import("@/lib/rate-limit");

function memoryCounter() {
  const counts = new Map<string, number>();
  const ttls = new Map<string, number>();
  const counter = async (key: string, ttl: number) => {
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    ttls.set(key, ttl);
    return n;
  };
  return { counter, counts, ttls };
}

describe("fixedWindowLimiter", () => {
  it("allows `limit` requests per window per key, then refuses with the seconds left", async () => {
    let now = 60_000 * 30_000_000; // the start of a 60 s window
    const { counter, ttls } = memoryCounter();
    const limiter = fixedWindowLimiter({ name: "t", limit: 3, windowSeconds: 60, counter, now: () => now });
    for (let i = 0; i < 3; i++) expect(await limiter.hit("42")).toEqual({ ok: true });
    now += 15_500;
    expect(await limiter.hit("42")).toEqual({ ok: false, retryAfterSeconds: 45 });
    // Another key has its own budget.
    expect(await limiter.hit("7")).toEqual({ ok: true });
    // The next window starts fresh.
    now += 45_000;
    expect(await limiter.hit("42")).toEqual({ ok: true });
    expect([...ttls.keys()].every((k) => k.startsWith("tc:rl:v1:t:"))).toBe(true);
    expect([...ttls.values()].every((ttl) => ttl === 120)).toBe(true);
  });

  it("allows every request when Redis is not configured, warning once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const limiter = fixedWindowLimiter({ name: "t", limit: 1, windowSeconds: 60, counter: null });
    for (let i = 0; i < 5; i++) expect(await limiter.hit("42")).toEqual({ ok: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("fails open when Redis fails, logging the error name only", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const limiter = fixedWindowLimiter({
      name: "t",
      limit: 1,
      windowSeconds: 60,
      counter: async () => {
        throw new TypeError("fetch failed https://secret-host.upstash.io token=abc");
      },
    });
    expect(await limiter.hit("42")).toEqual({ ok: true });
    expect(error).toHaveBeenCalledWith("[rate-limit] t: Redis failed, allowing the request: TypeError");
  });
});

describe("upstashWindowCounter", () => {
  it("is null without KV_REST_API_URL and KV_REST_API_TOKEN", () => {
    expect(upstashWindowCounter({})).toBeNull();
    expect(upstashWindowCounter({ KV_REST_API_URL: "https://x.upstash.io" })).toBeNull();
  });

  it("is null (fail open) when the client can't be created, logging the error name only", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(upstashWindowCounter({ KV_REST_API_URL: "not-a-url-88r9", KV_REST_API_TOKEN: "secret-token-88r9" })).toBeNull();
    const output = error.mock.calls.flat().join("\n");
    expect(output).toBe("[rate-limit] Redis client could not be created; requests are not limited: UrlError");
    expect(output).not.toMatch(/not-a-url-88r9|secret-token-88r9/);
  });

  it("sends INCR and EXPIRE in one pipeline request", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify([{ result: 4 }, { result: 1 }]), { status: 200 }),
    );
    const counter = upstashWindowCounter({ KV_REST_API_URL: "https://x.upstash.io", KV_REST_API_TOKEN: "t" });
    expect(await counter!("k", 120)).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://x.upstash.io/pipeline");
    expect(JSON.parse(String(init?.body))).toEqual([
      ["incr", "k"],
      ["expire", "k", 120],
    ]);
  });
});
