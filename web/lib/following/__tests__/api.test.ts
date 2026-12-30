import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CastCardProps } from "@/components/cast-card/types";
import * as schema from "@/db/schema";
import type { AuthResult } from "@/lib/auth";
import type { FollowingResponse } from "@/lib/mini/following";
import type { RateLimiter } from "@/lib/rate-limit";
import { decodeCursor, encodeCursor, type Cursor } from "@/lib/subgraph/cursor";
import type { FeedView, Loaded } from "@/lib/view/types";

vi.mock("server-only", () => ({}));

const { createFollowingHandler } = await import("@/lib/following/api");
const { addFollow, removeFollow } = await import("@/lib/db/follows");
const { feedWhere, PAGE_SIZE } = await import("@/lib/subgraph/queries");

const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });
const CHANNEL = "0x067b5a74198b474fe9381d1231e9595b98050179";

async function fakeVerify(request: Request): Promise<AuthResult> {
  const header = request.headers.get("authorization");
  if (!header) return { ok: false, reason: "missing", status: 401 };
  const token = header.replace(/^Bearer /, "");
  if (token === "expired") return { ok: false, reason: "expired", status: 401 };
  if (token === "down") return { ok: false, reason: "unavailable", status: 503 };
  const match = /^fid-(\d+)$/.exec(token);
  return match ? { ok: true, fid: Number(match[1]) } : { ok: false, reason: "invalid", status: 401 };
}

// ---------------------------------------------------------------------------
// An in-memory subgraph: records, and an evaluator for the `where` feedWhere builds (channel, tags_.machineName_in,
// and/or, timestamp_lt, timestamp + id_lt), ordered as graph-node orders the feed (timestamp desc, then id desc).

type Rec = { id: string; timestamp: string; tags: string[] };
let records: Rec[] = [];

function matches(r: Rec, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "and") return (value as Record<string, unknown>[]).every((w) => matches(r, w));
    if (key === "or") return (value as Record<string, unknown>[]).some((w) => matches(r, w));
    if (key === "channel") return value === CHANNEL;
    if (key === "tags_") return r.tags.some((t) => (value as { machineName_in: string[] }).machineName_in.includes(t));
    if (key === "timestamp_lt") return BigInt(r.timestamp) < BigInt(value as string);
    if (key === "timestamp") return r.timestamp === value;
    if (key === "id_lt") return r.id < (value as string);
    throw new Error(`unexpected filter ${key}`);
  });
}

const byFeedOrder = (a: Rec, b: Rec) =>
  a.timestamp === b.timestamp ? (a.id < b.id ? 1 : -1) : BigInt(b.timestamp) > BigInt(a.timestamp) ? 1 : -1;

function card(r: Rec): CastCardProps {
  return {
    tags: r.tags.map((t) => ({ machineName: t, display: t })),
    tagger: "0xabc",
    recordTime: Number(r.timestamp),
    links: { etscan: null, tx: null, farcaster: null },
    tagHref: (m) => `/mini/tag/${m}`,
    taggerHref: "https://tagcaster.app/tagger/0xabc",
    cast: { state: "unavailable", reason: "fetch_failed" },
  };
}

const feedCalls: { names: string[]; cursor: string | undefined }[] = [];
let feedDown = false;

async function fakeFeed(names: string[], cursor: string | undefined): Promise<Loaded<FeedView>> {
  feedCalls.push({ names, cursor });
  if (feedDown) return { ok: false };
  const decoded: Cursor | null = cursor ? decodeCursor(cursor) : null;
  const where = feedWhere(CHANNEL, { kind: "tags", machineNames: [...names].sort() }, decoded);
  const rows = records.filter((r) => matches(r, where)).sort(byFeedOrder).slice(0, PAGE_SIZE + 1);
  const page = rows.slice(0, PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    ok: true,
    value: {
      cards: page.map((r) => ({ key: r.id, props: card(r) })),
      nextCursor: rows.length > PAGE_SIZE ? encodeCursor({ timestamp: last.timestamp, id: last.id }) : null,
    },
  };
}

const allowAll: RateLimiter = { hit: async () => ({ ok: true }) };
let limiter: RateLimiter = allowAll;

