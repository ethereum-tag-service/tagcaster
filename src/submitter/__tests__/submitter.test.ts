import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  type Hex,
  encodeErrorResult,
  getAddress,
  hexToString,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loggerMock = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
/** Set forceInvalid to make the v0 validator reject every envelope (it never does for real cast metadata). */
const targetDataControl = vi.hoisted(() => ({ forceInvalid: false }));

vi.mock("../../utils/logger.js", () => ({ getComponentLogger: () => loggerMock }));
vi.mock("../../vendor/channel-api-types/metadataV0.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../vendor/channel-api-types/metadataV0.js")>();
  return {
    ...actual,
    validateTargetMetadataV0Bytes: (targetData: string) =>
      targetDataControl.forceInvalid
        ? { valid: false, errors: ["title exceeds 256 UTF-8 bytes (300)"] }
        : actual.validateTargetMetadataV0Bytes(targetData),
  };
});

import type { TagJob } from "../../stores/TagJobStore.js";
import { DRY_RUN_MOCK_HASH } from "../../utils/constants.js";
import { classifyTargetData } from "../../vendor/channel-api-types/metadataV0.js";
import * as metrics from "../../utils/metrics.js";
import { etsChannelAbi, revertErrorAbi } from "../abi.js";
import type { CastVisibility, CastVisibilityChecker } from "../castVisibility.js";
import { type ChainGateway, PolicyCache, type ReceiptStatus } from "../chain.js";
import { StaticTaggerResolver } from "../resolver.js";
import type { SubmitterStore } from "../store.js";
import {
  DirectSubmitter,
  FOREIGN_OPEN_REQUEST,
  type SubmitterConfig,
  foreignRequestError,
  recheckDelaySeconds,
} from "../submitter.js";
import type { PolicySnapshot, SignedRequest, StoredSignedRequest, TaggerResolution } from "../types.js";

const SIGNER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const CHANNEL = getAddress("0x1111111111111111111111111111111111111111");
const ALICE = getAddress("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
const BOB = getAddress("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
const NOW_MS = 1_900_000_000_000;
const DEADLINE_SECONDS = 600;

// ---------------------------------------------------------------- fakes

class MemoryStore implements SubmitterStore {
  jobs = new Map<string, TagJob>();
  requests = new Map<string, StoredSignedRequest>();

  /** `cast` is what ingest stores for target data; omit it for a row queued before tagcaster-u4g. */
  addJob(id: string, fid: number, tags: string[], cast: { castText?: string; castTimestamp?: number } = {}): void {
    this.jobs.set(id, {
      jobId: id,
      castHash: id,
      fid,
      targetURI: `https://warpcast.com/~/conversations/0x${id}`,
      recordType: "discovery",
      tags,
      tagCount: tags.length,
      ...cast,
      status: "PENDING",
      attemptCount: 0,
      createdAt: new Date(NOW_MS + this.jobs.size).toISOString(),
      updatedAt: new Date(NOW_MS).toISOString(),
    });
  }

  job(id: string): TagJob {
    const j = this.jobs.get(id);
    if (!j) throw new Error(`no job ${id}`);
    return j;
  }

  only(): StoredSignedRequest {
    expect(this.requests.size).toBe(1);
    return [...this.requests.values()][0];
  }

  async claimJobs(limit: number, claimId: string) {
    this.claimCalls++;
    const free = [...this.jobs.values()]
      .filter((j) => j.status === "PENDING" && !j.batchId && (this.notBefore.get(j.jobId) ?? 0) <= clock)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const j of free) Object.assign(j, { batchId: claimId, updatedAt: new Date(clock).toISOString() });
    // The real store measures the age in SQL; here the test clock is the database clock.
    return free.map((j) => ({
      ...j,
      ageSeconds: Math.max(0, (clock - Date.parse(j.createdAt)) / 1000),
      visibilityPassed: this.visibilityPassed.has(j.jobId),
    }));
  }
  /** Jobs with tag_jobs.visibility_passed_at set. */
  visibilityPassed = new Set<string>();
  async markVisibilityPassed(jobIds: string[], claimId: string) {
    let n = 0;
    for (const id of jobIds) {
      const j = this.job(id);
      if (j.status !== "PENDING" || j.batchId !== claimId) continue;
      this.visibilityPassed.add(id);
      n++;
    }
    return n;
  }
  claimCalls = 0;
  /** jobId -> ms before which the job is not claimable (tag_jobs.not_before). */
  notBefore = new Map<string, number>();
  async deferJob(jobId: string, claimId: string, delaySeconds: number) {
    const j = this.job(jobId);
    if (j.status !== "PENDING" || j.batchId !== claimId) return false;
    j.batchId = undefined;
    this.notBefore.set(jobId, clock + delaySeconds * 1000);
    return true;
  }
  async skipJob(jobId: string, claimId: string, reason: string) {
    const j = this.job(jobId);
    if (j.status !== "PENDING" || j.batchId !== claimId) return false;
    Object.assign(j, { status: "SKIPPED", batchId: undefined, lastError: reason });
    return true;
  }
  orphanSweeps = 0;
  async releaseOrphanedClaims(maxAgeSeconds: number) {
    this.orphanSweeps++;
    let n = 0;
    for (const j of this.jobs.values()) {
      const old = Date.parse(j.updatedAt) < clock - maxAgeSeconds * 1000;
      if (j.status === "PENDING" && j.batchId?.startsWith("claim:") && old) {
        j.batchId = undefined;
        n++;
      }
    }
    return n;
  }
  async deadLetterStale() {
    return 0;
  }
  async releaseClaim(claimId: string) {
    let n = 0;
    for (const j of this.jobs.values()) {
      if (j.batchId === claimId && j.status === "PENDING") {
        j.batchId = undefined;
        n++;
      }
    }
    return n;
  }
  async setTagger(jobId: string, tagger: string, authorUsername?: string) {
    Object.assign(this.job(jobId), { tagger, authorUsername });
  }
  async failJob(jobId: string, error: string) {
    Object.assign(this.job(jobId), { status: "FAILED_FINAL", batchId: undefined, lastError: error });
  }
  async saveSignedRequest(sr: SignedRequest, claimId: string) {
    for (const id of sr.jobIds) {
      if (this.job(id).batchId !== claimId) throw new Error("job not under claim");
      this.job(id).batchId = sr.requestHash;
    }
    this.requests.set(sr.requestHash, { ...sr, status: "SIGNED", penalize: false, broadcastCount: 0 });
  }
  async listOpenRequests() {
    return [...this.requests.values()]
      .filter((r) => ["SIGNED", "BROADCAST", "PARKED"].includes(r.status))
      .map((r) => ({ ...r }));
  }
  private held(hash: string) {
    return [...this.jobs.values()].filter(
      (j) => j.batchId === hash && (j.status === "PENDING" || j.status === "SUBMITTED"),
    );
  }
  async markBroadcast(hash: Hex, txHash: Hex) {
    const r = this.requests.get(hash)!;
    Object.assign(r, { status: "BROADCAST", txHash, broadcastCount: r.broadcastCount + 1 });
    for (const j of this.held(hash)) Object.assign(j, { status: "SUBMITTED", txHash });
  }
  async markConfirmed(hash: Hex, txHash: Hex | undefined) {
    const r = this.requests.get(hash)!;
    Object.assign(r, { status: "CONFIRMED", txHash: txHash ?? r.txHash });
    for (const id of r.jobIds) {
      Object.assign(this.job(id), { status: "CONFIRMED", batchId: hash, txHash: txHash ?? this.job(id).txHash });
    }
  }
  async clearTxHash(hash: Hex) {
    this.requests.get(hash)!.txHash = undefined;
  }
  resolveAttempts = new Map<string, number>();
  resolveFailedAt = new Map<string, number>();
  deferrals = 0;
  private bumps = 0;
  /** Claim order is least recently touched first; a bump is strictly later than any claim at `clock`. */
  private bump(jobId: string) {
    this.job(jobId).updatedAt = new Date(clock + ++this.bumps).toISOString();
  }
  async deferResolve(jobId: string) {
    this.deferrals++;
    this.bump(jobId);
  }
  async noteResolveNotFound(jobId: string, error: string, failAfterSeconds: number) {
    this.resolveAttempts.set(jobId, (this.resolveAttempts.get(jobId) ?? 0) + 1);
    const first = this.resolveFailedAt.get(jobId) ?? clock;
    this.resolveFailedAt.set(jobId, first);
    this.bump(jobId);
    const j = this.job(jobId);
    if (first <= clock - failAfterSeconds * 1000) {
      Object.assign(j, { status: "FAILED_FINAL", batchId: undefined, lastError: `failed for 24h: ${error}` });
      return true;
    }
    j.lastError = error;
    return false;
  }
  async park(hash: Hex, error: string, penalize: boolean) {
    Object.assign(this.requests.get(hash)!, { status: "PARKED", lastError: error, penalize });
  }
  async expire(hash: Hex) {
    const r = this.requests.get(hash)!;
    r.status = "EXPIRED";
    for (const j of this.held(hash)) {
      if (r.penalize && r.jobIds.length === 1) {
        Object.assign(j, { status: "FAILED_FINAL", batchId: undefined, txHash: undefined, lastError: r.lastError });
      } else {
        Object.assign(j, {
          status: "PENDING",
          batchId: undefined,
          txHash: undefined,
          attemptCount: j.attemptCount + (r.penalize ? 1 : 0),
        });
      }
    }
  }
  async markDryRun(jobIds: string[]) {
    for (const id of jobIds) Object.assign(this.job(id), { status: "CONFIRMED", txHash: DRY_RUN_MOCK_HASH });
  }
}

function revertError(errorName: string, args: readonly unknown[]): ContractFunctionExecutionError {
  const abi = revertErrorAbi.filter((i) => i.type === "error" && i.name === errorName && i.inputs.length === args.length);
  const data = encodeErrorResult({ abi, errorName, args });
  return new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: etsChannelAbi, data, functionName: "applyTags" }),
    { abi: etsChannelAbi, functionName: "applyTags", args: [] },
  );
}

