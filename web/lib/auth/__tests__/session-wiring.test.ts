import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";

// The routes' own handlers (not test doubles) accept a session token, against a PGlite database in place of Neon.
// Redis is unset here, so the rate limits are open.

const migrationsFolder = path.resolve(__dirname, "../../../drizzle");
const client = new PGlite();
const db = drizzle({ client, schema });

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));

const { handleFollowRequest } = await import("@/lib/follows/api");
const { handlePersonDataRequest } = await import("@/lib/person/api");
const { hashSessionToken, newSessionToken } = await import("@/lib/auth/session");
const { createSession } = await import("@/lib/db/sessions");
const { addFollow } = await import("@/lib/db/follows");

const web = path.resolve(__dirname, "../../..");

beforeAll(async () => {
  await migrate(db, { migrationsFolder });
});

afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE sessions, follows, events, follow_counts`);
  vi.stubEnv("KV_REST_API_URL", "");
  vi.stubEnv("KV_REST_API_TOKEN", "");
});

async function signIn(fid: number) {
  const token = newSessionToken();
  await createSession(db, fid, hashSessionToken(token));
  return token;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe("the personal APIs' own handlers accept a session token", () => {
  it("GET /api/follows lists the session's follows; an unknown token is 401", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await addFollow(db, 42, "art", "Art");
      const token = await signIn(42);
      const ok = await handleFollowRequest("list", new Request("https://tagcaster.app/api/follows", { headers: bearer(token) }));
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { follows: { tag: string }[] }).follows.map((f) => f.tag)).toEqual(["art"]);
      const unknown = await handleFollowRequest("list", new Request("https://tagcaster.app/api/follows", { headers: bearer(newSessionToken()) }));
      expect(unknown.status).toBe(401);
    } finally {
      errors.mockRestore();
    }
  });

  it("DELETE /api/me/data with a session token deletes the data and the session; the token is then 401", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await addFollow(db, 42, "art", "Art");
      const token = await signIn(42);
      const request = () => new Request("https://tagcaster.app/api/me/data", { method: "DELETE", headers: bearer(token) });
      const deleted = await handlePersonDataRequest("deleteAll", request());
      expect(deleted.status).toBe(200);
      expect(await deleted.json()).toEqual({ deleted: { follows: 1, events: 1 } });
      expect((await db.execute(sql`SELECT count(*)::int AS n FROM sessions`)).rows).toEqual([{ n: 0 }]);
      expect((await handlePersonDataRequest("deleteAll", request())).status).toBe(401);
    } finally {
      errors.mockRestore();
    }
  });

  it("GET /api/following verifies with verifyPersonAuth too; POST /api/session with Quick Auth only", () => {
    const following = readFileSync(path.join(web, "lib/following/api.ts"), "utf8");
    expect(following).toMatch(/verify: \(r\) => verifyPersonAuth\(r, \{ db: getDb \}\)/);
    const session = readFileSync(path.join(web, "lib/session/api.ts"), "utf8");
    expect(session).toMatch(/verify: \(request\) => verifyFarcasterAuth\(request\)/);
    expect(session).not.toContain("verifyPersonAuth");
  });
});
