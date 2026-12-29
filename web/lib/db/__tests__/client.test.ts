import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("getDb", () => {
  it("throws when DATABASE_URL is unset, only when called", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const { getDb } = await import("@/lib/db");
    expect(() => getDb()).toThrow("DATABASE_URL is not set");
  });

  it.each([
    "not a url fakepassword123",
    "postgresql://user:fakepassword123@",
    "postgresql://user:fakepassword123@host",
    "postgresql://:fakepassword123@host/db",
    "mysql://user:fakepassword123@host/db",
  ])(
    "a malformed DATABASE_URL throws a fixed message without the URL (%s)",
    async (url) => {
      vi.stubEnv("DATABASE_URL", url);
      const { getDb } = await import("@/lib/db");
      let caught: unknown;
      try {
        getDb();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      const err = caught as Error;
      expect(err.message).toBe("DATABASE_URL is not a valid Postgres URL");
      expect(err.cause).toBeUndefined();
      expect(`${err.message}\n${err.stack}`).not.toContain("fakepassword123");
    },
  );

  it("creates one client lazily and reuses it (no connection until a query)", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://user:pw@ep-test.example.invalid/neondb");
    const { getDb } = await import("@/lib/db");
    const db = getDb();
    expect(getDb()).toBe(db);
  });
});
