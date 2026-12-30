import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import type { AuthResult } from "@/lib/auth";
import type { Db } from "@/lib/db";

vi.mock("server-only", () => ({}));

const { hashSessionToken, newSessionToken, verifyPersonAuth } = await import("@/lib/auth/session");
const { createSession } = await import("@/lib/db/sessions");
const { deletePersonData } = await import("@/lib/db/person");
const { isSessionToken } = await import("@/lib/session-token");

const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });

const JWT = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOjF9.c2ln";

function request(token: string | null) {
  return new Request("https://tagcaster.app/api/follows", { headers: token === null ? {} : { authorization: `Bearer ${token}` } });
}

/** The Quick Auth stand-in: counts calls, answers fid 77. */
let jwtCalls = 0;
async function verifyJwt(): Promise<AuthResult> {
  jwtCalls++;
  return { ok: true, fid: 77, issuedAt: 1 };
}

let dbCalls = 0;
const countingDb = () => {
  dbCalls++;
  return db as unknown as Db;
};
const verify = (token: string | null, dbFn: () => Db = countingDb) => verifyPersonAuth(request(token), { db: dbFn, verifyJwt });

async function signIn(fid: number): Promise<string> {
  const token = newSessionToken();
  await createSession(db as unknown as Db, fid, hashSessionToken(token));
  return token;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE sessions, follows, events, follow_counts`);
  jwtCalls = 0;
  dbCalls = 0;
});

describe("newSessionToken", () => {
  it("is the prefix and 32 random bytes in base64url, and never repeats", () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newSessionToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) {
      expect(isSessionToken(token)).toBe(true);
      expect(token.startsWith("tcs_")).toBe(true);
      expect(Buffer.from(token.slice(4), "base64url")).toHaveLength(32);
      expect(token.split(".")).toHaveLength(1); // never JWT-shaped
    }
  });
});

describe("hashSessionToken", () => {
  it("is the SHA-256 hex of the token, stable, and not the token", () => {
    const token = newSessionToken();
    const digest = hashSessionToken(token);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSessionToken(token)).toBe(digest);
    expect(digest).not.toContain(token.slice(4));
    // The SHA-256 test vector for "abc" (FIPS 180-2).
    expect(hashSessionToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("the database holds the hash only, never the token", async () => {
    const token = await signIn(42);
    const result = await db.execute(sql`SELECT token_hash, fid FROM sessions`);
    expect(result.rows).toEqual([{ token_hash: hashSessionToken(token), fid: 42 }]);
    expect(JSON.stringify(result.rows)).not.toContain(token.slice(4));
  });
});

describe("verifyPersonAuth", () => {
  it("a live session token: the session's fid, without the Quick Auth check", async () => {
    const token = await signIn(42);
    await expect(verify(token)).resolves.toEqual({ ok: true, fid: 42 });
    expect(jwtCalls).toBe(0);
  });

  it("anything else goes to the Quick Auth check, without a database call", async () => {
    await expect(verify(JWT)).resolves.toEqual({ ok: true, fid: 77, issuedAt: 1 });
    expect(jwtCalls).toBe(1);
    expect(dbCalls).toBe(0);
  });

  it("no Authorization header: missing, 401, no check at all", async () => {
    await expect(verify(null)).resolves.toEqual({ ok: false, reason: "missing", status: 401 });
    expect(jwtCalls + dbCalls).toBe(0);
  });

  it.each([
    ["too short", "tcs_abc"],
    ["too long", `tcs_${"a".repeat(44)}`],
    ["bad characters", `tcs_${"a".repeat(42)}+`],
    ["padding", `tcs_${"a".repeat(42)}=`],
    ["a dot", `tcs_${"a".repeat(20)}.${"a".repeat(22)}`],
  ])("a malformed session token (%s): 401 before any database call, never sent to Quick Auth", async (_label, token) => {
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: "malformed", status: 401 });
    expect(dbCalls).toBe(0);
    expect(jwtCalls).toBe(0);
  });

  it("an unknown session token: 401", async () => {
    await expect(verify(newSessionToken())).resolves.toEqual({ ok: false, reason: "invalid", status: 401 });
    expect(jwtCalls).toBe(0);
  });

  it("an expired session token: 401 (the database's clock decides)", async () => {
    const token = newSessionToken();
    await db.execute(sql`
      INSERT INTO sessions (token_hash, fid, expires_at) VALUES (${hashSessionToken(token)}, 42, now() - interval '1 millisecond')
    `);
    await expect(verify(token)).resolves.toEqual({ ok: false, reason: "invalid", status: 401 });
  });

  it("revoked by 'delete my data': 401 for every session of the fid", async () => {
    const one = await signIn(42);
    const two = await signIn(42);
    const other = await signIn(7);
    await deletePersonData(db as unknown as Db, 42);
    await expect(verify(one)).resolves.toMatchObject({ ok: false, status: 401 });
    await expect(verify(two)).resolves.toMatchObject({ ok: false, status: 401 });
    await expect(verify(other)).resolves.toEqual({ ok: true, fid: 7 });
  });

  it("the database failing: 503 unavailable, not 401, and the log has neither the token nor its hash", async () => {
    const token = newSessionToken();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failing = () => {
        throw Object.assign(new Error(`connection lost while reading ${hashSessionToken(token)} for ${token}`), { code: "ECONNRESET" });
      };
      await expect(verify(token, failing)).resolves.toEqual({ ok: false, reason: "unavailable", status: 503 });
      const rejecting = () =>
        ({
          select: () => {
            throw new Error(`query failed: ${token}`);
          },
        }) as unknown as Db;
      await expect(verify(token, rejecting)).resolves.toEqual({ ok: false, reason: "unavailable", status: 503 });
      const logged = errors.mock.calls.flat().map(String).join("\n");
      expect(logged).toContain("[auth] session lookup failed: Error (ECONNRESET)");
      expect(logged).not.toContain(token.slice(4));
      expect(logged).not.toContain(hashSessionToken(token));
    } finally {
      errors.mockRestore();
    }
    expect(jwtCalls).toBe(0);
  });
});
