/**
 * Direct submitter: the one write path from tag_jobs to ETSChannel.applyTags.
 *
 * Each cycle:
 *  1. Drive every open signed request (SIGNED, BROADCAST, PARKED) to its next
 *     state. A tx still pending in the mempool stops the cycle: one tx in
 *     flight from the submitter wallet at a time.
 *  2. Claim PENDING jobs, drop the ones whose cast the Farcaster app does not
 *     show (see "Hidden casts"), resolve fid -> tagger (and username), build
 *     each job's target-data envelope, plan one request per tagger within the
 *     onchain limits and the fee ceiling, sign each (ASSERTED), persist it,
 *     then drive it: simulate, broadcast, wait for the receipt.
 *
 * Hidden casts (tagcaster-mau, config.hiddenCasts): each claimed job's cast
 * is checked against the Farcaster app API before anything is signed. A job
 * already frozen into a signed request is never checked or changed.
 *  - visible: the job goes on;
 *  - hidden or unknown, job younger than graceSeconds (from created_at): the
 *    job is deferred and released with no penalty. It waits as long as it is
 *    old: not_before = now + clamp(age, recheckMinSeconds, recheckMaxSeconds),
 *    capped at the end of the grace period. With 5 s and 60 s a job checked
 *    at age 0 is rechecked at about 5, 10, 20, 40 and 80 s, then every 60 s.
 *    The first checks are close together because the app usually has a new
 *    cast a few seconds after the hub. The delay comes from the age alone
 *    (no stored counter). A deferred job is not claimable, so it takes no
 *    claim slot and is not rechecked sooner;
 *  - hidden, job at or past graceSeconds: the job ends SKIPPED, no record;
 *  - unknown, job at or past graceSeconds: fail open, the job goes on. An
 *    API outage delays records by graceSeconds and never stops them.
 * The job's age is measured by the database at the claim (NOW() -
 * created_at), never from a timestamp parsed in this process. A job that
 * goes on (visible or fail open) is marked once (visibility_passed_at) and
 * is not checked again, however long it then stays PENDING (fid without an
 * address, Neynar outage, pause, re-batch after a dead request).
 *
 * Idempotency is per signed request (see db/schema.ts signed_requests):
 *  - persisted before broadcast; composition frozen once signed;
 *  - target data is built once, before signing, and stored in the signed
 *    payload; a rebroadcast sends those bytes and never rebuilds them, so a
 *    username change after signing changes nothing. clientRequestId depends
 *    on the cast hashes only;
 *  - an ambiguous failure (RPC error, timeout, lost receipt) leaves the
 *    request open, and the next cycle rebroadcasts the same signed bytes;
 *  - an open request for another channel or request version is never driven:
 *    the submitter pauses (ForeignOpenRequest, see foreignRequestError);
 *  - before any rebroadcast, the channel's requestHashConsumed is checked; consumed means
 *    it landed: the RequestAuthorized log names the tx, and the jobs are
 *    CONFIRMED (the same applies to a RequestHashAlreadyConsumed revert);
 *  - jobs are re-batched only when the request is provably dead: the latest
 *    block's timestamp is past the deadline AND the hash is not consumed in a
 *    read pinned at that block (block first, then consumed);
 *  - a mined tx that reverted parks the request with a penalty (unless the
 *    hash was consumed by another tx), so a deterministic revert is not
 *    rebroadcast or re-batched unchanged;
 *  - claims left by a killed cycle are released after claimTimeoutSeconds;
 *  - DRY_RUN never drives open requests, and the gateway refuses to send.
 *
 * Funds and policy errors pause the submitter (jobs stay PENDING, retried
 * with backoff). Request-specific reverts park the request; when it is dead
 * a lone job fails and jobs from a multi-record request retry alone.
 */