const badTag = () => revertError("InvalidTagFormat", [1n, 2n, 3n]);

type Step = "ok" | Error;

/** Fake chain: requests land when a broadcast "mines" with status success. */
class FakeChain implements ChainGateway {
  readonly submitterAddress = SIGNER.address;
  policy: PolicySnapshot = {
    policyRevision: 3n,
    maxRecordsPerRequest: 5,
    maxTagsPerRecord: 5,
    maxTagsPerRequest: 20,
    // Fees as deployed on Base Sepolia.
    maxFeePerRequestWei: 10n ** 16n,
    taggingFeeWei: 10n ** 14n,
    targetDataFeeWei: 10n ** 14n,
  };
  consumed = new Map<string, Hex>(); // requestHash -> tx
  blockTimestamp = Math.floor(NOW_MS / 1000);
  simulateSteps: Step[] = [];
  sendSteps: Step[] = [];
  /** Next receipt outcomes; "success" consumes the request. */
  receiptSteps: Array<ReceiptStatus | "timeout" | Error> = [];
  txs = new Map<Hex, { requestHash: Hex; state: ReceiptStatus | "pending" }>();
  sent: Array<{ requestHash: Hex; signature: Hex; txHash: Hex }> = [];
  policyReads = 0;

  async readPolicy() {
    this.policyReads++;
    return this.policy;
  }
  blockNumber = 1000n;
  /** Simulates a lagging fallback node: unpinned consumed reads return false. */
  laggingUnpinnedReads = false;
  calls: string[] = [];
  async isRequestHashConsumed(_ch: Hex, hash: Hex, blockNumber?: bigint) {
    this.calls.push(`consumed@${blockNumber ?? "latest"}`);
    if (this.laggingUnpinnedReads && blockNumber === undefined) return false;
    return this.consumed.has(hash);
  }
  async findRequestAuthorizedTx(_ch: Hex, hash: Hex) {
    return this.consumed.get(hash);
  }
  async latestBlock() {
    this.calls.push("latestBlock");
    return { number: this.blockNumber, timestamp: this.blockTimestamp };
  }
  async simulateApplyTags(sr: SignedRequest) {
    if (this.consumed.has(sr.requestHash)) throw revertError("RequestHashAlreadyConsumed", [CHANNEL, sr.requestHash]);
    const step = this.simulateSteps.shift() ?? "ok";
    if (step !== "ok") throw step;
  }
  async sendApplyTags(sr: SignedRequest) {
    const step = this.sendSteps.shift() ?? "ok";
    const txHash = `0x${(this.sent.length + 1).toString(16).padStart(64, "0")}` as Hex;
    this.sent.push({ requestHash: sr.requestHash, signature: sr.signature, txHash });
    if (step !== "ok") throw step;
    this.txs.set(txHash, { requestHash: sr.requestHash, state: "pending" });
    return txHash;
  }
  /** Mine a pending tx. */
  mine(txHash: Hex, status: ReceiptStatus) {
    const tx = this.txs.get(txHash)!;
    tx.state = status;
    if (status === "success") this.consumed.set(tx.requestHash, txHash);
  }
  async waitForReceipt(txHash: Hex) {
    const step = this.receiptSteps.shift() ?? "success";
    if (step instanceof Error) throw step;
    if (step === "timeout") return undefined;
    this.mine(txHash, step);
    return step;
  }
  async getTxState(txHash: Hex) {
    return this.txs.get(txHash)?.state;
  }
  /** Replay outcomes for reverted txs: "ok" = replay did not revert (inconclusive). */
  replaySteps: Step[] = [];
  replays = 0;
  async replayTx() {
    this.replays++;
    const step = this.replaySteps.shift() ?? "ok";
    if (step !== "ok") throw step;
  }
}

class MapResolver extends StaticTaggerResolver {
  override async resolve(fid: number): Promise<TaggerResolution> {
    if (fid === 99) return { status: "unavailable", error: "neynar down" };
    return super.resolve(fid);
  }
}

// ---------------------------------------------------------------- setup

let store: MemoryStore;
let chain: FakeChain;
let submitter: DirectSubmitter;
let clock: number;
/** fid -> username the resolver returns. Empty by default: the author has no username. */
const usernames: Record<number, string> = {};

function makeSubmitter(overrides: Partial<SubmitterConfig> = {}, castVisibility?: CastVisibilityChecker) {
  let n = 0;
  return new DirectSubmitter(
    {
      channel: CHANNEL,
      chainId: 84532,
      maxTotalFeeWei: 10n ** 15n,
      deadlineSeconds: DEADLINE_SECONDS,
      claimLimit: 20,
      receiptTimeoutMs: 1000,
      claimTimeoutSeconds: 600,
      resolveFailAfterSeconds: 86_400,
      dryRun: false,
      ...overrides,
    },
    {
      store,
      chain,
      policy: new PolicyCache(() => chain.readPolicy(), 60_000, () => clock),
      resolver: new MapResolver({ 1: ALICE, 2: BOB, 3: SIGNER.address }, usernames),
      castVisibility,
      signer: { address: SIGNER.address, sign: (td) => SIGNER.signTypedData(td) },
      now: () => clock,
      newClaimId: () => `claim:${++n}`,
    },
  );
}

beforeEach(() => {
  store = new MemoryStore();
  chain = new FakeChain();
  clock = NOW_MS;
  for (const fid of Object.keys(usernames)) delete usernames[Number(fid)];
  targetDataControl.forceInvalid = false;
  loggerMock.warn.mockClear();
  loggerMock.info.mockClear();
  loggerMock.debug.mockClear();
  submitter = makeSubmitter();
});

/** Push chain time past the signed deadline. */
function passDeadline() {
  chain.blockTimestamp = Math.floor(NOW_MS / 1000) + DEADLINE_SECONDS + 1;
}

// ---------------------------------------------------------------- tests

describe("happy path", () => {
  it("resolves taggers, signs one request per tagger, broadcasts, confirms by receipt", async () => {
    store.addJob("c1", 1, ["#a"]);
    store.addJob("c2", 2, ["#b"]);
    store.addJob("c3", 1, ["#c"]);

    expect(await submitter.runCycle()).toEqual({ kind: "progress" });

    expect(chain.sent).toHaveLength(2);
    expect([...store.requests.values()].map((r) => [r.tagger, r.jobIds, r.status])).toEqual([
      [ALICE, ["c1", "c3"], "CONFIRMED"],
      [BOB, ["c2"], "CONFIRMED"],
    ]);
    for (const id of ["c1", "c2", "c3"]) expect(store.job(id).status).toBe("CONFIRMED");
    expect(store.job("c1").tagger).toBe(ALICE);
    expect(await submitter.runCycle()).toEqual({ kind: "idle" });
  });

  it("keeps the first maxTagsPerRecord tags", async () => {
    chain.policy = { ...chain.policy, maxTagsPerRecord: 2 };
    store.addJob("c1", 1, ["#a", "#b", "#c"]);
    await submitter.runCycle();
    expect(store.only().payload.inputs[0].tagStrings).toEqual(["#a", "#b"]);
  });

  it("persists the signed request before broadcasting", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("socket hang up")];
    await expect(submitter.runCycle()).rejects.toThrow("socket hang up");
    const sr = store.only();
    expect(sr.status).toBe("SIGNED");
    expect(store.job("c1")).toMatchObject({ status: "PENDING", batchId: sr.requestHash });
  });
});

