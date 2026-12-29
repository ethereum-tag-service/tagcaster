import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import type { AuthResult } from "@/lib/auth";
import type { RateLimiter } from "@/lib/rate-limit";

vi.mock("server-only", () => ({}));

const { createFollowHandlers, handleFollowRequest, MAX_BODY_BYTES, parseTag, tagFromPath } = await import(
  "@/lib/follows/api"
);
const { MAX_FOLLOWS } = schema;

const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });

/** Test tokens: "fid-<n>" is fid n; "expired" and "down" are refusals. */
async function fakeVerify(request: Request): Promise<AuthResult> {
  const header = request.headers.get("authorization");
  if (!header) return { ok: false, reason: "missing", status: 401 };
  const token = header.replace(/^Bearer /, "");
  if (token === "expired") return { ok: false, reason: "expired", status: 401 };
  if (token === "down") return { ok: false, reason: "unavailable", status: 503 };
  const match = /^fid-(\d+)$/.exec(token);
  return match ? { ok: true, fid: Number(match[1]) } : { ok: false, reason: "invalid", status: 401 };
}

const allowAll: RateLimiter = { hit: async () => ({ ok: true }) };
let limiter: RateLimiter = allowAll;
let dbFactory: () => typeof db = () => db;

const handlers = createFollowHandlers({
  verify: fakeVerify,
  db: () => dbFactory(),
  limiter: { hit: (key) => limiter.hit(key) },
});

const BASE = "https://tagcaster.app/api/follows";

function auth(fid: number | string | null): Record<string, string> {
  if (fid === null) return {};
  return { authorization: `Bearer ${typeof fid === "number" ? `fid-${fid}` : fid}` };
}

const list = (fid: number | string | null) => handlers.list(new Request(BASE, { headers: auth(fid) }));

