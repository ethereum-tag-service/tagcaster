import { beforeEach, describe, expect, it, vi } from "vitest";

const getDbMock = vi.hoisted(() => vi.fn());
const metricsMock = vi.hoisted(() => ({
  jobsEnqueued: { inc: vi.fn() },
  dbQueryFailures: { labels: vi.fn(() => ({ inc: vi.fn() })) },
}));
const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("../../db/index.js", () => ({
  getDb: getDbMock,
}));
vi.mock("../../utils/metrics.js", () => metricsMock);
vi.mock("../../utils/logger.js", () => ({
  getComponentLogger: () => loggerMock,
}));

import { PostgresTagJobStore } from "../PostgresTagJobStore.js";

const job = {
  jobId: "abc",
  castHash: "abc",
  fid: 7,
  targetURI: "https://warpcast.com/~/conversations/0xabc",
  recordType: "discovery",
  tags: ["#a", "#b"],
  tagCount: 2,
};

/** db.insert().values().onConflictDoNothing() resolving to `result`; captures the inserted values. */
function insertDb(result: { rowCount: number }) {
  const captured: { values?: Record<string, unknown>; target?: unknown } = {};
  const db = {
    insert: vi.fn(() => ({
      values: vi.fn((values: Record<string, unknown>) => {
        captured.values = values;
        return {
          onConflictDoNothing: vi.fn((opts: { target: unknown }) => {
            captured.target = opts.target;
            return Promise.resolve(result);
          }),
        };
      }),
    })),
  };
  return { db, captured };
}

/** db.select().from().where() resolving to `rows`. */
function selectDb(rows: unknown[] | Error) {
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => (rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows))),
      })),
    })),
  };
}

describe("PostgresTagJobStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enqueue inserts a PENDING job with no tagger and counts a new insert", async () => {
    const { db, captured } = insertDb({ rowCount: 1 });
    getDbMock.mockReturnValue(db);

    expect(await new PostgresTagJobStore().enqueue(job)).toBe(true);
    expect(captured.values).toMatchObject({
      jobId: "abc",
      fid: 7,
      tagger: null,
      targetUri: job.targetURI,
      status: "PENDING",
      attemptCount: 0,
    });
    expect(captured.target).toBeDefined(); // ON CONFLICT (job_id) DO NOTHING
    expect(metricsMock.jobsEnqueued.inc).toHaveBeenCalledTimes(1);
  });

  it("enqueue stores the clipped cast text and the cast timestamp; the username stays null until resolved", async () => {
    const { db, captured } = insertDb({ rowCount: 1 });
    getDbMock.mockReturnValue(db);

    await new PostgresTagJobStore().enqueue({ ...job, castText: "gm frens #a", castTimestamp: 1_796_128_496 });
    expect(captured.values).toMatchObject({
      castText: "gm frens #a",
      castTimestamp: 1_796_128_496,
      authorUsername: null,
    });
  });

  it("enqueue stores nulls when the cast has no text or timestamp", async () => {
    const { db, captured } = insertDb({ rowCount: 1 });
    getDbMock.mockReturnValue(db);

    await new PostgresTagJobStore().enqueue(job);
    expect(captured.values).toMatchObject({ castText: null, castTimestamp: null, authorUsername: null });
  });

  it("enqueue is idempotent: a duplicate cast returns false and is not counted", async () => {
    const { db } = insertDb({ rowCount: 0 });
    getDbMock.mockReturnValue(db);

    expect(await new PostgresTagJobStore().enqueue(job)).toBe(false);
    expect(metricsMock.jobsEnqueued.inc).not.toHaveBeenCalled();
  });

  it("countByStatus parses the bigint count", async () => {
    getDbMock.mockReturnValue(selectDb([{ count: "42" }]));
    expect(await new PostgresTagJobStore().countByStatus("PENDING")).toBe(42);
  });

  it("countByStatus records a DB failure metric and rethrows", async () => {
    getDbMock.mockReturnValue(selectDb(new Error("db down")));
    await expect(new PostgresTagJobStore().countByStatus("PENDING")).rejects.toThrow("db down");
    expect(metricsMock.dbQueryFailures.labels).toHaveBeenCalledWith({ operation: "countByStatus" });
  });

  it("getOldestPendingAgeSeconds is 0 with no pending jobs and the age otherwise", async () => {
    getDbMock.mockReturnValue(selectDb([{ oldestCreatedAt: null }]));
    expect(await new PostgresTagJobStore().getOldestPendingAgeSeconds()).toBe(0);

    getDbMock.mockReturnValue(selectDb([{ oldestCreatedAt: new Date(Date.now() - 90_000) }]));
    const age = await new PostgresTagJobStore().getOldestPendingAgeSeconds();
    expect(age).toBeGreaterThanOrEqual(89);
    expect(age).toBeLessThan(120);
  });
});