describe("idempotency", () => {
  it("ambiguous send failure -> rebroadcasts the same signed bytes", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();

    expect(await submitter.runCycle()).toEqual({ kind: "progress" });
    expect(chain.sent).toHaveLength(2);
    expect(chain.sent[1].requestHash).toBe(chain.sent[0].requestHash);
    expect(chain.sent[1].signature).toBe(chain.sent[0].signature);
    expect(store.only().status).toBe("CONFIRMED");
    expect(store.job("c1").status).toBe("CONFIRMED");
  });

  it("lost receipt for a tx that landed -> consumed check confirms, no rebroadcast", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = [new Error("receipt RPC failed")];
    await expect(submitter.runCycle()).rejects.toThrow("receipt RPC failed");
    // The tx did land; the receipt was lost.
    chain.mine(chain.sent[0].txHash, "success");

    await submitter.runCycle();
    expect(chain.sent).toHaveLength(1);
    expect(store.only()).toMatchObject({ status: "CONFIRMED", txHash: chain.sent[0].txHash });
  });

  it("tx dropped from mempool but landed via another broadcast -> RequestAuthorized tx confirms", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    // Our "failed" send actually propagated and landed in a tx we never recorded.
    const landedTx = `0x${"77".repeat(32)}` as Hex;
    chain.consumed.set(chain.sent[0].requestHash, landedTx);

    await submitter.runCycle();
    expect(chain.sent).toHaveLength(1);
    expect(store.only()).toMatchObject({ status: "CONFIRMED", txHash: landedTx });
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", txHash: landedTx });
  });

  it("RequestHashAlreadyConsumed revert -> confirmed from the RequestAuthorized log", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    const hash = chain.sent[0].requestHash;
    const landedTx = `0x${"88".repeat(32)}` as Hex;
    // Race: the request lands after our consumed check, so the simulation reverts.
    chain.simulateSteps = [revertError("RequestHashAlreadyConsumed", [CHANNEL, hash])];
    chain.findRequestAuthorizedTx = async () => landedTx;

    expect(await submitter.drive(store.only())).toEqual({ kind: "confirmed", txHash: landedTx });
    expect(chain.sent).toHaveLength(1);
    expect(store.job("c1").status).toBe("CONFIRMED");
  });

  it("consumed but the log lookup fails -> still confirmed with the last known tx", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = [new Error("receipt RPC failed")];
    await expect(submitter.runCycle()).rejects.toThrow();
    chain.mine(chain.sent[0].txHash, "reverted"); // receipt says reverted (our tx lost a race) ...
    chain.consumed.set(chain.sent[0].requestHash, chain.sent[0].txHash); // ... but the hash is consumed
    chain.findRequestAuthorizedTx = async () => {
      throw new Error("eth_getLogs is limited to a 200 range");
    };
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "CONFIRMED", txHash: chain.sent[0].txHash });
    expect(chain.sent).toHaveLength(1);
  });

  it("tx still pending in mempool -> waits, never sends a second tx", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["timeout"];
    expect(await submitter.runCycle()).toEqual({ kind: "in-flight" });
    expect(await submitter.runCycle()).toEqual({ kind: "in-flight" });
    expect(chain.sent).toHaveLength(1);
    chain.mine(chain.sent[0].txHash, "success");
    await submitter.runCycle();
    expect(store.only().status).toBe("CONFIRMED");
  });

  it("one tx in flight blocks new requests in the same cycle", async () => {
    store.addJob("c1", 1, ["#a"]);
    store.addJob("c2", 2, ["#b"]);
    chain.receiptSteps = ["timeout"];
    expect(await submitter.runCycle()).toEqual({ kind: "in-flight" });
    expect(chain.sent).toHaveLength(1);
  });

  it("expired and not consumed -> jobs re-batched into a new request", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    const first = store.only().requestHash;

    passDeadline();
    clock = NOW_MS + (DEADLINE_SECONDS + 1) * 1000;
    await submitter.runCycle();

    expect(store.requests.get(first)?.status).toBe("EXPIRED");
    const second = [...store.requests.values()].find((r) => r.requestHash !== first);
    expect(second?.status).toBe("CONFIRMED");
    expect(second?.jobIds).toEqual(["c1"]);
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", attemptCount: 0 });
  });

  it("expired but consumed -> confirmed, not re-batched", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    chain.consumed.set(store.only().requestHash, `0x${"99".repeat(32)}`);
    passDeadline();

    await submitter.runCycle();
    expect(store.only().status).toBe("CONFIRMED");
    expect(chain.sent).toHaveLength(1);
  });

});

describe("fix 6: a reverted receipt with a content reason parks with a penalty, no rebroadcast loop", () => {
  beforeEach(() => {
    chain.replaySteps = [badTag(), badTag()];
  });

  it("lone job: reverted receipt -> PARKED(penalize) -> no rebroadcast -> FAILED_FINAL at the deadline", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["reverted"];
    const result = await submitter.runCycle();
    expect(result.kind).toBe("progress");
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: true, txHash: undefined });
    expect(store.only().lastError).toMatch(/InvalidTagFormat: tx 0x[0-9a-f]+ reverted/);

    await submitter.runCycle(); // still before the deadline
    expect(chain.sent).toHaveLength(1);

    passDeadline();
    await submitter.runCycle();
    expect(chain.sent).toHaveLength(1);
    expect(store.job("c1").status).toBe("FAILED_FINAL");
  });

  it("multi-record: reverted receipt -> jobs retry alone after the deadline", async () => {
    store.addJob("c1", 1, ["#a"]);
    store.addJob("c2", 1, ["#b"]);
    chain.receiptSteps = ["reverted"];
    await submitter.runCycle();
    passDeadline();
    clock = NOW_MS + (DEADLINE_SECONDS + 1) * 1000;
    await submitter.runCycle();
    const solo = [...store.requests.values()].filter((r) => r.jobIds.length === 1);
    expect(solo.map((r) => r.jobIds[0]).sort()).toEqual(["c1", "c2"]);
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", attemptCount: 1 });
  });

  it("a recorded tx that reverted (after restart) parks the same way", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["timeout"];
    await submitter.runCycle();
    chain.mine(chain.sent[0].txHash, "reverted");
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: true });
    expect(chain.sent).toHaveLength(1);
  });

  it("reverted receipt but the hash is consumed (another tx won) -> CONFIRMED", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["reverted"];
    const winner = `0x${"55".repeat(32)}` as Hex;
    const original = chain.waitForReceipt.bind(chain);
    chain.waitForReceipt = async (txHash) => {
      const status = await original(txHash);
      chain.consumed.set(chain.sent[0].requestHash, winner);
      return status;
    };
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "CONFIRMED", txHash: winner });
    expect(chain.replays).toBe(0); // consumed is checked before any replay
  });
});

describe("round 2 A: a reverted receipt is handled by its decoded reason", () => {
  for (const [name, args] of [
    ["InsufficientFunds", [10n, 1n]],
    ["SpendCapExceeded", [CHANNEL, 1n, 2n, 3n, 4n]],
  ] as const) {
    it(`${name} (simulate/mine race) -> pause, jobs kept, rebroadcast once cleared`, async () => {
      store.addJob("c1", 1, ["#a"]);
      chain.receiptSteps = ["reverted"];
      chain.replaySteps = [revertError(name, args)];
      expect(await submitter.runCycle()).toMatchObject({ kind: "paused", error: { name } });
      expect(store.only()).toMatchObject({ status: "BROADCAST", penalize: false, txHash: undefined });
      expect(store.job("c1").status).not.toBe("FAILED_FINAL");

      // Funds restored: the same signed request is rebroadcast and lands.
      expect(await submitter.runCycle()).toEqual({ kind: "progress" });
      expect(chain.sent.map((s) => s.requestHash)).toEqual([store.only().requestHash, store.only().requestHash]);
      expect(store.job("c1").status).toBe("CONFIRMED");
    });
  }

  it("StalePolicyRevision -> parked without penalty, policy refreshed", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["reverted"];
    chain.replaySteps = [revertError("StalePolicyRevision", [CHANNEL, 3n, 4n])];
    const reads = chain.policyReads;
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: false });
    passDeadline();
    clock = NOW_MS + (DEADLINE_SECONDS + 1) * 1000;
    await submitter.runCycle();
    expect(chain.policyReads).toBeGreaterThan(reads);
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", attemptCount: 0 });
  });

  it("RequestExpired (tx sat past the deadline) -> expired via liveness, jobs re-batched without penalty", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["reverted"];
    chain.replaySteps = [revertError("RequestExpired", [1n, 2n])];
    const original = chain.waitForReceipt.bind(chain);
    chain.waitForReceipt = async (txHash) => {
      const status = await original(txHash);
      passDeadline();
      return status;
    };
    await submitter.runCycle();
    const first = [...store.requests.values()][0];
    expect(first.status).toBe("EXPIRED");
    expect(store.job("c1")).toMatchObject({ attemptCount: 0 });
    expect(store.job("c1").status).not.toBe("FAILED_FINAL");
  });

  it("content revert -> penalized", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["reverted"];
    chain.replaySteps = [badTag()];
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: true });
  });

  it("replay RPC failure -> parked without penalty (jobs re-batched, never failed)", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["reverted"];
    chain.replaySteps = [new Error("eth_call: upstream timeout")];
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: false });
    expect(store.only().lastError).toMatch(/ReceiptRevertedUndecoded.*replay failed/);
    passDeadline();
    await submitter.runCycle();
    expect(store.job("c1")).toMatchObject({ attemptCount: 0 });
    expect(store.job("c1").status).not.toBe("FAILED_FINAL");
  });

  it("replay does not revert (inconclusive) -> parked without penalty", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["reverted"];
    chain.replaySteps = ["ok"];
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: false });
    expect(store.only().lastError).toMatch(/did not revert/);
  });
});