function follow(fid: number | string | null, body: unknown, headers: Record<string, string> = {}) {
  return handlers.follow(
    new Request(BASE, {
      method: "POST",
      headers: { "content-type": "application/json", ...auth(fid), ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const unfollow = (fid: number | string | null, encodedTag: string) =>
  handlers.unfollow(new Request(`${BASE}/${encodedTag}`, { method: "DELETE", headers: auth(fid) }));

async function bodyOf(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

async function tagsOf(fid: number): Promise<string[]> {
  const res = await list(fid);
  const body = (await res.json()) as { follows: { tag: string }[] };
  return body.follows.map((f) => f.tag);
}

function expectPrivate(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE follows, events, follow_counts`);
  limiter = allowAll;
  dbFactory = () => db;
});

describe("parseTag (normalization)", () => {
  it("folds ASCII case only, as ETS does; display keeps the case as given", () => {
    expect(parseTag("#Base")).toEqual({ ok: true, machineName: "base", display: "Base" });
    expect(parseTag("base")).toEqual({ ok: true, machineName: "base", display: "base" });
    expect(parseTag("  #BASE ")).toEqual({ ok: true, machineName: "base", display: "BASE" });
    // Non-ASCII letters keep their case: ETS lowercases A-Z only.
    expect(parseTag("#ÂmNhạc")).toEqual({ ok: true, machineName: "Âmnhạc", display: "ÂmNhạc" });
    expect(parseTag("#Ωmega")).toEqual({ ok: true, machineName: "Ωmega", display: "Ωmega" });
  });

  it("applies the strict check with the # counted in the 32 bytes", () => {
    expect(parseTag("a".repeat(31)).ok).toBe(true);
    expect(parseTag("a".repeat(32))).toEqual({ ok: false, message: "A tag can be at most 32 bytes, including the #." });
    expect(parseTag("#base!")).toEqual({
      ok: false,
      message: "A tag can contain only letters, numbers, emoji, _ and -.",
    });
    expect(parseTag("")).toEqual({ ok: false, message: "Enter a tag after the #." });
    expect(parseTag("x".repeat(10_000)).ok).toBe(false);
    expect(parseTag(42)).toMatchObject({ ok: false });
    expect(parseTag(undefined)).toMatchObject({ ok: false });
  });

  it("decodes the path segment once", () => {
    expect(tagFromPath(`${BASE}/%23Base`)).toBe("#Base");
    expect(tagFromPath(`${BASE}/%25`)).toBe("%");
    expect(tagFromPath(`${BASE}/%E0%A4`)).toBeNull();
    expect(tagFromPath(`${BASE}/${"a".repeat(500)}`)).toHaveLength(500);
  });
});

describe("POST /api/follows", () => {
  it("follows a tag, recording first_follow in the same statement", async () => {
    const res = await follow(42, { tag: "#Base" });
    expect(res.status).toBe(201);
    expectPrivate(res);
    expect(await bodyOf(res)).toEqual({ follow: { tag: "base", display: "Base" }, added: true, firstFollow: true });
    const events = await db.execute(sql`SELECT type FROM events WHERE fid = 42`);
    expect(events.rows).toEqual([{ type: "first_follow" }]);

    const second = await follow(42, { tag: "#music" });
    expect(await bodyOf(second)).toMatchObject({ added: true, firstFollow: false });
  });

  it("#Base and #base are one follow; repeating is harmless and keeps the first display", async () => {
    expect((await follow(42, { tag: "#Base" })).status).toBe(201);
    const again = await follow(42, { tag: "base" });
    expect(again.status).toBe(200);
    expect(await bodyOf(again)).toEqual({ follow: { tag: "base", display: "Base" }, added: false, firstFollow: false });
    expect((await follow(42, { tag: "#BASE" })).status).toBe(200);
    expect(await tagsOf(42)).toEqual(["base"]);
  });

  it("matches ETS for non-ASCII names: only ASCII letters are folded", async () => {
    expect((await follow(42, { tag: "#ÂmNhạc" })).status).toBe(201);
    expect((await follow(42, { tag: "#Âmnhạc" })).status).toBe(200);
    // â and Â are different ETS tags.
    expect((await follow(42, { tag: "#âmnhạc" })).status).toBe(201);
    expect(await tagsOf(42)).toEqual(["Âmnhạc", "âmnhạc"]);
  });

  it("refuses invalid tags with the reason", async () => {
    for (const [tag, message] of [
      ["#base!", "A tag can contain only letters, numbers, emoji, _ and -."],
      [`#${"a".repeat(32)}`, "A tag can be at most 32 bytes, including the #."],
      ["#123", "A tag can't be only numbers, _ and -."],
      ["#a#b", "A tag has one #, at the start."],
      ["#", "Enter a tag after the #."],
    ] as const) {
      const res = await follow(42, { tag });
      expect(res.status, tag).toBe(400);
      expectPrivate(res);
      expect(await bodyOf(res)).toEqual({ error: { code: "invalid_tag", message } });
    }
    const notString = await follow(42, { tag: ["base"] });
    expect(notString.status).toBe(400);
    expect(await bodyOf(notString)).toMatchObject({ error: { code: "invalid_tag" } });
    expect(await tagsOf(42)).toEqual([]);
  });

  it("refuses a body that is not JSON", async () => {
    for (const body of ["not json", "", "null"]) {
      const res = await follow(42, body);
      expect(res.status, body).toBe(400);
      expectPrivate(res);
    }
    expect(await bodyOf(await follow(42, "{"))).toMatchObject({ error: { code: "invalid_json" } });
  });

  it("refuses a large body before parsing it, by Content-Length or by size read", async () => {
    const declared = await follow(42, { tag: "base" }, { "content-length": String(MAX_BODY_BYTES + 1) });
    expect(declared.status).toBe(413);
    expectPrivate(declared);
    expect(await bodyOf(declared)).toMatchObject({ error: { code: "body_too_large" } });
    expect((await follow(42, { tag: "base" }, { "content-length": "nonsense" })).status).toBe(413);

    const big = JSON.stringify({ tag: "base", pad: "x".repeat(MAX_BODY_BYTES) });
    expect((await follow(42, big)).status).toBe(413);

    // Streamed, no Content-Length.
    const bytes = new TextEncoder().encode(big);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 100) controller.enqueue(bytes.slice(i, i + 100));
        controller.close();
      },
    });
    const streamed = await handlers.follow(
      new Request(BASE, { method: "POST", headers: auth(42), body: stream, duplex: "half" } as RequestInit),
    );
    expect(streamed.status).toBe(413);
    expect(await tagsOf(42)).toEqual([]);
  });

  it("refuses the 101st follow with a clear message", async () => {
    for (let i = 0; i < MAX_FOLLOWS; i++) expect((await follow(42, { tag: `tag${i}` })).status).toBe(201);
    const res = await follow(42, { tag: "#one-more" });
    expect(res.status).toBe(409);
    expectPrivate(res);
    expect(await bodyOf(res)).toEqual({
      error: { code: "limit_reached", message: "You can follow up to 100 tags. Unfollow one to follow another." },
    });
    // Following one already followed is still harmless at the limit.
    expect((await follow(42, { tag: "#TAG3" })).status).toBe(200);
    expect(await tagsOf(42)).toHaveLength(MAX_FOLLOWS);
  });

  it("two concurrent follows at 99: one is added, the other refused", async () => {
    for (let i = 0; i < MAX_FOLLOWS - 1; i++) await follow(42, { tag: `tag${i}` });
    const statuses = (await Promise.all([follow(42, { tag: "a" }), follow(42, { tag: "b" })])).map((r) => r.status);
    expect(statuses.sort()).toEqual([201, 409]);
    expect(await tagsOf(42)).toHaveLength(MAX_FOLLOWS);
  });
});

