import { beforeEach, describe, expect, it, vi } from "vitest";

const loggerMock = vi.hoisted(() => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const enqueue = vi.hoisted(() => vi.fn(async (_job: Record<string, unknown>) => true));

vi.mock("../../utils/logger.js", () => ({ getComponentLogger: () => loggerMock }));
vi.mock("../../stores/index.js", () => ({ getTagJobStore: () => ({ enqueue }) }));
vi.mock("@farcaster/hub-nodejs", () => ({
  HubEventType: { MERGE_MESSAGE: 1 },
  isCastAddMessage: () => true,
}));

import { CastProcessor, farcasterToUnixTimestamp } from "../castProcessor.js";

// Farcaster time: seconds since 2021-01-01T00:00:00Z.
const FC_TIMESTAMP = 186_669_296;

function castEvent(hashByte: number, text: string) {
  return {
    type: 1,
    mergeMessageBody: {
      message: {
        hash: new Uint8Array(20).fill(hashByte),
        data: { fid: 7, timestamp: FC_TIMESTAMP, castAddBody: { text } },
      },
    },
  } as never;
}

describe("CastProcessor: what a queued job carries for target data", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stores the cast time in Unix seconds and the cast text on one line", async () => {
    await new CastProcessor({}).processEvent(castEvent(0xaa, "gm\n\nfrens  #ets"));

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0]).toMatchObject({
      jobId: "aa".repeat(20),
      fid: 7,
      tags: ["#ets"],
      castText: "gm frens #ets",
      castTimestamp: farcasterToUnixTimestamp(FC_TIMESTAMP),
    });
    expect(new Date(farcasterToUnixTimestamp(FC_TIMESTAMP) * 1000).toISOString()).toBe("2026-12-01T12:34:56.000Z");
  });

  it("stores at most 101 characters of a long cast, and no NUL byte", async () => {
    await new CastProcessor({}).processEvent(castEvent(0xbb, `#ets a\u0000b ${"long ".repeat(200)}`));

    const castText = enqueue.mock.calls[0][0].castText as string;
    expect(castText.startsWith("#ets a b long long")).toBe(true);
    expect([...castText]).toHaveLength(101);
  });

  it("does not log the cast text", async () => {
    await new CastProcessor({}).processEvent(castEvent(0xcc, "zebra-quartz-text #ets"));
    const logged = JSON.stringify(Object.values(loggerMock).flatMap((fn) => fn.mock.calls));
    expect(logged).not.toContain("zebra-quartz");
  });
});
