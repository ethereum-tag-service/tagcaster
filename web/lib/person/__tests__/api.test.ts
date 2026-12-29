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

const { createPersonDataHandlers, handlePersonDataRequest } = await import("@/lib/person/api");
const { addFollow, listFollows } = await import("@/lib/db/follows");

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

const handlers = createPersonDataHandlers({
  verify: fakeVerify,
  db: () => dbFactory(),
  limiter: { hit: (key) => limiter.hit(key) },
});

const URL_ = "https://tagcaster.app/api/me/data";

function remove(fid: number | string | null, extra: RequestInit = {}) {
  const headers: Record<string, string> =
    fid === null ? {} : { authorization: `Bearer ${typeof fid === "number" ? `fid-${fid}` : fid}` };
  return handlers.deleteAll(new Request(URL_, { method: "DELETE", headers, ...extra }));
}

async function bodyOf(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

function expectPrivate(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
}

async function eventCount(fid: number): Promise<number> {
  const result = await db.execute(sql`SELECT count(*)::int AS n FROM events WHERE fid = ${fid}`);
  return (result.rows[0] as { n: number }).n;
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

describe("DELETE /api/me/data", () => {
  it("deletes the signed-in person's follows and events, and says how many", async () => {
    await addFollow(db, 42, "art", "Art");
    await addFollow(db, 42, "music", "Music");
    await addFollow(db, 7, "art", "Art");
    const res = await remove(42);
    expect(res.status).toBe(200);
    expectPrivate(res);
    expect(await bodyOf(res)).toEqual({ deleted: { follows: 2, events: 1 } });
    expect(await listFollows(db, 42)).toEqual([]);
    expect(await eventCount(42)).toBe(0);
    // Someone else's data stays.
    expect(await listFollows(db, 7)).toHaveLength(1);
    expect(await eventCount(7)).toBe(1);
  });

  it("is idempotent: a second deletion finds nothing", async () => {
    await addFollow(db, 42, "art", "Art");
    expect((await remove(42)).status).toBe(200);
    const again = await remove(42);
    expect(again.status).toBe(200);
    expect(await bodyOf(again)).toEqual({ deleted: { follows: 0, events: 0 } });
  });

  it("reads the fid from the sign-in only, never from the query or body", async () => {
    await addFollow(db, 7, "art", "Art");
    const res = await handlers.deleteAll(
      new Request(`${URL_}?fid=7`, {
        method: "DELETE",
        headers: { authorization: "Bearer fid-42", "content-type": "application/json" },
        body: JSON.stringify({ fid: 7 }),
      }),
    );
    expect(await bodyOf(res)).toEqual({ deleted: { follows: 0, events: 0 } });
    expect(await listFollows(db, 7)).toHaveLength(1);
  });

  it("401 without a sign-in, or with an expired one; nothing is deleted", async () => {
    await addFollow(db, 42, "art", "Art");
    for (const [fid, message] of [
      [null, "Sign in with Farcaster to delete your data."],
      ["expired", "Your sign-in has expired. Sign in again."],
      ["garbage", "Sign in with Farcaster to delete your data."],
    ] as const) {
      const res = await remove(fid);
      expect(res.status).toBe(401);
      expectPrivate(res);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
      expect(await bodyOf(res)).toEqual({ error: { code: "unauthenticated", message } });
    }
    expect(await listFollows(db, 42)).toHaveLength(1);
  });

  it("503 when the sign-in check can't run", async () => {
    const res = await remove("down");
    expect(res.status).toBe(503);
    expectPrivate(res);
    expect(await bodyOf(res)).toMatchObject({ error: { code: "auth_unavailable" } });
  });

  it("rate limits per verified fid with 429 and Retry-After, before touching the database", async () => {
    const keys: string[] = [];
    limiter = {
      hit: async (key) => {
        keys.push(key);
        return key === "42" ? { ok: false, retryAfterSeconds: 9 } : { ok: true };
      },
    };
    const dbCalls = vi.fn(() => db);
    dbFactory = dbCalls;
    const res = await remove(42);
    expect(res.status).toBe(429);
    expectPrivate(res);
    expect(res.headers.get("retry-after")).toBe("9");
    expect(await bodyOf(res)).toMatchObject({ error: { code: "rate_limited" } });
    expect(dbCalls).not.toHaveBeenCalled();
    expect((await remove(7)).status).toBe(200);
    expect(keys).toEqual(["42", "7"]);
  });

  it("503 when the database is unavailable, logging no token or message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    dbFactory = () => {
      throw new Error("DATABASE_URL is not set");
    };
    const res = await remove(42);
    expect(res.status).toBe(503);
    expectPrivate(res);
    expect(await bodyOf(res)).toEqual({
      error: { code: "unavailable", message: "Your data couldn't be deleted right now. Nothing was changed. Try again soon." },
    });
    const output = logged.mock.calls.flat().join("\n");
    expect(output).toContain("[person-data] delete failed: Error");
    expect(output).not.toMatch(/fid-42|DATABASE_URL/);
  });
});

describe("handlePersonDataRequest and the route", () => {
  it("a throw while building the handlers is a 503 with no-store, not a framework 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handlePersonDataRequest("deleteAll", new Request(URL_, { method: "DELETE" }), () => {
      throw new Error("boom");
    });
    expect(res.status).toBe(503);
    expectPrivate(res);
    expect(await bodyOf(res)).toMatchObject({ error: { code: "unavailable" } });
  });

  it("the route is dynamic, serves DELETE only, and refuses an unsigned request with no-store", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const route = await import("@/app/api/me/data/route");
    expect(route.dynamic).toBe("force-dynamic");
    expect(Object.keys(route).sort()).toEqual(["DELETE", "dynamic"]);
    const res = await route.DELETE(new Request(URL_, { method: "DELETE" }));
    expect(res.status).toBe(401);
    expectPrivate(res);
  });
});