describe("round 3: resolution outages pause; only definitive no-address counts, time-based", () => {
  it("(a) a 30-cycle outage (all unavailable) pauses and leaves every job PENDING, attempts unchanged", async () => {
    for (const id of ["o1", "o2", "o3"]) store.addJob(id, 99, ["#a"]);
    for (let i = 0; i < 30; i++) {
      expect(await submitter.runCycle()).toMatchObject({
        kind: "paused",
        error: { kind: "pause", name: "TaggerResolutionUnavailable" },
      });
      clock += 1000;
    }
    for (const id of ["o1", "o2", "o3"]) {
      expect(store.job(id)).toMatchObject({ status: "PENDING", batchId: undefined });
      expect(store.resolveAttempts.get(id) ?? 0).toBe(0);
    }
    expect(chain.sent).toHaveLength(0);
  });

  it("(b) a missing NEYNAR_API_KEY never fails jobs", async () => {
    const { NeynarTaggerResolver } = await import("../resolver.js");
    submitter = new DirectSubmitter(
      {
        channel: CHANNEL,
        chainId: 84532,
        maxTotalFeeWei: 10n ** 15n,
        deadlineSeconds: DEADLINE_SECONDS,
        claimLimit: 20,
        receiptTimeoutMs: 1000,
        claimTimeoutSeconds: 600,
        resolveFailAfterSeconds: 86_400,
        dryRun: false,
      },
      {
        store,
        chain,
        policy: new PolicyCache(() => chain.readPolicy(), 60_000, () => clock),
        resolver: new NeynarTaggerResolver(undefined),
        signer: { address: SIGNER.address, sign: (td) => SIGNER.signTypedData(td) },
        now: () => clock,
        newClaimId: () => `claim:${clock}`,
      },
    );
    store.addJob("k1", 1, ["#a"]);
    store.addJob("k2", 2, ["#b"]);
    for (let i = 0; i < 5; i++) {
      expect((await submitter.runCycle()).kind).toBe("paused");
      clock += 2 * 86_400_000; // even across days
    }
    for (const id of ["k1", "k2"]) {
      expect(store.job(id).status).toBe("PENDING");
      expect(store.resolveAttempts.get(id) ?? 0).toBe(0);
    }
  });

  it("(c) a definitive no-address result fails the job only once its first such result is 24h old", async () => {
    store.addJob("noaddr", 7, ["#a"]);
    await submitter.runCycle();
    expect(store.job("noaddr").status).toBe("PENDING");
    for (let i = 0; i < 30; i++) {
      clock += 1000;
      await submitter.runCycle();
    }
    expect(store.job("noaddr").status).toBe("PENDING"); // 31 results in 30 s: still waiting
    expect(store.resolveAttempts.get("noaddr")).toBe(31);

    clock = NOW_MS + 86_400_000 - 1;
    await submitter.runCycle();
    expect(store.job("noaddr").status).toBe("PENDING");
    clock = NOW_MS + 86_400_000;
    await submitter.runCycle();
    expect(store.job("noaddr").status).toBe("FAILED_FINAL");
  });

  it("(d) a mixed cycle confirms the resolvable job and does not penalize the unavailable one", async () => {
    store.addJob("ok", 1, ["#a"]);
    store.addJob("down", 99, ["#b"]);
    expect((await submitter.runCycle()).kind).toBe("progress");
    expect(store.job("ok").status).toBe("CONFIRMED");
    expect(store.job("down")).toMatchObject({ status: "PENDING", batchId: undefined });
    expect(store.resolveAttempts.get("down") ?? 0).toBe(0);
    expect(store.deferrals).toBe(1);
  });

  it("an unavailable job goes behind the others instead of blocking the queue head", async () => {
    store.addJob("stuck", 99, ["#a"]); // oldest: would be claimed first
    submitter = makeSubmitter({ claimLimit: 1 });
    await submitter.runCycle(); // claims "stuck": unavailable, paused, bumped back
    store.addJob("fresh", 1, ["#b"]);
    clock += 1000;
    await submitter.runCycle(); // claims "fresh", not "stuck"
    expect(store.job("fresh").status).toBe("CONFIRMED");
    expect(store.job("stuck").status).toBe("PENDING");
  });
});

describe("cutover guard: open requests for another channel or request version (tagcaster-qg3)", () => {
  const OLD_CHANNEL = getAddress("0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322");

  it("signs requestVersion 2 with the signer as requestSigner", async () => {
    store.addJob("c1", 1, ["#a"]);
    await submitter.runCycle();
    expect(store.only().request).toMatchObject({ requestVersion: 2, requestSigner: SIGNER.address });
  });

  it("an open request on another channel pauses the submitter; nothing is read, sent or released", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(makeSubmitter({ channel: OLD_CHANNEL }).runCycle()).rejects.toThrow("timeout");
    const open = store.only();
    expect(open).toMatchObject({ channel: OLD_CHANNEL, status: "SIGNED" });
    store.addJob("c2", 2, ["#b"]);
    chain.calls = [];

    const result = await submitter.runCycle();

    expect(result).toMatchObject({ kind: "paused", error: { kind: "pause", name: FOREIGN_OPEN_REQUEST } });
    expect(chain.sent).toHaveLength(1);
    expect(chain.calls).toEqual([]);
    expect(store.only()).toMatchObject({ requestHash: open.requestHash, status: "SIGNED" });
    expect(store.job("c1")).toMatchObject({ status: "PENDING", batchId: open.requestHash });
    expect(store.job("c2").status).toBe("PENDING");
  });

  it("an open request of request version 1 on this channel pauses the submitter", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow("timeout");
    const open = store.only();
    store.requests.set(open.requestHash, { ...open, request: { ...open.request, requestVersion: 1 } as never });

    const result = await submitter.runCycle();

    expect(result).toMatchObject({ kind: "paused", error: { name: FOREIGN_OPEN_REQUEST } });
    expect(chain.sent).toHaveLength(1);
  });

  it("foreignRequestError accepts this channel in any letter case at version 2", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow("timeout");
    const open = store.only();
    expect(foreignRequestError(open, CHANNEL.toLowerCase() as Hex)).toBeUndefined();
    expect(foreignRequestError(open, OLD_CHANNEL)?.message).toContain(OLD_CHANNEL);
  });
});

describe("fix 4: block first, then consumed pinned at that block", () => {
  it("reads latestBlock before consumed and pins the consumed read to it", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    chain.calls = [];
    chain.blockNumber = 2000n;
    await submitter.runCycle();
    expect(chain.calls.slice(0, 2)).toEqual(["latestBlock", "consumed@2000"]);
    expect(chain.calls).not.toContain("consumed@latest");
  });

  it("a lagging unpinned read cannot re-batch a request that landed", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    chain.consumed.set(store.only().requestHash, `0x${"66".repeat(32)}`);
    chain.laggingUnpinnedReads = true;
    passDeadline();
    await submitter.runCycle();
    expect(store.only().status).toBe("CONFIRMED");
    expect(store.requests.size).toBe(1);
  });

  it("PARKED branch uses the same pinned order", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.simulateSteps = [badTag()];
    await submitter.runCycle();
    chain.calls = [];
    passDeadline();
    await submitter.runCycle();
    expect(chain.calls.slice(0, 2)).toEqual(["latestBlock", `consumed@${chain.blockNumber}`]);
  });

  it("RequestExpired from simulation expires only when the pinned read says dead", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.simulateSteps = [revertError("RequestExpired", [1n, 2n])];
    // The node's latest block is still before the deadline: wait, do not expire.
    await submitter.runCycle();
    expect(store.only().status).toBe("SIGNED");
    expect(store.job("c1")).toMatchObject({ status: "PENDING", batchId: store.only().requestHash });
    expect(chain.sent).toHaveLength(0);
  });
});

describe("fix 1: orphaned claims", () => {
  it("releases claims older than the timeout on the first cycle, then periodically", async () => {
    store.addJob("orphan", 1, ["#a"]);
    // A claim left by a killed cycle 20 minutes ago.
    Object.assign(store.job("orphan"), {
      batchId: "claim:dead",
      updatedAt: new Date(clock - 20 * 60_000).toISOString(),
    });
    await submitter.runCycle();
    expect(store.orphanSweeps).toBe(1);
    expect(store.job("orphan").status).toBe("CONFIRMED");

    await submitter.runCycle();
    expect(store.orphanSweeps).toBe(1); // not every cycle
    clock += 601_000;
    await submitter.runCycle();
    expect(store.orphanSweeps).toBe(2);
  });

  it("does not release a fresh claim", async () => {
    store.addJob("live", 1, ["#a"]);
    Object.assign(store.job("live"), { batchId: "claim:other", updatedAt: new Date(clock).toISOString() });
    await submitter.runCycle();
    expect(store.job("live")).toMatchObject({ status: "PENDING", batchId: "claim:other" });
  });
});

describe("fix 2: markConfirmed confirms every job of the request", () => {
  it("a job dead-lettered while its request was open is CONFIRMED when the request lands", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["timeout"];
    await submitter.runCycle();
    // A legacy rule wrongly failed it.
    Object.assign(store.job("c1"), { status: "FAILED_FINAL", lastError: "Dead-lettered" });
    chain.mine(chain.sent[0].txHash, "success");
    await submitter.runCycle();
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", txHash: chain.sent[0].txHash });
  });
});

describe("fix 3: DRY_RUN never drives open requests", () => {
  it("leaves an open (real) signed request untouched", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    const sentBefore = chain.sent.length;

    submitter = makeSubmitter({ dryRun: true });
    await submitter.runCycle();
    expect(chain.sent).toHaveLength(sentBefore);
    expect(store.only().status).toBe("SIGNED");
  });
});

describe("pause, never drop", () => {
  for (const [name, args] of [
    ["InsufficientFunds", [10n, 1n]],
    ["ApiDisabled", [CHANNEL]],
    ["FundingModeDisabled", [CHANNEL, 2]],
    ["SignerNotAuthorized", [SIGNER.address]],
    ["SignerExpired", [SIGNER.address, 1n, 2n]],
    ["SpendCapExceeded", [CHANNEL, 1n, 2n, 3n, 4n]],
  ] as const) {
    it(`${name} pauses; jobs stay PENDING; resumes when cleared`, async () => {
      store.addJob("c1", 1, ["#a"]);
      chain.simulateSteps = [revertError(name, args)];
      const result = await submitter.runCycle();
      expect(result).toMatchObject({ kind: "paused", error: { kind: "pause", name } });
      expect(chain.sent).toHaveLength(0);
      expect(store.job("c1").status).toBe("PENDING");
      expect(store.only().status).toBe("SIGNED");

      expect(await submitter.runCycle()).toEqual({ kind: "progress" });
      expect(store.job("c1").status).toBe("CONFIRMED");
    });
  }

  it("a pause stops new requests from being created", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.simulateSteps = [revertError("InsufficientFunds", [10n, 1n])];
    await submitter.runCycle();
    store.addJob("c2", 2, ["#b"]);
    chain.simulateSteps = [revertError("InsufficientFunds", [10n, 1n])];
    await submitter.runCycle();
    expect(store.requests.size).toBe(1);
    expect(store.job("c2").batchId).toBeUndefined();
  });
});