const handler = createFollowingHandler({
  verify: fakeVerify,
  db: () => db,
  limiter: { hit: (key) => limiter.hit(key) },
  feed: fakeFeed,
});

async function get(fid: number | string | null, query = "") {
  const headers: Record<string, string> = fid === null ? {} : { authorization: `Bearer ${typeof fid === "number" ? `fid-${fid}` : fid}` };
  const res = await handler(new Request(`https://tagcaster.app/api/following${query}`, { headers }));
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  return res;
}

async function page(fid: number, query = ""): Promise<FollowingResponse> {
  const res = await get(fid, query);
  expect(res.status).toBe(200);
  return (await res.json()) as FollowingResponse;
}

/** Every page from the newest, following nextCursor; `between` runs before each older page. */
async function allPages(fid: number, between?: (n: number) => Promise<void>, tag?: string) {
  const pages: FollowingResponse[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < 50; n++) {
    if (n > 0 && between) await between(n);
    const params = new URLSearchParams();
    if (tag) params.set("tag", tag);
    if (cursor) params.set("cursor", cursor);
    const p = await page(fid, params.size ? `?${params}` : "");
    pages.push(p);
    cursor = p.feed?.nextCursor ?? null;
    if (!cursor) break;
  }
  return pages;
}

const TAGS = Array.from({ length: 100 }, (_, i) => `t${String(i).padStart(3, "0")}`);

/** 150 records, ids of equal length; some share a timestamp; every 5th carries two followed tags; some carry none. */
function seed() {
  records = Array.from({ length: 150 }, (_, i) => {
    const tags = [TAGS[i % 100]];
    if (i % 5 === 0) tags.push(TAGS[(i + 37) % 100]);
    if (i % 7 === 0) tags.splice(0, tags.length, "unfollowed");
    return { id: String(5000 + i), timestamp: String(1_800_000_000 - Math.floor(i / 3)), tags };
  });
}

async function followAll(fid: number, tags: string[]) {
  for (const t of tags) expect((await addFollow(db, fid, t, t.toUpperCase())).status).toBe("added");
}

