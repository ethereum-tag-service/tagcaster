import { http, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { DryRunBroadcastError, createViemChainGateway } from "../chain.js";
import { runSubmitterLoop } from "../index.js";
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