describe("policy refresh", () => {
  it("StalePolicyRevision refreshes the cache and parks; re-batched at the new revision after the deadline", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.simulateSteps = [revertError("StalePolicyRevision", [CHANNEL, 3n, 4n])];
    const readsBefore = chain.policyReads;
    await submitter.runCycle();
    const first = store.only();
    expect(first).toMatchObject({ status: "PARKED", penalize: false });
    expect(first.request.policyRevision).toBe("3");

    chain.policy = { ...chain.policy, policyRevision: 4n };
    passDeadline();
    clock = NOW_MS + (DEADLINE_SECONDS + 1) * 1000;
    await submitter.runCycle();

    expect(chain.policyReads).toBeGreaterThan(readsBefore);
    const second = [...store.requests.values()].find((r) => r.requestHash !== first.requestHash);
    expect(second?.request.policyRevision).toBe("4");
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", attemptCount: 0 });
  });
});

describe("request-specific errors", () => {
  it("a lone job fails once its request is dead", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.simulateSteps = [badTag()];
    await submitter.runCycle();
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: true });
    expect(store.job("c1").status).toBe("PENDING");

    passDeadline();
    await submitter.runCycle();
    expect(store.job("c1").status).toBe("FAILED_FINAL");
    expect(store.job("c1").lastError).toMatch(/InvalidTagFormat/);
  });

  it("jobs from a multi-record request retry alone; only the culprit fails", async () => {
    store.addJob("c1", 1, ["#good"]);
    store.addJob("c2", 1, ["#bad"]);
    chain.simulateSteps = [badTag()];
    await submitter.runCycle();
    expect(store.only().jobIds).toEqual(["c1", "c2"]);

    passDeadline();
    clock = NOW_MS + (DEADLINE_SECONDS + 1) * 1000;
    // Retry round: c1 lands, c2 reverts again.
    chain.simulateSteps = ["ok", badTag()];
    await submitter.runCycle();
    expect(store.job("c1").status).toBe("CONFIRMED");
    expect(store.job("c2")).toMatchObject({ status: "PENDING", attemptCount: 1 });

    chain.blockTimestamp += DEADLINE_SECONDS + 1;
    await submitter.runCycle();
    expect(store.job("c2").status).toBe("FAILED_FINAL");
  });

  const overGasBudget = () => revertError("RequestOverGasBudget", [15_468_000n, 12_582_912n]);

  it("RequestOverGasBudget on a multi-record request does not pause; its records retry alone and land", async () => {
    store.addJob("c1", 1, ["#a", "#b", "#c"]);
    store.addJob("c2", 1, ["#d", "#e", "#f"]);
    chain.simulateSteps = [overGasBudget()];
    const outcome = await submitter.runCycle();
    expect(outcome.kind).not.toBe("paused");
    expect(store.only()).toMatchObject({ jobIds: ["c1", "c2"], status: "PARKED", penalize: true });
    expect(chain.sent).toHaveLength(0);

    passDeadline();
    clock = NOW_MS + (DEADLINE_SECONDS + 1) * 1000;
    await submitter.runCycle();
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", attemptCount: 1 });
    expect(store.job("c2")).toMatchObject({ status: "CONFIRMED", attemptCount: 1 });
    const alone = [...store.requests.values()].filter((r) => r.status === "CONFIRMED");
    expect(alone.map((r) => r.jobIds)).toEqual([["c1"], ["c2"]]);
  });

  it("RequestOverGasBudget on a lone record fails that job as a content error", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.simulateSteps = [overGasBudget()];
    const outcome = await submitter.runCycle();
    expect(outcome.kind).not.toBe("paused");
    expect(store.only()).toMatchObject({ status: "PARKED", penalize: true });

    passDeadline();
    await submitter.runCycle();
    expect(store.job("c1")).toMatchObject({ status: "FAILED_FINAL" });
    expect(store.job("c1").lastError).toMatch(/RequestOverGasBudget/);
  });
});

describe("tagger resolution", () => {
  it("fails jobs whose tagger is the signer; no-address and unavailable jobs wait", async () => {
    store.addJob("missing", 7, ["#a"]);
    store.addJob("self", 3, ["#a"]);
    store.addJob("down", 99, ["#a"]);
    await submitter.runCycle();
    expect(store.job("missing")).toMatchObject({ status: "PENDING", batchId: undefined });
    expect(store.job("self").status).toBe("FAILED_FINAL");
    expect(store.job("down")).toMatchObject({ status: "PENDING", batchId: undefined });
    expect(chain.sent).toHaveLength(0);
  });
});

describe("dry run", () => {
  it("signs and simulates but never broadcasts or persists requests", async () => {
    submitter = makeSubmitter({ dryRun: true });
    store.addJob("c1", 1, ["#a"]);
    await submitter.runCycle();
    expect(chain.sent).toHaveLength(0);
    expect(store.requests.size).toBe(0);
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", txHash: DRY_RUN_MOCK_HASH });
  });
});

describe("target data (tagcaster-u4g)", () => {
  // 2026-12-01T12:34:56Z
  const CAST_TIME = 1_796_128_496;
  const SECRET_TEXT = "zebra-quartz-text #a";
  const decode = (input: { targetData: string }) => JSON.parse(hexToString(input.targetData as Hex));
  /** Everything the submitter logged, as one string. */
  const logged = () =>
    JSON.stringify([loggerMock.info, loggerMock.warn, loggerMock.error, loggerMock.debug].flatMap((fn) => fn.mock.calls));

  it("a new record carries v0 target data: title, publishedAt, contentType, semanticType", async () => {
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a"], { castText: "gm frens #a", castTimestamp: CAST_TIME });
    await submitter.runCycle();

    const [input] = store.only().payload.inputs;
    expect(input.targetDataVersion).toBe(1);
    expect(decode(input)).toEqual({
      title: "@alice: gm frens #a",
      publishedAt: "2026-12-01T12:34:56Z",
      contentType: "application/vnd.farcaster.cast",
      semanticType: "https://schema.org/SocialMediaPosting",
    });
    expect(classifyTargetData(input.targetDataVersion, input.targetData)).toEqual({ classification: "valid" });
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", tagger: ALICE, authorUsername: "alice" });
  });

  it("one request mixes inputs with target data and a fallback title; an author without a username gets the empty envelope", async () => {
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a"], { castText: "gm frens #a", castTimestamp: CAST_TIME });
    store.addJob("old", 1, ["#b"]); // queued before tagcaster-u4g: no text, no timestamp
    store.addJob("anon", 2, ["#c"], { castText: SECRET_TEXT, castTimestamp: CAST_TIME }); // fid 2 has no username
    await submitter.runCycle();

    const requests = [...store.requests.values()];
    const alice = requests.find((r) => r.tagger === ALICE)!;
    const bob = requests.find((r) => r.tagger === BOB)!;
    expect(alice.jobIds).toEqual(["c1", "old"]);
    expect(decode(alice.payload.inputs[0]).title).toBe("@alice: gm frens #a");
    // Queued before migration 0004: title-only fallback, semanticType still present.
    expect(decode(alice.payload.inputs[1])).toEqual({
      title: "Cast by @alice",
      contentType: "application/vnd.farcaster.cast",
      semanticType: "https://schema.org/SocialMediaPosting",
    });
    // No username: no bytes, so no semanticType.
    expect(bob.payload.inputs[0]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });
    for (const id of ["c1", "old", "anon"]) expect(store.job(id).status).toBe("CONFIRMED");

    expect(loggerMock.info).toHaveBeenCalledWith(
      { jobId: "anon", fid: 2 },
      "No username for cast author; record submitted with empty target data",
    );
    expect(logged()).not.toContain("zebra-quartz");
  });

  it("a job whose tagger was resolved before tagcaster-u4g has no username: empty envelope, no new lookup", async () => {
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a"], { castText: "gm #a", castTimestamp: CAST_TIME });
    store.job("c1").tagger = ALICE; // resolved earlier; author_username is NULL
    await submitter.runCycle();
    expect(store.only().payload.inputs[0]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });
    expect(store.job("c1").status).toBe("CONFIRMED");
    expect(store.job("c1").authorUsername).toBeUndefined();
  });

  it("a rename between broadcasts does not change the signed request: the same bytes are rebroadcast", async () => {
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a"], { castText: "gm frens #a", castTimestamp: CAST_TIME });
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    const signed = structuredClone(store.only());

    usernames[1] = "alice-renamed";
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });

    expect(chain.sent).toHaveLength(2);
    expect(chain.sent[1].requestHash).toBe(chain.sent[0].requestHash);
    expect(chain.sent[1].signature).toBe(chain.sent[0].signature);
    const after = store.only();
    expect(after.payload).toEqual(signed.payload);
    expect(after.request).toEqual(signed.request);
    expect(decode(after.payload.inputs[0]).title).toBe("@alice: gm frens #a");
    expect(after.status).toBe("CONFIRMED");
  });

  it("a re-batched job keeps the username stored with its tagger", async () => {
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a"], { castText: "gm frens #a", castTimestamp: CAST_TIME });
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    const first = store.only();

    // The request dies unconsumed; the author renames; the job is signed again.
    usernames[1] = "alice-renamed";
    passDeadline();
    clock = NOW_MS + (DEADLINE_SECONDS + 1) * 1000;
    await submitter.runCycle();

    const second = [...store.requests.values()].find((r) => r.requestHash !== first.requestHash)!;
    expect(store.requests.get(first.requestHash)!.status).toBe("EXPIRED");
    expect(second.clientRequestId).toBe(first.clientRequestId);
    expect(second.payload.inputs).toEqual(first.payload.inputs);
    expect(decode(second.payload.inputs[0]).title).toBe("@alice: gm frens #a");
  });

  it("metadata the validator rejects falls back to the empty envelope and warns without the cast text", async () => {
    usernames[1] = "alice";
    targetDataControl.forceInvalid = true;
    store.addJob("c1", 1, ["#a"], { castText: SECRET_TEXT, castTimestamp: CAST_TIME });
    await submitter.runCycle();

    expect(store.only().payload.inputs[0]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });
    expect(store.job("c1").status).toBe("CONFIRMED");
    expect(loggerMock.warn).toHaveBeenCalledWith(
      { jobId: "c1", fid: 1, errors: ["title exceeds 256 UTF-8 bytes (300)"] },
      "Target data failed v0 validation; record submitted with empty target data",
    );
    expect(logged()).not.toContain("zebra-quartz");
  });

  it("no log line holds the cast text or the title on the normal path", async () => {
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a"], { castText: SECRET_TEXT, castTimestamp: CAST_TIME });
    await submitter.runCycle();
    expect(decode(store.only().payload.inputs[0]).title).toBe(`@alice: ${SECRET_TEXT}`);
    expect(logged()).not.toContain("zebra-quartz");
  });

  it("splits a tagger's records so each request's fee, target-data fees included, stays under the signed ceiling", async () => {
    // Ceiling 5e14; a 1-tag record with target data is estimated at 2e14, so two per request.
    submitter = makeSubmitter({ maxTotalFeeWei: 5n * 10n ** 14n });
    usernames[1] = "alice";
    for (const id of ["c1", "c2", "c3"]) store.addJob(id, 1, ["#a"], { castText: "gm #a", castTimestamp: CAST_TIME });
    await submitter.runCycle();
    expect([...store.requests.values()].map((r) => r.jobIds)).toEqual([["c1", "c2"], ["c3"]]);
    for (const r of store.requests.values()) expect(r.request.maxTotalFeeWei).toBe("500000000000000");
  });

  it("without target data the same records fit one request", async () => {
    submitter = makeSubmitter({ maxTotalFeeWei: 5n * 10n ** 14n });
    for (const id of ["c1", "c2", "c3"]) store.addJob(id, 1, ["#a"], { castText: "gm #a", castTimestamp: CAST_TIME });
    await submitter.runCycle();
    expect([...store.requests.values()].map((r) => r.jobIds)).toEqual([["c1", "c2", "c3"]]);
  });

  it("a record over the fee ceiling only because of target data is sent with the empty envelope instead of pausing", async () => {
    // Ceiling 5e14. Five tags + target data = 6e14; five tags alone = 5e14.
    submitter = makeSubmitter({ maxTotalFeeWei: 5n * 10n ** 14n });
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a", "#b", "#c", "#d", "#e"], { castText: SECRET_TEXT, castTimestamp: CAST_TIME });
    store.addJob("c2", 1, ["#a"], { castText: "gm #a", castTimestamp: CAST_TIME });

    expect(await submitter.runCycle()).toEqual({ kind: "progress" });

    const requests = [...store.requests.values()];
    const byJob = (id: string) => requests.find((r) => r.jobIds.includes(id))!;
    const c1 = byJob("c1");
    expect(c1.payload.inputs[c1.jobIds.indexOf("c1")]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });
    const c2 = byJob("c2");
    expect(c2.payload.inputs[c2.jobIds.indexOf("c2")].targetDataVersion).toBe(1);
    for (const id of ["c1", "c2"]) expect(store.job(id).status).toBe("CONFIRMED");
    expect(loggerMock.warn).toHaveBeenCalledWith(
      { jobId: "c1", maxTotalFeeWei: "500000000000000" },
      "Record with target data is over the fee ceiling; record submitted with empty target data",
    );
    expect(logged()).not.toContain("zebra-quartz");
  });

  it("the same holds for a retried job, and the decision is in the signed bytes that get rebroadcast", async () => {
    submitter = makeSubmitter({ maxTotalFeeWei: 5n * 10n ** 14n });
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a", "#b", "#c", "#d", "#e"], { castText: "gm #a", castTimestamp: CAST_TIME });
    store.job("c1").attemptCount = 1;
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    const signed = structuredClone(store.only());
    expect(signed.payload.inputs[0]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });

    await submitter.runCycle();
    expect(chain.sent).toHaveLength(2);
    expect(chain.sent[1].requestHash).toBe(chain.sent[0].requestHash);
    expect(store.only().payload).toEqual(signed.payload);
    expect(store.job("c1").status).toBe("CONFIRMED");
  });

  it("dry run logs target data by size, not content", async () => {
    submitter = makeSubmitter({ dryRun: true });
    usernames[1] = "alice";
    store.addJob("c1", 1, ["#a"], { castText: SECRET_TEXT, castTimestamp: CAST_TIME });
    await submitter.runCycle();
    const dryRunCall = loggerMock.info.mock.calls.find((c) => c[1] === "DRY RUN: signed request not broadcast")!;
    expect(dryRunCall[0].records[0]).toMatchObject({ targetDataVersion: 1 });
    expect(dryRunCall[0].records[0].targetDataBytes).toBeGreaterThan(0);
    expect(logged()).not.toContain("zebra-quartz");
  });
});