import type { Address, Hex } from "viem";
import type { TagJob } from "../stores/TagJobStore.js";
import { getComponentLogger } from "../utils/logger.js";
import * as metrics from "../utils/metrics.js";
import type { CastVisibility, CastVisibilityChecker } from "./castVisibility.js";
import type { ChainGateway, PolicyCache } from "./chain.js";
import { type ClassifiedError, classifyError } from "./errors.js";
import {
  AUTHORIZED_REQUEST_VERSION,
  type ResolvedJob,
  type TypedDataSigner,
  buildSignedRequest,
  dropUnaffordableTargetData,
  effectiveMaxTagsPerRecord,
  planRequests,
  truncateTags,
} from "./request.js";
import type { ClaimedJob, SubmitterStore } from "./store.js";
import { buildCastTargetData } from "./targetData.js";
import type { SignedRequest, StoredSignedRequest, TaggerResolver } from "./types.js";

const logger = getComponentLogger("DirectSubmitter");

/** last_error of a job skipped because the Farcaster app does not show its cast. */
export const SKIPPED_HIDDEN_REASON = "skipped: cast is not shown in the Farcaster app";

/** Visibility checks in flight at once: bounds a cycle to ceil(claimLimit / 5) API timeouts. */
const VISIBILITY_CONCURRENCY = 5;

/**
 * Seconds a deferred job of this age waits before its next visibility check:
 * its age, at least recheckMinSeconds and at most recheckMaxSeconds, and
 * never past the end of the grace period. The end of the grace period wins
 * over the minimum: a job with less than recheckMinSeconds left is rechecked
 * at the boundary (at least 1 s away), where the check is final.
 */
export function recheckDelaySeconds(
  ageSeconds: number,
  settings: { graceSeconds: number; recheckMinSeconds: number; recheckMaxSeconds: number },
): number {
  const backoff = Math.min(Math.max(ageSeconds, settings.recheckMinSeconds), settings.recheckMaxSeconds);
  return Math.max(1, Math.min(backoff, settings.graceSeconds - ageSeconds));
}

/** Pause name for an open signed request this build must not drive. */
export const FOREIGN_OPEN_REQUEST = "ForeignOpenRequest";

/**
 * An open request signed for another channel or another request version
 * (for example one left open on the 2026-11-25 contracts at the v2 cutover)
 * is never driven: its consumed read and its applyTags call use the other
 * contracts' ABI, and releasing its jobs could write them twice. The
 * submitter pauses until an operator resolves it (docs/RUNBOOK.md, "Cutover
 * to ETS Base Sepolia v2").
 */
export function foreignRequestError(sr: SignedRequest, channel: Address): ClassifiedError | undefined {
  const sameChannel = sr.channel.toLowerCase() === channel.toLowerCase();
  const sameVersion = sr.request.requestVersion === AUTHORIZED_REQUEST_VERSION;
  if (sameChannel && sameVersion) return undefined;
  return {
    kind: "pause",
    name: FOREIGN_OPEN_REQUEST,
    message:
      `open signed request ${sr.requestHash} is for channel ${sr.channel}, request version ` +
      `${sr.request.requestVersion}; this submitter writes channel ${channel}, version ` +
      `${AUTHORIZED_REQUEST_VERSION}. Resolve it by hand (RUNBOOK: Cutover to ETS Base Sepolia v2)`,
  };
}

export interface SubmitterConfig {
  channel: Address;
  chainId: number;
  maxTotalFeeWei: bigint;
  /** Seconds from signing to the signed deadline. */
  deadlineSeconds: number;
  /** Jobs claimed per cycle. */
  claimLimit: number;
  receiptTimeoutMs: number;
  /** A claim older than this was left by a crashed cycle and is released (default 600). */
  claimTimeoutSeconds: number;
  /**
   * A job whose fid has had no address (definitive not_found) since its first
   * such result this many seconds ago fails (default 86400). Unavailable
   * resolutions never count.
   */
  resolveFailAfterSeconds: number;
  /** Build, sign and simulate, but never broadcast; jobs are marked done with the dry-run hash. */
  dryRun: boolean;
  /**
   * Skip casts the Farcaster app does not show (needs deps.castVisibility).
   * Unset: no check and no API calls; every job is submitted.
   */
  hiddenCasts?: {
    /**
     * Job age (seconds since created_at) from which the check is final:
     * hidden is skipped, unknown is submitted. Younger jobs are deferred.
     */
    graceSeconds: number;
    /**
     * A deferred job waits clamp(its age, recheckMinSeconds,
     * recheckMaxSeconds) seconds before its next check, and never past the
     * end of the grace period.
     */
    recheckMinSeconds: number;
    recheckMaxSeconds: number;
  };
}

