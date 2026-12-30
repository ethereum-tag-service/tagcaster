import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import type { AuthResult } from "@/lib/auth";
import type { Db } from "@/lib/db";
import type { RateLimiter } from "@/lib/rate-limit";

vi.mock("server-only", () => ({}));

const { createSessionHandlers, handleSessionRequest, SIGN_IN_MAX_AGE_SECONDS, SIGN_IN_FUTURE_SKEW_SECONDS } = await import(
  "@/lib/session/api"
);
const { hashSessionToken, verifyPersonAuth } = await import("@/lib/auth/session");
const { deletePersonData } = await import("@/lib/db/person");
const { isSessionToken } = await import("@/lib/session-token");

const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });

const NOW_MS = Date.UTC(2026, 11, 30, 12, 0, 0);
const NOW_S = NOW_MS / 1000;

/**
 * Test Quick Auth tokens: "jwt-<fid>-<iat>" verifies as fid with that iat ("none": no iat); "expired", "down" and
 * anything else are refusals. The calls are recorded.
 */
const verifyCalls: string[] = [];
async function fakeVerify(request: Request): Promise<AuthResult> {
  const header = request.headers.get("authorization");
  if (!header) return { ok: false, reason: "missing", status: 401 };
  const token = header.replace(/^Bearer /, "");
  verifyCalls.push(token);
  if (token === "expired") return { ok: false, reason: "expired", status: 401 };
  if (token === "down") return { ok: false, reason: "unavailable", status: 503 };
  const match = /^jwt-(\d+)-(none|-?\d+)$/.exec(token);
  if (!match) return { ok: false, reason: "invalid", status: 401 };
  return match[2] === "none" ? { ok: true, fid: Number(match[1]) } : { ok: true, fid: Number(match[1]), issuedAt: Number(match[2]) };
}

const allowAll: RateLimiter = { hit: async () => ({ ok: true }) };
let limiter: RateLimiter = allowAll;
let dbFactory: () => Db = () => db as unknown as Db;
const limiterKeys: string[] = [];

const handlers = createSessionHandlers({
  verify: fakeVerify,
  db: () => dbFactory(),
  limiter: {
    hit: (key) => {
      limiterKeys.push(key);
      return limiter.hit(key);
    },
  },
  now: () => NOW_MS,
});

function post(token: string | null, extra: RequestInit = {}) {
  const headers: Record<string, string> = token === null ? {} : { authorization: `Bearer ${token}` };
  return handlers.create(new Request("https://tagcaster.app/api/session", { method: "POST", headers, ...extra }));
}

const jwt = (fid: number, iat: number | "none" = NOW_S) => `jwt-${fid}-${iat}`;

