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

  it("creates one client lazily and reuses it (no connection until a query)", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://user:pw@ep-test.example.invalid/neondb");
    const { getDb } = await import("@/lib/db");
    const db = getDb();
    expect(getDb()).toBe(db);
  });
});