export interface SubmitterDeps {
  store: SubmitterStore;
  chain: ChainGateway;
  policy: PolicyCache;
  resolver: TaggerResolver;
  /** Required when config.hiddenCasts is set. */
  castVisibility?: CastVisibilityChecker;
  signer: { address: Address; sign: TypedDataSigner };
  now?: () => number;
  newClaimId?: () => string;
}

/** What driving one request produced. */
export type DriveOutcome =
  | { kind: "confirmed"; txHash?: Hex }
  | { kind: "expired" }
  | { kind: "parked"; error: ClassifiedError }
  | { kind: "waiting" }
  /** A broadcast tx is still unmined. Do not send another. */
  | { kind: "in-flight"; txHash: Hex }
  | { kind: "paused"; error: ClassifiedError };

export type CycleResult =
  | { kind: "idle" }
  | { kind: "progress" }
  | { kind: "in-flight" }
  | { kind: "paused"; error: ClassifiedError };

export class DirectSubmitter {
  private readonly now: () => number;
  private readonly newClaimId: () => string;

  constructor(
    private readonly config: SubmitterConfig,
    private readonly deps: SubmitterDeps,
  ) {
    this.now = deps.now ?? Date.now;
    this.newClaimId = deps.newClaimId ?? (() => `claim:${crypto.randomUUID()}`);
    if (config.hiddenCasts) {
      if (!deps.castVisibility) throw new Error("hiddenCasts is configured without a castVisibility checker");
      const { graceSeconds, recheckMinSeconds, recheckMaxSeconds } = config.hiddenCasts;
      // NaN would make every age comparison false and defer jobs forever.
      if (!(graceSeconds >= 0) || !(recheckMinSeconds > 0) || !(recheckMaxSeconds >= recheckMinSeconds)) {
        throw new Error("hiddenCasts needs graceSeconds >= 0 and 0 < recheckMinSeconds <= recheckMaxSeconds");
      }
    }
  }

  async runCycle(): Promise<CycleResult> {
    await this.releaseOrphanedClaims();

    const open = await this.deps.store.listOpenRequests();
    let progressed = false;

    if (this.config.dryRun && open.length > 0) {
      // Open requests may be real (signed before DRY_RUN was set). Never drive them here.
      logger.warn(
        { openRequests: open.map((sr) => ({ requestHash: sr.requestHash, status: sr.status })) },
        "DRY RUN: open signed requests left untouched",
      );
    }

    for (const sr of this.config.dryRun ? [] : open) {
      const foreign = foreignRequestError(sr, this.config.channel);
      if (foreign) {
        logger.error(
          { requestHash: sr.requestHash, channel: sr.channel, requestVersion: sr.request.requestVersion },
          foreign.message,
        );
        return { kind: "paused", error: foreign };
      }
      const outcome = await this.drive(sr);
      if (outcome.kind === "paused") return { kind: "paused", error: outcome.error };
      if (outcome.kind === "in-flight") return { kind: "in-flight" };
      if (outcome.kind !== "waiting") progressed = true;
    }

    const { created, pause } = await this.createRequests();
    if (pause) return { kind: "paused", error: pause };
    for (const sr of created) {
      const outcome = await this.drive({ ...sr, status: "SIGNED", penalize: false, broadcastCount: 0 });
      if (outcome.kind === "paused") return { kind: "paused", error: outcome.error };
      if (outcome.kind === "in-flight") return { kind: "in-flight" };
    }

    return progressed || created.length > 0 ? { kind: "progress" } : { kind: "idle" };
  }