async function bodyOf(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

async function sessionRows() {
  return (await db.execute(sql`SELECT token_hash, fid FROM sessions ORDER BY fid, token_hash`)).rows as { token_hash: string; fid: number }[];
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE sessions, follows, events, follow_counts`);
  limiter = allowAll;
  dbFactory = () => db as unknown as Db;
  verifyCalls.length = 0;
  limiterKeys.length = 0;
});

describe("POST /api/session", () => {
  it("creates a session from a fresh Quick Auth token: 201 { token, fid, expiresAt }, private and no-store", async () => {
    const response = await post(jwt(42));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await bodyOf(response);
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "fid", "token"]);
    expect(body.fid).toBe(42);
    expect(isSessionToken(body.token)).toBe(true);
    const expires = Date.parse(body.expiresAt as string);
    // From the database's clock (PGlite's is the real one here), 30 days on.
    expect(Math.abs(expires - (Date.now() + 30 * 86_400_000))).toBeLessThan(60_000);
    expect(await sessionRows()).toEqual([{ token_hash: hashSessionToken(body.token as string), fid: 42 }]);
    expect(limiterKeys).toEqual(["42"]);
  });

  it("the token it returns signs in to the personal APIs, and stops working after 'delete my data'", async () => {
    const { token } = await bodyOf(await post(jwt(42)));
    const verify = (t: unknown) =>
      verifyPersonAuth(new Request("https://tagcaster.app/api/follows", { headers: { authorization: `Bearer ${t}` } }), {
        db: () => db as unknown as Db,
      });
    await expect(verify(token)).resolves.toEqual({ ok: true, fid: 42 });
    await deletePersonData(db as unknown as Db, 42);
    await expect(verify(token)).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("each call makes a new session (two at once: two rows, both usable)", async () => {
    const [a, b] = await Promise.all([post(jwt(42)), post(jwt(42))]);
    const [ta, tb] = [(await bodyOf(a)).token, (await bodyOf(b)).token];
    expect(ta).not.toBe(tb);
    expect((await sessionRows()).map((r) => r.token_hash).sort()).toEqual([hashSessionToken(ta as string), hashSessionToken(tb as string)].sort());
  });

  describe("only a recent Quick Auth token creates one", () => {
    it(`accepts an iat up to ${SIGN_IN_MAX_AGE_SECONDS} s old`, async () => {
      expect((await post(jwt(42, NOW_S - SIGN_IN_MAX_AGE_SECONDS))).status).toBe(201);
    });

    it.each([
      ["one second too old", NOW_S - SIGN_IN_MAX_AGE_SECONDS - 1],
      ["an hour old (a token still in a browser's memory)", NOW_S - 3600],
      ["too far in the future", NOW_S + SIGN_IN_FUTURE_SKEW_SECONDS + 1],
    ])("refuses %s: 401, no session", async (_label, iat) => {
      const response = await post(jwt(42, iat));
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(await bodyOf(response)).toEqual({ error: { code: "unauthenticated", message: "Sign in again to stay signed in." } });
      expect(await sessionRows()).toEqual([]);
      expect(limiterKeys).toEqual([]);
    });

    it("refuses a token without iat", async () => {
      expect((await post(jwt(42, "none"))).status).toBe(401);
      expect(await sessionRows()).toEqual([]);
    });

    it("accepts a little clock skew ahead", async () => {
      expect((await post(jwt(42, NOW_S + SIGN_IN_FUTURE_SKEW_SECONDS))).status).toBe(201);
    });
  });

  describe("a session token never creates or extends a session", () => {
    it.each([
      ["a live one", "live"],
      ["a well-formed unknown one", `tcs_${"a".repeat(43)}`],
      ["a malformed one", "tcs_short"],
    ])("%s: 401, not passed to the Quick Auth check, no row", async (_label, kind) => {
      let token = kind;
      if (kind === "live") token = (await bodyOf(await post(jwt(42)))).token as string;
      const before = await sessionRows();
      verifyCalls.length = 0;
      const response = await post(token);
      expect(response.status).toBe(401);
      expect((await bodyOf(response)).error).toMatchObject({ code: "unauthenticated" });
      expect(verifyCalls).toEqual([]);
      expect(await sessionRows()).toEqual(before);
    });
  });

  it.each([
    ["no Authorization header", null, "Sign in with Farcaster to stay signed in."],
    ["an invalid token", "forged", "Sign in with Farcaster to stay signed in."],
    ["an expired token", "expired", "Your sign-in has expired. Sign in again."],
  ])("%s: 401 unauthenticated, WWW-Authenticate: Bearer", async (_label, token, message) => {
    const response = await post(token);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await bodyOf(response)).toEqual({ error: { code: "unauthenticated", message } });
  });

  it("Quick Auth unavailable: 503 auth_unavailable", async () => {
    const response = await post("down");
    expect(response.status).toBe(503);
    expect(await bodyOf(response)).toEqual({
      error: { code: "auth_unavailable", message: "Sign-in can't be checked right now. Try again soon." },
    });
  });

  it("rate limited per fid: 429 with Retry-After, no session", async () => {
    limiter = { hit: async () => ({ ok: false, retryAfterSeconds: 17 }) };
    const response = await post(jwt(42));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("17");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect((await bodyOf(response)).error).toMatchObject({ code: "rate_limited" });
    expect(await sessionRows()).toEqual([]);
  });

  it("the database failing: 503 unavailable, logged by name and code only, no token in the log", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      dbFactory = () =>
        ({
          execute: async () => {
            throw Object.assign(new Error("insert failed with a secret in it"), { code: "57P01" });
          },
        }) as unknown as Db;
      const response = await post(jwt(42));
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await bodyOf(response)).toEqual({
        error: { code: "unavailable", message: "Staying signed in is unavailable right now. Try again soon." },
      });
      const logged = errors.mock.calls.flat().map(String).join("\n");
      expect(logged).toBe("[session] create failed: Error (57P01)");
    } finally {
      errors.mockRestore();
    }
  });

  it("never logs the token it creates", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      const { token } = await bodyOf(await post(jwt(42)));
      const logged = spies.flatMap((s) => s.mock.calls.flat().map(String)).join("\n");
      expect(logged).not.toContain((token as string).slice(4));
      expect(logged).not.toContain(hashSessionToken(token as string));
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe("handleSessionRequest", () => {
  it("a throw while building the handlers is a 503 with no-store, never a framework 500", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await handleSessionRequest("create", new Request("https://tagcaster.app/api/session", { method: "POST" }), () => {
        throw new Error("DATABASE_URL is not set");
      });
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    } finally {
      errors.mockRestore();
    }
  });
});