const keys = (pages: FollowingResponse[]) => pages.flatMap((p) => p.feed?.cards.map((c) => c.key) ?? []);
const expected = (followed: string[]) =>
  records.filter((r) => r.tags.some((t) => followed.includes(t))).sort(byFeedOrder).map((r) => r.id);

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE follows, events, follow_counts`);
  limiter = allowAll;
  feedDown = false;
  feedCalls.length = 0;
  seed();
});

describe("GET /api/following: access", () => {
  it("needs a verified sign-in; every answer is private, no-store", async () => {
    const missing = await get(null);
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe("Bearer");
    expect(await missing.json()).toMatchObject({ error: { code: "unauthenticated" } });
    expect((await get("expired")).status).toBe(401);
    const down = await get("down");
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ error: { code: "auth_unavailable" } });
    expect(feedCalls).toEqual([]);
  });

  it("reads only the signed-in person's follows; a fid or tag list in the query is ignored", async () => {
    await followAll(1, ["t001"]);
    await followAll(2, ["t002"]);
    const one = await page(1, "?fid=2&tags=t002&machineNames=t002");
    expect(one.follows).toEqual([{ tag: "t001", display: "T001" }]);
    expect(feedCalls).toEqual([{ names: ["t001"], cursor: undefined }]);
    expect(one.feed?.cards.every((c) => c.matched.includes("t001"))).toBe(true);
    const two = await page(2);
    expect(two.follows).toEqual([{ tag: "t002", display: "T002" }]);
    expect(two.feed?.cards.every((c) => c.matched.includes("t002"))).toBe(true);
  });

  it("rate limits per person", async () => {
    limiter = { hit: async () => ({ ok: false, retryAfterSeconds: 12 }) };
    const res = await get(1);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("12");
  });

  it("refuses a malformed cursor or tag before reading anything", async () => {
    await followAll(1, ["t001"]);
    for (const q of ["?cursor=nope", `?cursor=${"a".repeat(600)}`]) {
      const res = await get(1, q);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_cursor" } });
    }
    const bad = await get(1, "?tag=bad!");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "invalid_tag" } });
    expect(feedCalls).toEqual([]);
  });
});

describe("GET /api/following: the timeline", () => {
  it("no follows: an empty feed, and the subgraph is not asked", async () => {
    const body = await page(1);
    expect(body).toEqual({ follows: [], count: 0, limit: 100, tag: null, feed: { cards: [], nextCursor: null, hiddenDeleted: 0 } });
    expect(feedCalls).toEqual([]);
  });

  it("100 follows: pages through every matching record once, newest first; two followed tags label one card", async () => {
    await followAll(1, TAGS);
    const pages = await allPages(1);
    expect(feedCalls[0].names).toHaveLength(100);
    const seen = keys(pages);
    expect(seen).toEqual(expected(TAGS));
    expect(new Set(seen).size).toBe(seen.length);
    // Record 5000 carries only an unfollowed tag.
    expect(seen).not.toContain("5000");
    const twoTag = pages.flatMap((p) => p.feed?.cards ?? []).find((c) => c.key === "5005");
    expect(twoTag?.matched).toEqual(["t005", "t042"]);
    // The card carries no tagHref function: the client adds the slim tag link.
    expect(twoTag?.card).not.toHaveProperty("tagHref");
    expect(twoTag?.card.taggerHref).toBe("https://tagcaster.app/tagger/0xabc");
  });

  it("an unfollow between pages: the next page continues from the cursor with the new set, never a record twice", async () => {
    await followAll(1, TAGS);
    const dropped = "t042";
    const pages = await allPages(1, async (n) => {
      if (n === 1) expect(await removeFollow(db, 1, dropped)).toBe(true);
    });
    const first = pages[0].feed!.cards;
    const rest = pages.slice(1).flatMap((p) => p.feed!.cards);
    const seen = keys(pages);
    expect(new Set(seen).size).toBe(seen.length);
    // The first page was read with all 100; the rest with 99: they are exactly the older records for the 99.
    const remaining = TAGS.filter((t) => t !== dropped);
    const lastFirst = records.find((r) => r.id === first[first.length - 1].key)!;
    const older = expected(remaining).filter((id) => {
      const r = records.find((x) => x.id === id)!;
      return r.id !== lastFirst.id && byFeedOrder(lastFirst, r) < 0;
    });
    expect(rest.map((c) => c.key)).toEqual(older);
    expect(rest.every((c) => !c.matched.includes(dropped))).toBe(true);
    expect(pages[1].follows).toHaveLength(99);
  });

  it("a follow between pages: older records of the new tag appear from the cursor on, still once each", async () => {
    await followAll(1, TAGS.slice(0, 50));
    const pages = await allPages(1, async (n) => {
      if (n === 1) await followAll(1, ["t077"]);
    });
    const seen = keys(pages);
    expect(new Set(seen).size).toBe(seen.length);
    const rest = pages.slice(1).flatMap((p) => p.feed!.cards);
    expect(rest.some((c) => c.matched.includes("t077"))).toBe(true);
  });

  it("tag=<followed tag> narrows to it; a tag not followed gives an empty page without asking the subgraph", async () => {
    await followAll(1, TAGS);
    const pages = await allPages(1, undefined, "T005");
    expect(pages[0].tag).toBe("t005");
    expect(keys(pages)).toEqual(expected(["t005"]));
    expect(feedCalls.every((c) => c.names.length === 1 && c.names[0] === "t005")).toBe(true);

    feedCalls.length = 0;
    const other = await page(1, "?tag=unfollowed");
    expect(other.feed).toEqual({ cards: [], nextCursor: null, hiddenDeleted: 0 });
    expect(other.follows).toHaveLength(100);
    expect(feedCalls).toEqual([]);
  });

  it("a subgraph outage: feed null, the follow list still given", async () => {
    await followAll(1, ["t001"]);
    feedDown = true;
    const body = await page(1);
    expect(body.feed).toBeNull();
    expect(body.follows).toEqual([{ tag: "t001", display: "T001" }]);
  });

  it("a database failure is a 503, never a 500", async () => {
    const broken = createFollowingHandler({
      verify: fakeVerify,
      db: () => {
        throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
      },
      limiter: allowAll,
      feed: fakeFeed,
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await broken(new Request("https://tagcaster.app/api/following", { headers: { authorization: "Bearer fid-1" } }));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toMatchObject({ error: { code: "unavailable" } });
  });
});