  /**
   * Release claims a crashed or killed cycle left behind (batch_id
   * 'claim:%' older than `claimTimeoutSeconds`). Runs on the first cycle
   * (startup) and then every `claimTimeoutSeconds`.
   */
  private lastOrphanSweep = Number.NEGATIVE_INFINITY;
  private async releaseOrphanedClaims(): Promise<void> {
    const intervalMs = this.config.claimTimeoutSeconds * 1000;
    if (this.now() - this.lastOrphanSweep < intervalMs) return;
    this.lastOrphanSweep = this.now();
    const released = await this.deps.store.releaseOrphanedClaims(this.config.claimTimeoutSeconds);
    if (released > 0) logger.warn({ released }, "Released orphaned job claims");
  }

  /**
   * Is the request consumed, provably dead, or still alive?
   *
   * Order matters. Read the latest block first, then read consumed pinned at
   * that block. Not consumed at a block whose timestamp is past the deadline
   * means it can never be consumed (every later block is later still). Two
   * unpinned reads over a fallback transport could pair a lagging
   * consumed=false with a newer timestamp and re-batch a request that landed.
   */
  private async liveness(sr: StoredSignedRequest): Promise<"consumed" | "dead" | "alive"> {
    const { chain } = this.deps;
    const block = await chain.latestBlock();
    if (await chain.isRequestHashConsumed(sr.channel, sr.requestHash, block.number)) return "consumed";
    return block.timestamp > sr.deadline ? "dead" : "alive";
  }

  /** Advance one signed request. Exported through the class for state-machine tests. */
  async drive(sr: StoredSignedRequest): Promise<DriveOutcome> {
    const { chain } = this.deps;

    if (sr.status === "PARKED") {
      const state = await this.liveness(sr);
      if (state === "consumed") return this.confirmConsumed(sr);
      if (state === "dead") return this.expire(sr, "parked request expired");
      return { kind: "waiting" };
    }

    if (sr.txHash) {
      const state = await chain.getTxState(sr.txHash);
      if (state === "success") return this.confirm(sr, sr.txHash);
      if (state === "pending") return { kind: "in-flight", txHash: sr.txHash };
      if (state === "reverted") return this.onRevertedReceipt(sr, sr.txHash);
      // Dropped or never propagated: fall through to the liveness check.
    }

    const state = await this.liveness(sr);
    if (state === "consumed") return this.confirmConsumed(sr);
    if (state === "dead") return this.expire(sr, "deadline passed and request not consumed");
    return this.broadcast(sr);
  }

  /**
   * A mined tx reverted. Unless the request was consumed (another tx won),
   * replay the tx at its block to decode why, then:
   * - content error ("request"): park with a penalty (never rebroadcast a
   *   deterministic revert, never re-batch it unchanged);
   * - pause / stale / limits / expired: that class's normal handling, so a
   *   funds race between simulate and mining pauses instead of failing jobs;
   * - replay failed or did not revert (inconclusive): park without penalty.
   * The recorded tx hash is cleared first: the tx is final and a later
   * rebroadcast (after a pause clears) starts from the liveness check.
   */
  private async onRevertedReceipt(sr: StoredSignedRequest, txHash: Hex): Promise<DriveOutcome> {
    const { chain, store } = this.deps;
    if ((await this.liveness(sr)) === "consumed") return this.confirmConsumed(sr);

    let classified: ClassifiedError | undefined;
    try {
      await chain.replayTx(txHash);
    } catch (error) {
      classified = classifyError(error);
    }

    await store.clearTxHash(sr.requestHash);
    const cleared: StoredSignedRequest = { ...sr, txHash: undefined };
    const context = { requestHash: sr.requestHash, txHash, replay: classified?.name ?? "no-revert" };

    if (!classified || classified.kind === "transient" || classified.kind === "consumed") {
      const error: ClassifiedError = {
        kind: "stale",
        name: "ReceiptRevertedUndecoded",
        message: `tx ${txHash} reverted; replay ${classified ? `failed: ${classified.message}` : "did not revert"}`,
      };
      await store.park(sr.requestHash, `${error.name}: ${error.message}`, false);
      logger.warn(context, "applyTags reverted onchain, reason not recovered; parked without penalty");
      return { kind: "parked", error };
    }

    logger.warn(context, "applyTags reverted onchain; handling by decoded reason");
    return this.handleRevert(cleared, { ...classified, message: `tx ${txHash} reverted: ${classified.message}` });
  }