describe("DELETE /api/follows/<tag>", () => {
  it("unfollows, deleting the row; repeating is harmless", async () => {
    await follow(42, { tag: "#Base" });
    await follow(42, { tag: "#music" });
    const res = await unfollow(42, "%23BASE");
    expect(res.status).toBe(200);
    expectPrivate(res);
    expect(await bodyOf(res)).toEqual({ tag: "base", removed: true });
    const rows = await db.execute(sql`SELECT machine_name FROM follows WHERE fid = 42`);
    expect(rows.rows).toEqual([{ machine_name: "music" }]);

    const again = await unfollow(42, "base");
    expect(again.status).toBe(200);
    expect(await bodyOf(again)).toEqual({ tag: "base", removed: false });
  });

  it("matches non-ASCII names as ETS does", async () => {
    await follow(42, { tag: "#Âmnhạc" });
    expect(await bodyOf(await unfollow(42, encodeURIComponent("âmnhạc")))).toEqual({ tag: "âmnhạc", removed: false });
    // Ạ is not ạ in ETS.
    expect(await bodyOf(await unfollow(42, encodeURIComponent("#ÂmnhẠc")))).toEqual({ tag: "ÂmnhẠc", removed: false });
    expect(await bodyOf(await unfollow(42, encodeURIComponent("ÂMnhạc")))).toEqual({ tag: "Âmnhạc", removed: true });
  });

  it("refuses an invalid or malformed tag", async () => {
    for (const segment of ["%23base!", "%E0%A4", "a".repeat(500)]) {
      const res = await unfollow(42, segment);
      expect(res.status, segment).toBe(400);
      expectPrivate(res);
      expect(await bodyOf(res)).toMatchObject({ error: { code: "invalid_tag" } });
    }
  });
});

describe("GET /api/follows", () => {
  it("lists the person's follows with the limit", async () => {
    await follow(42, { tag: "#Base" });
    await follow(42, { tag: "#Âmnhạc" });
    const res = await list(42);
    expect(res.status).toBe(200);
    expectPrivate(res);
    expect(await bodyOf(res)).toEqual({
      follows: [
        { tag: "base", display: "Base", followedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) },
        { tag: "Âmnhạc", display: "Âmnhạc", followedAt: expect.any(String) },
      ],
      count: 2,
      limit: 100,
    });
  });
});

describe("one person can't read or change another's follows", () => {
  it("uses the verified fid only; a fid in the body, query or path is ignored", async () => {
    await follow(1, { tag: "#art" });
    // Person 2 tries to act as person 1.
    await follow(2, { tag: "#music", fid: 1 });
    expect(
      (await handlers.list(new Request(`${BASE}?fid=1`, { headers: auth(2) })).then(bodyOf)).follows,
    ).toMatchObject([{ tag: "music" }]);
    expect(await bodyOf(await unfollow(2, "art"))).toEqual({ tag: "art", removed: false });
    expect(await tagsOf(1)).toEqual(["art"]);
    expect(await tagsOf(2)).toEqual(["music"]);
  });
});

