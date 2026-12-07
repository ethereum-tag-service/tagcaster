import { http, HttpRequestError, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { DryRunBroadcastError, createViemChainGateway } from "../chain.js";
import { classifyError } from "../errors.js";
import { type SubmitterHealth, getSubmitterHealth, runSubmitterLoop } from "../index.js";
import type { CycleResult } from "../submitter.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("runSubmitterLoop (fix 1: shutdown waits for the running cycle)", () => {
  it("stop() resolves only after the in-progress cycle finishes", async () => {
    const gate = deferred();
    let cycles = 0;
    let finished = false;
    const handle = runSubmitterLoop(
      {
        runCycle: async (): Promise<CycleResult> => {
          cycles++;
          await gate.promise;
          finished = true;
          return { kind: "idle" };
        },
      },
      { pollIntervalMs: 60_000 },
    );
    await new Promise((r) => setTimeout(r, 5));
    let stopped = false;
    const stopping = handle.stop().then(() => {
      stopped = true;
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(stopped).toBe(false); // cycle still running
    gate.resolve();
    await stopping;
    expect(finished).toBe(true);
    expect(cycles).toBe(1);
  });

  it("stop() cuts a long sleep short", async () => {
    const handle = runSubmitterLoop({ runCycle: async () => ({ kind: "idle" }) }, { pollIntervalMs: 600_000 });
    await new Promise((r) => setTimeout(r, 5));
    const started = Date.now();
    await handle.stop();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("runSubmitterLoop (fix 2: no dead-lettering while paused)", () => {
  it("runs the dead-letter sweep only on unpaused cycles", async () => {
    const results: CycleResult[] = [
      { kind: "paused", error: { kind: "pause", name: "InsufficientFunds", message: "" } },
      { kind: "paused", error: { kind: "pause", name: "InsufficientFunds", message: "" } },
      { kind: "idle" },
    ];
    let sweeps = 0;
    let sweepsWhilePaused = 0;
    let paused = false;
    const done = deferred();
    const handle = runSubmitterLoop(
      {
        runCycle: async () => {
          const r = results.shift() ?? { kind: "idle" };
          paused = r.kind === "paused";
          if (results.length === 0) done.resolve();
          return r;
        },
      },
      {
        pollIntervalMs: 1,
        pauseBackoffInitialMs: 1,
        deadLetterIntervalMs: -1,
        deadLetter: async () => {
          sweeps++;
          if (paused) sweepsWhilePaused++;
          return 0;
        },
      },
    );
    await done.promise;
    await new Promise((r) => setTimeout(r, 10));
    await handle.stop();
    expect(sweepsWhilePaused).toBe(0);
    expect(sweeps).toBeGreaterThan(0);
  });
});

describe("runSubmitterLoop (health: a failing submitter is visible)", () => {
  it("counts failed and paused cycles in a row, reports stalled from 3, and clears on a normal cycle", async () => {
    const fakeKey = "testAlchemyKey_0123456789abcdefXYZ";
    const steps: Array<() => CycleResult> = [
      () => {
        throw new Error(`HTTP request failed.\n\nStatus: 401\nURL: https://base-sepolia.g.alchemy.com/v2/${fakeKey}`);
      },
      () => ({ kind: "paused", error: { kind: "pause", name: "InsufficientFunds", message: "" } }),
      () => {
        throw new Error(`call to https://base-sepolia.g.alchemy.com/v2/${fakeKey} failed`);
      },
    ];
    const seen: SubmitterHealth[] = [];
    const recovered = deferred();
    let cycle = 0;
    const handle = runSubmitterLoop(
      {
        runCycle: async () => {
          seen.push(getSubmitterHealth());
          const step = steps[cycle++];
          if (step) return step();
          recovered.resolve();
          return { kind: "idle" };
        },
      },
      { pollIntervalMs: 600_000, pauseBackoffInitialMs: 1 },
    );
    await recovered.promise;
    await new Promise((r) => setTimeout(r, 5));
    const after = getSubmitterHealth();
    await handle.stop();

    // Health as seen at the start of cycles 1 to 4: after 0, 1, 2 and 3 failures.
    expect(seen.map((h) => h.consecutiveFailures)).toEqual([0, 1, 2, 3]);
    expect(seen.map((h) => h.stalled)).toEqual([false, false, false, true]);
    expect(seen[1].lastError).toBe("HTTP request failed.");
    expect(seen[2].lastError).toBe("paused: InsufficientFunds");
    expect(seen[3].lastError).toBe("call to https://base-sepolia.g.alchemy.com/v2/[redacted] failed");
    expect(after).toMatchObject({ consecutiveFailures: 0, stalled: false, lastError: null });
  });
});

describe("runSubmitterLoop (health: a rejected RPC key is named)", () => {
  it("sets lastError to the fixed instruction, whether the cycle throws or pauses", async () => {
    const fakeKey = "testAlchemyKey_0123456789abcdefXYZ";
    const rejected = new HttpRequestError({ url: `https://base-sepolia.g.alchemy.com/v2/${fakeKey}`, status: 401 });
    const steps: Array<() => CycleResult> = [
      () => {
        throw rejected; // as from a policy read at the start of a cycle
      },
      () => ({ kind: "paused", error: classifyError(rejected) }), // as from a simulate or broadcast
    ];
    const seen: SubmitterHealth[] = [];
    const done = deferred();
    let cycle = 0;
    const handle = runSubmitterLoop(
      {
        runCycle: async () => {
          seen.push(getSubmitterHealth());
          const step = steps[cycle++];
          if (step) return step();
          done.resolve();
          return { kind: "idle" };
        },
      },
      { pollIntervalMs: 600_000, pauseBackoffInitialMs: 1 },
    );
    await done.promise;
    await handle.stop();

    const expected = "RPC key rejected (HTTP 401); redeploy to restage secrets";
    expect(seen[1].lastError).toBe(expected);
    expect(seen[2].lastError).toBe(expected);
    expect(seen[2].consecutiveFailures).toBe(2);
  });
});

describe("chain gateway (fix 3: DRY_RUN guard)", () => {
  it("sendApplyTags throws in dry-run mode without touching the network", async () => {
    const gateway = await createViemChainGateway(getAddress("0x1111111111111111111111111111111111111111"), {
      chain: baseSepolia,
      transport: http("http://127.0.0.1:9"),
      account: privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"),
      policyAddress: getAddress("0x2222222222222222222222222222222222222222"),
      dryRun: true,
    });
    await expect(gateway.sendApplyTags({} as never)).rejects.toBeInstanceOf(DryRunBroadcastError);
  });
});