  private async broadcast(sr: StoredSignedRequest): Promise<DriveOutcome> {
    const { chain, store } = this.deps;

    try {
      await chain.simulateApplyTags(sr);
    } catch (error) {
      return this.handleRevert(sr, classifyError(error));
    }

    let txHash: Hex;
    try {
      txHash = await chain.sendApplyTags(sr);
    } catch (error) {
      const classified = classifyError(error);
      // Ambiguous: the tx may or may not have propagated. The request stays
      // open; the next cycle checks consumed before rebroadcasting.
      if (classified.kind === "transient") throw error;
      return this.handleRevert(sr, classified);
    }

    await store.markBroadcast(sr.requestHash, txHash);
    metrics.batchesSubmitted.inc();
    metrics.batchSize.observe(sr.jobIds.length);
    metrics.batchTags.observe(sr.payload.inputs.reduce((n, i) => n + i.tagStrings.length, 0));
    logger.info(
      { requestHash: sr.requestHash, txHash, tagger: sr.tagger, records: sr.jobIds.length, attempt: sr.broadcastCount + 1 },
      "applyTags broadcast",
    );

    const started = this.now();
    const status = await chain.waitForReceipt(txHash, this.config.receiptTimeoutMs);
    if (status === "success") {
      metrics.txConfirmationTime.observe(this.now() - started);
      return this.confirm(sr, txHash);
    }
    if (status === "reverted") {
      metrics.txReverted.inc();
      return this.onRevertedReceipt(sr, txHash);
    }
    logger.warn({ requestHash: sr.requestHash, txHash }, "Receipt wait timed out; tx stays in flight");
    return { kind: "in-flight", txHash };
  }

  private async handleRevert(sr: StoredSignedRequest, error: ClassifiedError): Promise<DriveOutcome> {
    const { store, policy } = this.deps;
    const context = { requestHash: sr.requestHash, tagger: sr.tagger, error: error.name };

    switch (error.kind) {
      case "consumed":
        return this.confirmConsumed(sr);
      case "pause":
        logger.warn({ ...context, message: error.message }, "Submission paused: funds or policy error");
        return { kind: "paused", error };
      case "stale":
      case "limits":
        policy.invalidate();
        await store.park(sr.requestHash, `${error.name}: ${error.message}`, false);
        logger.warn(context, "Request parked: policy changed; jobs re-batch once it is dead");
        return { kind: "parked", error };
      case "expired": {
        // Expire only on the pinned liveness read, never on the simulation alone.
        const state = await this.liveness(sr);
        if (state === "consumed") return this.confirmConsumed(sr);
        if (state === "dead") return this.expire(sr, "RequestExpired and request not consumed");
        return { kind: "waiting" };
      }
      case "request":
        await store.park(sr.requestHash, `${error.name}: ${error.message}`, true);
        logger.error(context, "Request parked: request-specific revert");
        return { kind: "parked", error };
      case "transient":
        throw new Error(`transient chain error: ${error.message}`);
    }
  }

  private async confirmConsumed(sr: StoredSignedRequest): Promise<DriveOutcome> {
    // Consumed onchain is the truth; the log only names the tx. A failed
    // lookup must not block the confirmation.
    let found: Hex | undefined;
    try {
      found = await this.deps.chain.findRequestAuthorizedTx(sr.channel, sr.requestHash);
    } catch (error) {
      logger.warn(
        { requestHash: sr.requestHash, error: error instanceof Error ? error.message.split("\n")[0] : String(error) },
        "RequestAuthorized log lookup failed; confirming with the last known tx",
      );
    }
    const txHash = found ?? sr.txHash;
    if (!txHash) {
      logger.warn({ requestHash: sr.requestHash }, "Request consumed but RequestAuthorized log not found in lookback");
    }
    return this.confirm(sr, txHash);
  }