describe("hidden casts (tagcaster-mau)", () => {
  const GRACE = 600;
  const RECHECK_MIN = 5;
  const RECHECK_MAX = 60;
  const HIDDEN_CONFIG = {
    hiddenCasts: { graceSeconds: GRACE, recheckMinSeconds: RECHECK_MIN, recheckMaxSeconds: RECHECK_MAX },
  };
  /** Recheck delays for a job first checked at age 0 that never becomes visible, up to the 600 s boundary. */
  const DELAYS_FROM_AGE_0 = [5, 5, 10, 20, 40, 60, 60, 60, 60, 60, 60, 60, 60, 40];
  const SKIP_REASON = "skipped: cast is not shown in the Farcaster app";

  /** Fake Farcaster app: per cast hash, the answer or an error to throw. Default: visible. */
  class FakeVisibility implements CastVisibilityChecker {
    results = new Map<string, CastVisibility | Error>();
    calls: string[] = [];
    async check(castHash: string): Promise<CastVisibility> {
      this.calls.push(castHash);
      const result = this.results.get(castHash) ?? "visible";
      if (result instanceof Error) throw result;
      return result;
    }
  }

  let visibility: FakeVisibility;
  const total = async (counter: { get(): Promise<{ values: Array<{ value: number }> }> }) =>
    (await counter.get()).values.reduce((n, v) => n + v.value, 0);
  const logged = () =>
    JSON.stringify([loggerMock.info, loggerMock.warn, loggerMock.error, loggerMock.debug].flatMap((fn) => fn.mock.calls));

  beforeEach(() => {
    visibility = new FakeVisibility();
    submitter = makeSubmitter(HIDDEN_CONFIG, visibility);
  });

  /**
   * Run cycles for one job, each at the moment its deferral ends, until the
   * job is no longer deferred. Returns the delay (seconds) of every deferral.
   */
  async function deferralDelays(jobId: string): Promise<number[]> {
    const delays: number[] = [];
    for (let i = 0; i < 1000; i++) {
      await submitter.runCycle();
      const notBefore = store.notBefore.get(jobId) ?? 0;
      if (store.job(jobId).status !== "PENDING" || notBefore <= clock) return delays;
      delays.push((notBefore - clock) / 1000);
      clock = notBefore;
    }
    throw new Error("job deferred forever");
  }

  it("visible: the job is submitted as before, after one check", async () => {
    store.addJob("c1", 1, ["#a"]);
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });
    expect(visibility.calls).toEqual(["c1"]);
    expect(chain.sent).toHaveLength(1);
    expect(store.job("c1").status).toBe("CONFIRMED");
    expect(store.notBefore.size).toBe(0);
  });

  it("hidden, younger than the grace period: deferred with no penalty; other jobs are not blocked", async () => {
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    store.addJob("v1", 2, ["#b"]);
    const failedBefore = await total(metrics.jobsFailedFinal);
    const skippedBefore = await total(metrics.jobsSkippedHidden);

    expect(await submitter.runCycle()).toEqual({ kind: "progress" });

    expect(store.job("v1").status).toBe("CONFIRMED");
    const h1 = store.job("h1");
    expect(h1).toMatchObject({ status: "PENDING", batchId: undefined, attemptCount: 0 });
    expect(h1.lastError).toBeUndefined();
    expect(h1.tagger).toBeUndefined(); // deferred before tagger resolution
    expect(store.notBefore.get("h1")).toBe(NOW_MS + RECHECK_MIN * 1000);
    expect(store.only().jobIds).toEqual(["v1"]);
    expect(await total(metrics.jobsFailedFinal)).toBe(failedBefore);
    expect(await total(metrics.jobsSkippedHidden)).toBe(skippedBefore);
    expect(loggerMock.debug).toHaveBeenCalledWith(
      { castHash: "h1", fid: 1, ageSeconds: 0, visibility: "hidden", delaySeconds: RECHECK_MIN },
      "Cast not confirmed shown in the Farcaster app; job deferred",
    );
  });

  it("a deferred job is not rechecked until its recheck time, however often the submitter polls", async () => {
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    await submitter.runCycle();
    expect(visibility.calls).toEqual(["h1"]);

    for (let i = 0; i < RECHECK_MIN - 1; i++) {
      clock += 1000;
      expect(await submitter.runCycle()).toEqual({ kind: "idle" });
    }
    expect(visibility.calls).toEqual(["h1"]);

    clock += 1000; // 5 s after the first deferral
    await submitter.runCycle();
    expect(visibility.calls).toEqual(["h1", "h1"]);
    expect(store.job("h1").status).toBe("PENDING");
  });

  it("polled every second through the whole grace period, a job is checked only at its backoff times", async () => {
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    const checkedAt: number[] = [];
    for (let second = 0; second <= GRACE; second++) {
      const before = visibility.calls.length;
      await submitter.runCycle();
      if (visibility.calls.length > before) checkedAt.push(second);
      clock += 1000;
    }
    expect(checkedAt).toEqual([0, 5, 10, 20, 40, 80, 140, 200, 260, 320, 380, 440, 500, 560, 600]);
    expect(store.job("h1")).toMatchObject({ status: "SKIPPED", lastError: SKIP_REASON });
  });

  it("recheck backoff: the delays for a job that stays hidden from age 0 to the grace boundary", async () => {
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    const delays = await deferralDelays("h1");

    expect(delays).toEqual(DELAYS_FROM_AGE_0);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(RECHECK_MIN);
    expect(Math.max(...delays)).toBeLessThanOrEqual(RECHECK_MAX);
    // The deferrals end exactly at the boundary, where the check is final.
    expect(delays.reduce((a, b) => a + b, 0)).toBe(GRACE);
    expect(clock).toBe(NOW_MS + GRACE * 1000);
    expect(store.job("h1")).toMatchObject({ status: "SKIPPED", lastError: SKIP_REASON });
    expect(visibility.calls).toHaveLength(DELAYS_FROM_AGE_0.length + 1);
    expect(chain.sent).toHaveLength(0);
  });

  it("recheck backoff: the same delays for a job that stays unknown, then it is submitted", async () => {
    visibility.results.set("u1", "unknown");
    store.addJob("u1", 1, ["#a"]);
    expect(await deferralDelays("u1")).toEqual(DELAYS_FROM_AGE_0);
    expect(clock).toBe(NOW_MS + GRACE * 1000);
    expect(store.job("u1").status).toBe("CONFIRMED");
    expect(chain.sent).toHaveLength(1);
  });

  it("recheckDelaySeconds: at every age, never past the boundary, never above the maximum, and at least the minimum while that fits", () => {
    const settings = HIDDEN_CONFIG.hiddenCasts;
    for (let age = 0; age < GRACE; age++) {
      const delay = recheckDelaySeconds(age, settings);
      expect(age + delay).toBeLessThanOrEqual(GRACE);
      expect(delay).toBeLessThanOrEqual(RECHECK_MAX);
      expect(delay).toBeGreaterThanOrEqual(Math.min(RECHECK_MIN, GRACE - age));
      expect(delay).toBeGreaterThanOrEqual(1);
    }
    expect([0, 3, 5, 7, 10, 20, 40, 59, 60, 80, 300].map((age) => recheckDelaySeconds(age, settings))).toEqual([
      5, 5, 5, 7, 10, 20, 40, 59, 60, 60, 60,
    ]);
    // Less than the minimum left: the boundary wins, the recheck lands on it.
    expect(recheckDelaySeconds(GRACE - 2, settings)).toBe(2);
    // A grace period shorter than the minimum never defers past it.
    expect(recheckDelaySeconds(0, { ...settings, graceSeconds: 3 })).toBe(3);
  });

  it("deferred jobs take no claim slots: the next cycle claims the jobs behind them", async () => {
    submitter = makeSubmitter({ ...HIDDEN_CONFIG, claimLimit: 2 }, visibility);
    visibility.results.set("h1", "hidden");
    visibility.results.set("h2", "hidden");
    store.addJob("h1", 1, ["#a"]);
    store.addJob("h2", 1, ["#b"]);
    store.addJob("v1", 2, ["#c"]);

    expect(await submitter.runCycle()).toEqual({ kind: "idle" }); // h1 and h2 deferred
    expect(chain.sent).toHaveLength(0);
    expect(await submitter.runCycle()).toEqual({ kind: "progress" }); // v1, not h1/h2 again
    expect(store.job("v1").status).toBe("CONFIRMED");
    expect(visibility.calls).toEqual(["h1", "h2", "v1"]);
  });

  it("deferred, then visible at the recheck: submitted normally, with its target data", async () => {
    usernames[1] = "alice";
    visibility.results.set("c1", "hidden"); // the app has not caught up with the hub yet
    store.addJob("c1", 1, ["#a"], { castText: "gm frens #a", castTimestamp: 1_796_128_496 });
    await submitter.runCycle();
    expect(chain.sent).toHaveLength(0);

    visibility.results.set("c1", "visible");
    clock += RECHECK_MIN * 1000; // the first recheck, 5 s later
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });

    const [input] = store.only().payload.inputs;
    expect(input.targetDataVersion).toBe(1);
    expect(JSON.parse(hexToString(input.targetData as Hex)).title).toBe("@alice: gm frens #a");
    expect(store.job("c1")).toMatchObject({ status: "CONFIRMED", attemptCount: 0, authorUsername: "alice" });
  });

  it("the recheck is capped at the end of the grace period", async () => {
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    clock += (GRACE - 30) * 1000;
    await submitter.runCycle();
    expect(store.notBefore.get("h1")).toBe(clock + 30_000);
    expect(store.job("h1").status).toBe("PENDING");
  });

  it("a job first seen with less than the minimum left is rechecked at the boundary, not past it", async () => {
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    clock += (GRACE - 2) * 1000;
    await submitter.runCycle();
    expect(store.notBefore.get("h1")).toBe(NOW_MS + GRACE * 1000);
    clock += 2000;
    await submitter.runCycle();
    expect(store.job("h1").status).toBe("SKIPPED");
  });

  it("hidden, at the grace period: SKIPPED with a clear reason, no record, not a failure", async () => {
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"], { castText: "zebra-quartz-text #a", castTimestamp: 1_796_128_496 });
    store.addJob("v1", 2, ["#b"]);
    clock += GRACE * 1000 + 1; // h1 is exactly GRACE seconds old
    const failedBefore = await total(metrics.jobsFailedFinal);
    const skippedBefore = await total(metrics.jobsSkippedHidden);

    expect(await submitter.runCycle()).toEqual({ kind: "progress" });

    expect(store.job("h1")).toMatchObject({ status: "SKIPPED", batchId: undefined, lastError: SKIP_REASON, attemptCount: 0 });
    expect(store.job("h1").tagger).toBeUndefined();
    expect(store.job("v1").status).toBe("CONFIRMED");
    expect(store.only().jobIds).toEqual(["v1"]);
    expect(await total(metrics.jobsSkippedHidden)).toBe(skippedBefore + 1);
    expect(await total(metrics.jobsFailedFinal)).toBe(failedBefore);
    expect(loggerMock.info).toHaveBeenCalledWith(
      { castHash: "h1", fid: 1, ageSeconds: GRACE },
      "Cast is not shown in the Farcaster app; job skipped, no record written",
    );
    expect(logged()).not.toContain("zebra-quartz");

    // Final: later cycles never look at it again.
    clock += 3_600_000;
    expect(await submitter.runCycle()).toEqual({ kind: "idle" });
    expect(visibility.calls.filter((c) => c === "h1")).toHaveLength(1);
  });

  it("unknown, younger than the grace period: deferred like hidden", async () => {
    visibility.results.set("u1", "unknown");
    store.addJob("u1", 1, ["#a"]);
    expect(await submitter.runCycle()).toEqual({ kind: "idle" });
    expect(store.job("u1")).toMatchObject({ status: "PENDING", batchId: undefined, attemptCount: 0 });
    expect(store.job("u1").lastError).toBeUndefined();
    expect(store.notBefore.get("u1")).toBe(NOW_MS + RECHECK_MIN * 1000);
    expect(chain.sent).toHaveLength(0);
  });

  it("unknown, at the grace period: fails open and submits the job", async () => {
    visibility.results.set("u1", "unknown");
    store.addJob("u1", 1, ["#a"]);
    clock += GRACE * 1000 + 1;
    const failOpenBefore = await total(metrics.castVisibilityFailOpen);
    const skippedBefore = await total(metrics.jobsSkippedHidden);

    expect(await submitter.runCycle()).toEqual({ kind: "progress" });

    expect(store.job("u1").status).toBe("CONFIRMED");
    expect(chain.sent).toHaveLength(1);
    expect(await total(metrics.castVisibilityFailOpen)).toBe(failOpenBefore + 1);
    expect(await total(metrics.jobsSkippedHidden)).toBe(skippedBefore);
    expect(loggerMock.warn).toHaveBeenCalledWith(
      { castHash: "u1", fid: 1, ageSeconds: GRACE },
      "Cast visibility unknown past the grace period; submitting the job",
    );
  });

  it("an API outage delays records by the grace period and never stops them", async () => {
    for (const id of ["o1", "o2", "o3"]) {
      visibility.results.set(id, "unknown");
      store.addJob(id, 1, ["#a"]);
    }
    for (let second = 0; second < GRACE; second++) {
      expect(await submitter.runCycle()).toEqual({ kind: "idle" }); // never "paused"
      clock += 1000;
    }
    expect(chain.sent).toHaveLength(0);
    clock += 1000; // addJob spaces the jobs 1 ms apart: all three are now past the grace period
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });
    for (const id of ["o1", "o2", "o3"]) expect(store.job(id).status).toBe("CONFIRMED");
  });

  it("a checker that throws counts as unknown and never fails the cycle", async () => {
    visibility.results.set("t1", new Error("socket hang up"));
    visibility.check = vi.fn(visibility.check.bind(visibility));
    store.addJob("t1", 1, ["#a"]);
    expect(await submitter.runCycle()).toEqual({ kind: "idle" });
    expect(store.job("t1")).toMatchObject({ status: "PENDING", batchId: undefined });

    // A synchronous throw is contained too.
    visibility.check = () => {
      throw new Error("sync failure");
    };
    clock += GRACE * 1000 + 1;
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });
    expect(store.job("t1").status).toBe("CONFIRMED");
  });

  it("counts each check by result", async () => {
    const count = async (result: string) =>
      (await metrics.castVisibilityChecks.get()).values.find((v) => v.labels.result === result)?.value ?? 0;
    const before = { visible: await count("visible"), hidden: await count("hidden"), unknown: await count("unknown") };
    visibility.results.set("h1", "hidden");
    visibility.results.set("u1", "unknown");
    store.addJob("v1", 1, ["#a"]);
    store.addJob("h1", 1, ["#b"]);
    store.addJob("u1", 1, ["#c"]);
    await submitter.runCycle();
    expect(await count("visible")).toBe(before.visible + 1);
    expect(await count("hidden")).toBe(before.hidden + 1);
    expect(await count("unknown")).toBe(before.unknown + 1);
  });

  it("feature off: no checks at all, a hidden cast is submitted as before", async () => {
    submitter = makeSubmitter({}, visibility); // hiddenCasts unset, checker present
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    clock += GRACE * 1000 + 1;
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });
    expect(visibility.calls).toEqual([]);
    expect(store.job("h1").status).toBe("CONFIRMED");
  });

  it("a job in an open signed request is never checked again or changed", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.receiptSteps = ["timeout"];
    expect(await submitter.runCycle()).toEqual({ kind: "in-flight" });
    const sr = structuredClone(store.only());
    expect(store.job("c1")).toMatchObject({ status: "SUBMITTED", batchId: sr.requestHash });
    expect(visibility.calls).toEqual(["c1"]);

    // The cast becomes hidden and the job passes the grace period while its tx is unmined.
    visibility.results.set("c1", "hidden");
    clock += (GRACE + 100) * 1000;
    expect(await submitter.runCycle()).toEqual({ kind: "in-flight" });
    expect(store.job("c1")).toMatchObject({ status: "SUBMITTED", batchId: sr.requestHash });
    expect(store.only().payload).toEqual(sr.payload);

    chain.mine(chain.sent[0].txHash, "success");
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });
    expect(store.job("c1").status).toBe("CONFIRMED");
    expect(visibility.calls).toEqual(["c1"]);
    expect(chain.sent).toHaveLength(1);
  });

  it("a signed but not yet broadcast request is rebroadcast unchanged, without a new check", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.sendSteps = [new Error("timeout")];
    await expect(submitter.runCycle()).rejects.toThrow();
    expect(store.job("c1")).toMatchObject({ status: "PENDING", batchId: store.only().requestHash });

    visibility.results.set("c1", "hidden");
    clock += (GRACE - 100) * 1000; // still before the signed deadline
    expect(await submitter.runCycle()).toEqual({ kind: "progress" });
    expect(chain.sent[1].requestHash).toBe(chain.sent[0].requestHash);
    expect(store.job("c1").status).toBe("CONFIRMED");
    expect(visibility.calls).toEqual(["c1"]);
  });

  it("a job released from a dead request already passed: it is re-signed without a new check", async () => {
    store.addJob("c1", 1, ["#a"]);
    chain.simulateSteps = [revertError("StalePolicyRevision", [CHANNEL, 3n, 4n])];
    await submitter.runCycle(); // parked without penalty
    expect(store.only().status).toBe("PARKED");

    visibility.results.set("c1", "hidden");
    passDeadline();
    clock += (DEADLINE_SECONDS + 1) * 1000;
    await submitter.runCycle(); // request expires, job released; the same cycle may claim it
    chain.blockTimestamp = Math.floor(clock / 1000);
    await submitter.runCycle();
    expect(store.job("c1").status).toBe("CONFIRMED");
    expect(visibility.calls).toEqual(["c1"]);
  });

  describe("a job that passed the check and stays PENDING is not checked on every poll", () => {
    const count = async (result: string) =>
      (await metrics.castVisibilityChecks.get()).values.find((v) => v.labels.result === result)?.value ?? 0;

    it("visible cast, fid with no address (not_found, retried for 24 h): one API call in total", async () => {
      store.addJob("nf", 7, ["#a"]); // fid 7 is not in the resolver: not_found
      const visibleBefore = await count("visible");

      // One poll a second for an hour.
      for (let second = 0; second < 3600; second++) {
        await submitter.runCycle();
        clock += 1000;
      }

      expect(visibility.calls).toEqual(["nf"]);
      expect(await count("visible")).toBe(visibleBefore + 1);
      expect(store.resolveAttempts.get("nf")).toBe(3600); // tagger resolution still retries as before
      expect(store.job("nf")).toMatchObject({ status: "PENDING", batchId: undefined });
      expect(store.visibilityPassed.has("nf")).toBe(true);
      expect(store.notBefore.has("nf")).toBe(false);
    });

    it("visible cast, tagger resolution unavailable while other jobs succeed: one API call in total", async () => {
      store.addJob("down", 99, ["#a"]); // fid 99: Neynar unavailable
      for (let second = 0; second < 600; second++) {
        store.addJob(`ok${second}`, 1, ["#b"]); // keeps the cycle from pausing
        expect((await submitter.runCycle()).kind).toBe("progress");
        clock += 1000;
      }
      expect(visibility.calls.filter((c) => c === "down")).toHaveLength(1);
      expect(visibility.calls).toHaveLength(601); // one per job
      expect(store.job("down")).toMatchObject({ status: "PENDING", batchId: undefined });
    });

    it("visible cast, tagger resolution down for everyone (submitter paused): one API call in total", async () => {
      store.addJob("down", 99, ["#a"]);
      for (let i = 0; i < 100; i++) {
        expect((await submitter.runCycle()).kind).toBe("paused");
        clock += 5000;
      }
      expect(visibility.calls).toEqual(["down"]);
    });

    it("fail open, then not_found for hours: one more API call never happens and the counter counts the job once", async () => {
      visibility.results.set("nf", "unknown");
      store.addJob("nf", 7, ["#a"]);
      clock += GRACE * 1000;
      const failOpenBefore = await total(metrics.castVisibilityFailOpen);
      const unknownBefore = await count("unknown");

      for (let second = 0; second < 3600; second++) {
        await submitter.runCycle();
        clock += 1000;
      }

      expect(visibility.calls).toEqual(["nf"]);
      expect(await total(metrics.castVisibilityFailOpen)).toBe(failOpenBefore + 1);
      expect(await count("unknown")).toBe(unknownBefore + 1);
      expect(loggerMock.warn.mock.calls.filter((c) => c[1] === "Cast visibility unknown past the grace period; submitting the job")).toHaveLength(1);
      expect(store.job("nf").status).toBe("PENDING");
    });

    it("the address appears later: the job is submitted without another check, even if the cast is hidden by then", async () => {
      store.addJob("late", 7, ["#a"]);
      await submitter.runCycle();
      expect(store.job("late").status).toBe("PENDING");

      visibility.results.set("late", "hidden");
      store.job("late").tagger = ALICE; // as if resolution now succeeds
      clock += 3_600_000;
      chain.blockTimestamp = Math.floor(clock / 1000);
      expect(await submitter.runCycle()).toEqual({ kind: "progress" });
      expect(store.job("late").status).toBe("CONFIRMED");
      expect(visibility.calls).toEqual(["late"]);
    });

    it("a deferred job has not passed: it is still checked at each backoff time", async () => {
      visibility.results.set("h1", "hidden");
      store.addJob("h1", 7, ["#a"]);
      await submitter.runCycle();
      expect(store.visibilityPassed.has("h1")).toBe(false);
      clock += RECHECK_MIN * 1000;
      await submitter.runCycle();
      expect(visibility.calls).toEqual(["h1", "h1"]);
    });

    it("the age comes from the store, not from parsing createdAt in the process", async () => {
      // A createdAt string that the process would read hours off (no zone), as the real store returns it.
      visibility.results.set("tz", "hidden");
      store.addJob("tz", 1, ["#a"]);
      const original = store.claimJobs.bind(store);
      store.claimJobs = async (limit, claimId) =>
        (await original(limit, claimId)).map((j) => ({ ...j, createdAt: "1999-01-01T00:00:00.000Z", ageSeconds: 3 }));
      await submitter.runCycle();
      // Age 3 s from the store: deferred 5 s. Parsing createdAt would say decades and skip it.
      expect(store.job("tz").status).toBe("PENDING");
      expect(store.notBefore.get("tz")).toBe(NOW_MS + RECHECK_MIN * 1000);
    });
  });

  it("dry run: a hidden cast is skipped, a visible one is marked done without a transaction", async () => {
    submitter = makeSubmitter({ ...HIDDEN_CONFIG, dryRun: true }, visibility);
    visibility.results.set("h1", "hidden");
    store.addJob("h1", 1, ["#a"]);
    store.addJob("v1", 2, ["#b"]);
    clock += GRACE * 1000 + 1;
    await submitter.runCycle();
    expect(store.job("h1").status).toBe("SKIPPED");
    expect(store.job("v1")).toMatchObject({ status: "CONFIRMED", txHash: DRY_RUN_MOCK_HASH });
    expect(chain.sent).toHaveLength(0);
  });

  it("refuses a config that could defer forever or has no checker", () => {
    expect(() => makeSubmitter(HIDDEN_CONFIG)).toThrow(/castVisibility/);
    const bad = [
      { graceSeconds: Number.NaN, recheckMinSeconds: 5, recheckMaxSeconds: 60 },
      { graceSeconds: 600, recheckMinSeconds: 0, recheckMaxSeconds: 60 },
      { graceSeconds: 600, recheckMinSeconds: Number.NaN, recheckMaxSeconds: 60 },
      { graceSeconds: 600, recheckMinSeconds: 5, recheckMaxSeconds: Number.NaN },
      { graceSeconds: 600, recheckMinSeconds: 60, recheckMaxSeconds: 5 },
    ];
    for (const hiddenCasts of bad) {
      expect(() => makeSubmitter({ hiddenCasts }, visibility)).toThrow(/graceSeconds >= 0 and 0 < recheckMinSeconds/);
    }
  });
});
