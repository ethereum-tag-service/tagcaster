import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../../utils/logger.js", () => ({
  getComponentLogger: () => loggerMock,
}));

vi.mock("@farcaster/hub-nodejs", () => ({
  HubEventType: { MERGE_MESSAGE: 1 },
  getSSLHubRpcClient: vi.fn(),
  getInsecureHubRpcClient: vi.fn(),
  createDefaultMetadataKeyInterceptor: vi.fn(),
}));

import { getInsecureHubRpcClient } from "@farcaster/hub-nodejs";
import { FarcasterConnection, normalizeHubUrl } from "../farcasterConnection.js";

/** Hub client whose every subscription yields `events` and then stays open. */
function fakeHub(events: Array<{ id: number }>) {
  const subscribe = vi.fn(async () => ({
    isErr: () => false,
    value: (async function* () {
      for (const event of events) yield event;
      await new Promise(() => {});
    })(),
  }));
  vi.mocked(getInsecureHubRpcClient).mockReturnValue({
    $: { waitForReady: (_deadline: number, cb: (e?: Error) => void) => cb() },
    subscribe,
    close: vi.fn(),
  } as any);
  return subscribe;
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
}

describe("FarcasterConnection hub cursor (fromId resume)", () => {
  it("resumes from the persisted cursor and saves the last handled event id", async () => {
    const subscribe = fakeHub([{ id: 42 }, { id: 43 }]);
    const saved: number[] = [];
    const onEvent = vi.fn(async () => {});
    const connection = new FarcasterConnection(
      { hubUrl: "localhost:2283", cursor: { load: async () => 41, save: async (id) => void saved.push(id) } },
      { onEvent },
    );

    await connection.start();
    await until(() => connection.getLastHandledId() === 43);
    expect(subscribe).toHaveBeenCalledWith({ eventTypes: [1], fromId: 41 });

    await connection.stop();
    expect(saved).toEqual([43]);
  });

  it("does not advance past an event whose handler fails, and resubscribes from the last handled id", async () => {
    const subscribe = fakeHub([{ id: 10 }, { id: 11 }]);
    let failures = 1;
    const onEvent = vi.fn(async (event: { id: number }) => {
      if (event.id === 11 && failures-- > 0) throw new Error("db down");
    });
    const connection = new FarcasterConnection(
      { hubUrl: "localhost:2283", cursor: { load: async () => undefined, save: async () => {} } },
      { onEvent: onEvent as any },
    );

    await connection.start();
    await until(() => subscribe.mock.calls.length >= 2);
    expect(subscribe.mock.calls[0]).toEqual([{ eventTypes: [1] }]);
    expect(subscribe.mock.calls[1]).toEqual([{ eventTypes: [1], fromId: 10 }]);
    await until(() => connection.getLastHandledId() === 11);
    await connection.stop();
  });
});

describe("FarcasterConnection", () => {
  let connection: FarcasterConnection;

  beforeEach(() => {
    vi.clearAllMocks();
    connection = new FarcasterConnection({ hubUrl: "localhost:2283" }, { onEvent: vi.fn() });
  });

  afterEach(async () => {
    // Ensure cleanup if started
    try {
      await connection.stop();
    } catch {}
  });

  describe("createAbortPromise (via abort signal cleanup)", () => {
    it("cleanup removes the abort listener — no leak after repeated cycles", () => {
      // Access private method via type assertion for testing
      const conn = connection as any;
      conn.abortController = new AbortController();
      const signal = conn.abortController.signal;

      // Track listener count via spy
      const addSpy = vi.spyOn(signal, "addEventListener");
      const removeSpy = vi.spyOn(signal, "removeEventListener");

      // Simulate 100 iterations where iterator.next() wins the race
      for (let i = 0; i < 100; i++) {
        const { cleanup } = conn.createAbortPromise();
        cleanup();
      }

      expect(addSpy).toHaveBeenCalledTimes(100);
      expect(removeSpy).toHaveBeenCalledTimes(100);
    });

    it("returns immediate rejection when signal is undefined", async () => {
      const conn = connection as any;
      conn.abortController = null;

      const { promise, cleanup } = conn.createAbortPromise();
      await expect(promise).rejects.toThrow("No abort controller");
      // cleanup should be a no-op
      expect(() => cleanup()).not.toThrow();
    });

    it("rejects immediately when signal is already aborted", async () => {
      const conn = connection as any;
      conn.abortController = new AbortController();
      conn.abortController.abort();

      const { promise } = conn.createAbortPromise();
      await expect(promise).rejects.toThrow("Stream aborted for reconnection");
    });

    it("rejects when abort fires after creation", async () => {
      const conn = connection as any;
      conn.abortController = new AbortController();

      const { promise } = conn.createAbortPromise();

      // Abort after a tick
      setTimeout(() => conn.abortController.abort(), 1);

      await expect(promise).rejects.toThrow("Stream aborted for reconnection");
    });

    it("cleanup is safe to call after abort fires (idempotent)", async () => {
      const conn = connection as any;
      conn.abortController = new AbortController();

      const { promise, cleanup } = conn.createAbortPromise();
      conn.abortController.abort();

      // Catch the expected rejection so it doesn't become unhandled
      await expect(promise).rejects.toThrow("Stream aborted for reconnection");

      // Should not throw — listener already auto-removed by { once: true }
      expect(() => cleanup()).not.toThrow();
    });
  });
});

describe("normalizeHubUrl", () => {
  it("detects localhost as non-SSL", () => {
    const result = normalizeHubUrl("localhost:2283");
    expect(result).toEqual({ hubUrl: "localhost:2283", useSSL: false });
  });

  it("detects 127.0.0.1 as non-SSL", () => {
    const result = normalizeHubUrl("127.0.0.1:2283");
    expect(result).toEqual({ hubUrl: "127.0.0.1:2283", useSSL: false });
  });

  it("detects remote host as SSL", () => {
    const result = normalizeHubUrl("hub.example.com:2283");
    expect(result).toEqual({ hubUrl: "hub.example.com:2283", useSSL: true });
  });

  it("appends :443 to Pinata URLs without port", () => {
    const result = normalizeHubUrl("hub.pinata.cloud");
    expect(result).toEqual({ hubUrl: "hub.pinata.cloud:443", useSSL: true });
  });

  it("does not append port to Neynar URLs with existing port", () => {
    const result = normalizeHubUrl("hub.neynar.com:2283");
    expect(result).toEqual({ hubUrl: "hub.neynar.com:2283", useSSL: true });
  });

  it("trims whitespace", () => {
    const result = normalizeHubUrl("  localhost:2283  ");
    expect(result).toEqual({ hubUrl: "localhost:2283", useSSL: false });
  });
});