  private async confirm(sr: StoredSignedRequest, txHash: Hex | undefined): Promise<DriveOutcome> {
    await this.deps.store.markConfirmed(sr.requestHash, txHash);
    metrics.jobsCompleted.inc(sr.jobIds.length);
    logger.info({ requestHash: sr.requestHash, txHash, records: sr.jobIds.length }, "Request confirmed");
    return { kind: "confirmed", txHash };
  }

  private async expire(sr: StoredSignedRequest, reason: string): Promise<DriveOutcome> {
    await this.deps.store.expire(sr.requestHash, reason);
    logger.warn({ requestHash: sr.requestHash, reason, penalize: sr.penalize }, "Request dead; jobs released");
    return { kind: "expired" };
  }

  /** Claim, resolve, plan, sign and persist new requests. */
  private async createRequests(): Promise<{ created: SignedRequest[]; pause?: ClassifiedError }> {
    const { store, policy, signer } = this.deps;
    const claimId = this.newClaimId();
    const claimed = await store.claimJobs(this.config.claimLimit, claimId);
    if (claimed.length === 0) return { created: [] };

    const created: SignedRequest[] = [];
    try {
      const jobs = await this.dropHiddenCasts(claimed, claimId);
      if (jobs.length === 0) return { created };

      const { resolved, pause } = await this.resolveTaggers(jobs);
      if (pause) return { created, pause };
      if (resolved.length === 0) return { created };

      const snapshot = await policy.get();
      const maxTagsPerRecord = effectiveMaxTagsPerRecord(snapshot);
      if (maxTagsPerRecord < 1) throw new Error("Channel policy allows 0 tags per record");

      for (const job of resolved) {
        const { dropped } = truncateTags(job.tags, maxTagsPerRecord);
        if (dropped.length > 0) {
          logger.info({ jobId: job.jobId, kept: maxTagsPerRecord, dropped }, "Cast has more tags than the channel allows");
        }
      }

      // Decided here, before planning and signing: a record that fits the fee
      // ceiling only without its target-data fee is sent with the empty
      // envelope, so it cannot pause the queue on every cycle.
      const affordable = dropUnaffordableTargetData(
        resolved.map((job) => this.attachTargetData(job)),
        snapshot,
        this.config.maxTotalFeeWei,
      );
      for (const jobId of affordable.dropped) {
        logger.warn(
          { jobId, maxTotalFeeWei: this.config.maxTotalFeeWei.toString() },
          "Record with target data is over the fee ceiling; record submitted with empty target data",
        );
      }

      const deadline = Math.floor(this.now() / 1000) + this.config.deadlineSeconds;
      for (const group of planRequests(affordable.jobs, snapshot, this.config.maxTotalFeeWei)) {
        const sr = await buildSignedRequest(
          group,
          {
            channel: this.config.channel,
            requestSigner: signer.address,
            chainId: this.config.chainId,
            policyRevision: snapshot.policyRevision,
            maxTotalFeeWei: this.config.maxTotalFeeWei,
            deadline,
            maxTagsPerRecord,
          },
          signer,
        );

        if (this.config.dryRun) {
          await this.dryRun(sr);
          continue;
        }

        await store.saveSignedRequest(sr, claimId);
        created.push(sr);
      }
      return { created };
    } finally {
      await store.releaseClaim(claimId);
    }
  }