describe("authentication, rate limit and failures", () => {
  it("401 without a valid sign-in, on every endpoint, with no-store", async () => {
    for (const res of [await list(null), await follow(null, { tag: "base", fid: 1 }), await unfollow(null, "base")]) {
      expect(res.status).toBe(401);
      expectPrivate(res);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
      expect(await bodyOf(res)).toEqual({
        error: { code: "unauthenticated", message: "Sign in with Farcaster to manage follows." },
      });
    }
    expect(await bodyOf(await list("expired"))).toEqual({
      error: { code: "unauthenticated", message: "Your sign-in has expired. Sign in again." },
    });
    expect(await tagsOf(1)).toEqual([]);
  });

  it("503 when the sign-in check can't run", async () => {
    const res = await follow("down", { tag: "base" });
    expect(res.status).toBe(503);
    expectPrivate(res);
    expect(await bodyOf(res)).toMatchObject({ error: { code: "auth_unavailable" } });
  });

  it("rate limits per verified fid with 429 and Retry-After, before touching the database", async () => {
    const keys: string[] = [];
    limiter = {
      hit: async (key) => {
        keys.push(key);
        return key === "42" ? { ok: false, retryAfterSeconds: 17 } : { ok: true };
      },
    };
    const dbCalls = vi.fn(() => db);
    dbFactory = dbCalls;
    const res = await follow(42, { tag: "base" });
    expect(res.status).toBe(429);
    expectPrivate(res);
    expect(res.headers.get("retry-after")).toBe("17");
    expect(await bodyOf(res)).toMatchObject({ error: { code: "rate_limited" } });
    expect(dbCalls).not.toHaveBeenCalled();
    expect((await follow(7, { tag: "base" })).status).toBe(201);
    expect(keys).toEqual(["42", "7"]);
  });

  it("503 when the database is unavailable, logging no token, tag or message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    dbFactory = () => {
      throw new Error("DATABASE_URL is not set");
    };
    for (const res of [await list(42), await follow(42, { tag: "secret-tag" }), await unfollow(42, "secret-tag")]) {
      expect(res.status).toBe(503);
      expectPrivate(res);
      expect(await bodyOf(res)).toEqual({
        error: { code: "unavailable", message: "Follows are unavailable right now. Try again soon." },
      });
    }
    const output = logged.mock.calls.flat().join("\n");
    expect(output).toContain("[follows] follow failed: Error");
    expect(output).not.toMatch(/fid-42|secret-tag|DATABASE_URL/);
  });
});

describe("handleFollowRequest (what the routes call)", () => {
  it("a throw while building the handlers is a 503 with no-store, not a framework 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = () => {
      throw new Error("boom");
    };
    for (const name of ["list", "follow", "unfollow"] as const) {
      const res = await handleFollowRequest(name, new Request(BASE, { headers: auth(42) }), broken);
      expect(res.status, name).toBe(503);
      expectPrivate(res);
      expect(await bodyOf(res)).toMatchObject({ error: { code: "unavailable" } });
    }
  });

  it("the routes fail open on a malformed KV_REST_API_URL: no limit, and every response is still no-store", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("KV_REST_API_URL", "not-a-url");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    try {
      const collection = await import("@/app/api/follows/route");
      const item = await import("@/app/api/follows/[tag]/route");
      // No sign-in: the default handlers are built (limiter included) and refuse at auth.
      for (const res of [
        await collection.GET(new Request(BASE)),
        await collection.POST(new Request(BASE, { method: "POST", body: "{}" })),
        await item.DELETE(new Request(`${BASE}/base`, { method: "DELETE" })),
      ]) {
        expect(res.status).toBe(401);
        expectPrivate(res);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("route modules", () => {
  it("are dynamic and export only the methods they serve", async () => {
    const collection = await import("@/app/api/follows/route");
    const item = await import("@/app/api/follows/[tag]/route");
    expect(collection.dynamic).toBe("force-dynamic");
    expect(item.dynamic).toBe("force-dynamic");
    expect(Object.keys(collection).sort()).toEqual(["GET", "POST", "dynamic"]);
    expect(Object.keys(item).sort()).toEqual(["DELETE", "dynamic"]);
  });
});