  /**
   * Check each claimed job's cast against the Farcaster app and return the
   * jobs that go on to signing (rules in the file header). Runs before
   * tagger resolution, so a hidden cast costs no Neynar call. Deferred and
   * skipped jobs leave the claim here; a job the store reports as no longer
   * under this claim is left alone and not submitted. A job that passes is
   * marked (visibility_passed_at) and never checked again.
   *
   * A check that throws counts as "unknown". Logs carry the cast hash, fid
   * and age only, never the cast text.
   */
  private async dropHiddenCasts(jobs: ClaimedJob[], claimId: string): Promise<ClaimedJob[]> {
    const settings = this.config.hiddenCasts;
    const checker = this.deps.castVisibility;
    if (!settings || !checker) return jobs;
    const { store } = this.deps;

    // A job that passed once (visible, or failed open) is not asked about
    // again: it can stay PENDING for a long time after the check (its fid has
    // no address yet, Neynar is down, the submitter is paused) and would
    // otherwise hit the API on every poll.
    const unchecked = jobs.filter((job) => !job.visibilityPassed);
    if (unchecked.length === 0) return jobs;

    const results: CastVisibility[] = [];
    for (let i = 0; i < unchecked.length; i += VISIBILITY_CONCURRENCY) {
      const chunk = unchecked.slice(i, i + VISIBILITY_CONCURRENCY);
      const checks = chunk.map((job) =>
        Promise.resolve()
          .then(() => checker.check(job.castHash))
          .catch((): CastVisibility => "unknown"),
      );
      results.push(...(await Promise.all(checks)));
    }

    const dropped = new Set<string>();
    const passed: string[] = [];
    const failedOpen: Array<{ castHash: string; fid: number; ageSeconds: number }> = [];
    for (const [i, job] of unchecked.entries()) {
      const visibility = results[i];
      metrics.castVisibilityChecks.labels({ result: visibility }).inc();
      if (visibility === "visible") {
        passed.push(job.jobId);
        continue;
      }

      // The age comes from the database (see ClaimedJob.ageSeconds).
      const ageSeconds = Math.max(0, Math.floor(job.ageSeconds));
      const context = { castHash: job.castHash, fid: job.fid, ageSeconds };

      if (ageSeconds < settings.graceSeconds) {
        const delaySeconds = recheckDelaySeconds(ageSeconds, settings);
        await store.deferJob(job.jobId, claimId, delaySeconds);
        dropped.add(job.jobId);
        logger.debug({ ...context, visibility, delaySeconds }, "Cast not confirmed shown in the Farcaster app; job deferred");
        continue;
      }

      if (visibility === "hidden") {
        if (await store.skipJob(job.jobId, claimId, SKIPPED_HIDDEN_REASON)) {
          metrics.jobsSkippedHidden.inc();
          logger.info(context, "Cast is not shown in the Farcaster app; job skipped, no record written");
        }
        dropped.add(job.jobId);
        continue;
      }

      // Unknown past the grace period: fail open.
      passed.push(job.jobId);
      failedOpen.push(context);
    }

    // Persisted before anything else happens to the job, so the pass (and the
    // fail-open count) is per job, not per cycle.
    await store.markVisibilityPassed(passed, claimId);
    for (const context of failedOpen) {
      metrics.castVisibilityFailOpen.inc();
      logger.warn(context, "Cast visibility unknown past the grace period; submitting the job");
    }
    return jobs.filter((job) => !dropped.has(job.jobId));
  }

  /**
   * Build the job's target-data envelope (ETS Target Metadata v0: title,
   * publishedAt, contentType, semanticType), validated with the vendored
   * validator. A job with no username (queued and resolved before tagcaster-u4g, or an
   * account without one) or with metadata the validator rejects gets the
   * empty envelope. Logs never include the cast text or the title.
   */
  private attachTargetData(job: ResolvedJob): ResolvedJob {
    const built = buildCastTargetData(job);
    if (built.kind === "empty" && built.reason === "invalid") {
      logger.warn(
        { jobId: job.jobId, fid: job.fid, errors: built.errors },
        "Target data failed v0 validation; record submitted with empty target data",
      );
    } else if (built.kind === "empty") {
      logger.info({ jobId: job.jobId, fid: job.fid }, "No username for cast author; record submitted with empty target data");
    }
    return { ...job, targetData: built.envelope };
  }

  /**
   * Resolve fid -> tagger for the claimed jobs.
   *
   * - unavailable (no API key, network error, 5xx/401/403/429, bad body):
   *   never counts against the job. The job only moves to the back of the
   *   claim order. If nothing in the cycle could proceed and at least one
   *   resolve was unavailable, resolution is systemically down: pause.
   * - not_found (definitive: the fid has no address): counted; the job fails
   *   only once its first not_found is `resolveFailAfterSeconds` old.
   */
  private async resolveTaggers(
    jobs: TagJob[],
  ): Promise<{ resolved: ResolvedJob[]; pause?: ClassifiedError }> {
    const { store, resolver, signer } = this.deps;
    const resolved: ResolvedJob[] = [];
    const unavailable: Array<{ jobId: string; fid: number; error: string }> = [];
    let waiting = 0;

    for (const job of jobs) {
      let tagger = job.tagger;
      let authorUsername = job.authorUsername;
      if (!tagger) {
        const result = await resolver.resolve(job.fid);
        if (result.status === "unavailable") {
          unavailable.push({ jobId: job.jobId, fid: job.fid, error: result.error });
          continue;
        }
        if (result.status === "not_found") {
          const failed = await store.noteResolveNotFound(job.jobId, result.error, this.config.resolveFailAfterSeconds);
          if (failed) metrics.jobsFailedFinal.inc();
          else waiting++;
          logger.warn(
            { jobId: job.jobId, fid: job.fid, error: result.error, failed },
            failed ? "No address for fid past the retry window; job failed" : "No address for fid yet; job retries later",
          );
          continue;
        }
        tagger = result.address;
        // The username is stored with the tagger and never looked up again
        // for this job, so a later rename cannot change its title.
        authorUsername = result.username;
        await store.setTagger(job.jobId, tagger, authorUsername);
      }
      if (tagger.toLowerCase() === signer.address.toLowerCase()) {
        await store.failJob(job.jobId, "Tagger equals the channel signer; ASSERTED attribution needs a distinct signer");
        metrics.jobsFailedFinal.inc();
        continue;
      }
      resolved.push({ ...job, tagger, authorUsername });
    }

    // Unavailable is never an attempt: only move those jobs behind the others.
    for (const u of unavailable) await store.deferResolve(u.jobId);

    if (unavailable.length > 0 && resolved.length === 0 && waiting === 0) {
      const error: ClassifiedError = {
        kind: "pause",
        name: "TaggerResolutionUnavailable",
        message: `${unavailable.length} tagger resolution(s) unavailable, none succeeded: ${unavailable[0].error}`,
      };
      logger.warn({ unavailable: unavailable.length, error: unavailable[0].error }, "Tagger resolution down; pausing");
      return { resolved, pause: error };
    }
    if (unavailable.length > 0) {
      logger.warn(
        { unavailable: unavailable.map((u) => u.fid), error: unavailable[0].error },
        "Some tagger resolutions unavailable; those jobs wait",
      );
    }
    return { resolved };
  }

  private async dryRun(sr: SignedRequest): Promise<void> {
    let simulation = "ok";
    try {
      await this.deps.chain.simulateApplyTags(sr);
    } catch (error) {
      const classified = classifyError(error);
      simulation = `${classified.kind}:${classified.name}`;
    }
    logger.info(
      {
        dryRun: true,
        requestHash: sr.requestHash,
        tagger: sr.tagger,
        // Target data by size only: the title holds cast text.
        records: sr.payload.inputs.map((i) => ({
          targetURI: i.targetURI,
          tags: i.tagStrings,
          targetDataVersion: i.targetDataVersion,
          targetDataBytes: (i.targetData.length - 2) / 2,
        })),
        simulation,
      },
      "DRY RUN: signed request not broadcast",
    );
    await this.deps.store.markDryRun(sr.jobIds);
  }
}
