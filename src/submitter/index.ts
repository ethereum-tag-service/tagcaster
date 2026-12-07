/**
 * Direct submitter runner: builds the submitter from Config and runs it in a
 * supervised loop.
 *
 * - idle: sleep pollIntervalMs
 * - progress: next cycle immediately
 * - in-flight: sleep pollIntervalMs (a tx is still unmined)
 * - paused (funds or policy error) or crash: exponential backoff 5 s -> 5 min;
 *   jobs stay PENDING
 */

import type { Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { type Config, getConfig } from "../config/index.js";
import { getChainWithHardhat } from "../utils/chainConfig.js";
import { getComponentLogger } from "../utils/logger.js";
import * as metrics from "../utils/metrics.js";
import { redactSecrets } from "../utils/redact.js";
import { createFallbackTransport } from "../utils/rpcTransport.js";
import { type CastVisibilityChecker, FarcasterAppCastVisibility } from "./castVisibility.js";
import { PolicyCache, createViemChainGateway } from "./chain.js";
import { RPC_UNAUTHORIZED, rpcAuthStatus, rpcUnauthorizedMessage } from "./errors.js";
import { NeynarTaggerResolver } from "./resolver.js";
import { PostgresSubmitterStore } from "./store.js";
import { DirectSubmitter } from "./submitter.js";
import type { TaggerResolver } from "./types.js";

const logger = getComponentLogger("SubmitterRunner");

const PAUSE_BACKOFF_INITIAL_MS = 5_000;
const PAUSE_BACKOFF_MAX_MS = 5 * 60_000;
const DEAD_LETTER_INTERVAL_MS = 15 * 60_000;
const DEAD_LETTER_MAX_AGE_SECONDS = 24 * 60 * 60;
const CLAIM_TIMEOUT_SECONDS = 600;
const RESOLVE_FAIL_AFTER_SECONDS = 24 * 60 * 60;
/**
 * A job deferred by the hidden-cast check waits as long as it is old, at
 * least MIN and at most MAX seconds (and never past the grace period): from
 * age 0, rechecks at about 5, 10, 20, 40 and 80 s, then every 60 s.
 */
const HIDDEN_CAST_RECHECK_MIN_SECONDS = 5;
const HIDDEN_CAST_RECHECK_MAX_SECONDS = 60;

/** Cycles in a row that failed or paused before the submitter counts as stalled. */
export const STALLED_AFTER_CONSECUTIVE_FAILURES = 3;
const LAST_ERROR_MAX_LENGTH = 160;

let _running = false;
let _consecutiveFailures = 0;
let _lastError: string | null = null;

export function isSubmitterRunning(): boolean {
  return _running;
}

export interface SubmitterHealth {
  running: boolean;
  /** Cycles in a row that threw or paused; 0 after any cycle that ran normally. */
  consecutiveFailures: number;
  /** True from STALLED_AFTER_CONSECUTIVE_FAILURES failures in a row: nothing is being written. */
  stalled: boolean;
  /** First line of the latest failure, secrets removed; null when the last cycle ran normally. */
  lastError: string | null;
}

export function getSubmitterHealth(): SubmitterHealth {
  return {
    running: _running,
    consecutiveFailures: _consecutiveFailures,
    stalled: _consecutiveFailures >= STALLED_AFTER_CONSECUTIVE_FAILURES,
    lastError: _lastError,
  };
}

function recordCycleFailure(summary: string): void {
  _consecutiveFailures++;
  _lastError = redactSecrets(summary.split("\n")[0]).slice(0, LAST_ERROR_MAX_LENGTH);
  metrics.submitterConsecutiveFailures.set(_consecutiveFailures);
}

function recordCycleSuccess(): void {
  _consecutiveFailures = 0;
  _lastError = null;
  metrics.submitterConsecutiveFailures.set(0);
}

export interface SubmitterLoopHandle {
  /** Request shutdown and resolve once the in-progress cycle has finished. */
  stop: () => Promise<void>;
}

/**
 * Run `runCycle` until stopped. Sleeps are cut short by stop(); a running
 * cycle is never abandoned mid-way (so its claim is released and the DB is
 * still open when it finishes).
 */
export function runSubmitterLoop(
  submitter: Pick<DirectSubmitter, "runCycle">,
  options: {
    pollIntervalMs: number;
    deadLetter?: () => Promise<number>;
    pauseBackoffInitialMs?: number;
    pauseBackoffMaxMs?: number;
    deadLetterIntervalMs?: number;
  },
): SubmitterLoopHandle {
  const initialBackoff = options.pauseBackoffInitialMs ?? PAUSE_BACKOFF_INITIAL_MS;
  const maxBackoff = options.pauseBackoffMaxMs ?? PAUSE_BACKOFF_MAX_MS;
  const deadLetterInterval = options.deadLetterIntervalMs ?? DEAD_LETTER_INTERVAL_MS;
  let stopping = false;
  let wake: (() => void) | null = null;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      // stop() may have arrived while a cycle was running: do not start a sleep.
      if (stopping) {
        resolve();
        return;
      }
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        wake = null;
        resolve();
      }
      wake = done;
    });

  const loop = async () => {
    let backoffMs = initialBackoff;
    let lastDeadLetter = Date.now();

    while (!stopping) {
      try {
        const result = await submitter.runCycle();
        if (result.kind === "paused") {
          metrics.submitterPaused.set(1);
          recordCycleFailure(
            result.error.name === RPC_UNAUTHORIZED ? result.error.message : `paused: ${result.error.name}`,
          );
          logger.warn({ error: result.error.name, backoffMs }, "Submitter paused; retrying after backoff");
          await sleep(backoffMs);
          backoffMs = Math.min(backoffMs * 2, maxBackoff);
          continue;
        }

        metrics.submitterPaused.set(0);
        recordCycleSuccess();
        backoffMs = initialBackoff;

        if (options.deadLetter && Date.now() - lastDeadLetter > deadLetterInterval) {
          lastDeadLetter = Date.now();
          const n = await options.deadLetter();
          if (n > 0) logger.warn({ deadLettered: n }, "Dead-lettered stale jobs");
        }

        if (result.kind !== "progress") await sleep(options.pollIntervalMs);
      } catch (error) {
        metrics.batcherRestarts.inc();
        const detail = error instanceof Error ? error.message : String(error);
        // Thrown outside a classified call (for example a policy read): name a rejected RPC key here too.
        const authStatus = rpcAuthStatus(error);
        if (authStatus) {
          const summary = rpcUnauthorizedMessage(authStatus);
          metrics.submitterPaused.set(1);
          recordCycleFailure(summary);
          logger.error(
            { error: RPC_UNAUTHORIZED, detail, backoffMs, consecutiveFailures: _consecutiveFailures },
            `${summary}. Nothing is written until then; retrying after backoff`,
          );
        } else {
          recordCycleFailure(detail);
          logger.error(
            { error: detail, backoffMs, consecutiveFailures: _consecutiveFailures },
            "Submitter cycle failed; retrying after backoff",
          );
        }
        await sleep(backoffMs);
        backoffMs = Math.min(backoffMs * 2, maxBackoff);
      }
    }
    logger.info("Submitter loop stopped");
  };

  const finished = loop().catch((error) => {
    logger.error({ error: error instanceof Error ? error.message : String(error) }, "Submitter loop fatal error");
  });

  return {
    stop: async () => {
      stopping = true;
      wake?.();
      await finished;
    },
  };
}

export async function createDirectSubmitter(
  config: Config,
  overrides: { resolver?: TaggerResolver; castVisibility?: CastVisibilityChecker } = {},
): Promise<DirectSubmitter> {
  const channel = config.services.tagcasterChannelAddress as Address | undefined;
  if (!channel) throw new Error("TAGCASTER_CHANNEL_ADDRESS is required for the direct submitter");

  const chain = getChainWithHardhat(config.blockchain.chainId);
  const signerAccount = privateKeyToAccount(config.submitter.signerPrivateKey);
  const submitterAccount = privateKeyToAccount(config.submitter.submitterPrivateKey);
  const gateway = await createViemChainGateway(channel, {
    chain,
    transport: createFallbackTransport(config.blockchain.chainId, config.blockchain.rpcUrl),
    account: submitterAccount,
    dryRun: config.services.farcasterDryRun,
  });

  logger.info(
    {
      channel,
      chainId: config.blockchain.chainId,
      signer: signerAccount.address,
      submitter: submitterAccount.address,
      maxTotalFeeWei: config.submitter.maxTotalFeeWei.toString(),
      deadlineSeconds: config.submitter.deadlineSeconds,
      dryRun: config.services.farcasterDryRun,
      skipHiddenCasts: config.submitter.skipHiddenCasts,
      hiddenCastGraceSeconds: config.submitter.hiddenCastGraceSeconds,
      hiddenCastRecheckMinSeconds: HIDDEN_CAST_RECHECK_MIN_SECONDS,
      hiddenCastRecheckMaxSeconds: HIDDEN_CAST_RECHECK_MAX_SECONDS,
      farcasterAppApiUrl: config.services.farcasterAppApiUrl,
    },
    "Direct submitter configured",
  );

  return new DirectSubmitter(
    {
      channel,
      chainId: config.blockchain.chainId,
      maxTotalFeeWei: config.submitter.maxTotalFeeWei,
      deadlineSeconds: config.submitter.deadlineSeconds,
      claimLimit: config.batching.maxCasts,
      receiptTimeoutMs: config.submitter.receiptTimeoutMs,
      claimTimeoutSeconds: CLAIM_TIMEOUT_SECONDS,
      resolveFailAfterSeconds: RESOLVE_FAIL_AFTER_SECONDS,
      dryRun: config.services.farcasterDryRun,
      ...(config.submitter.skipHiddenCasts
        ? {
            hiddenCasts: {
              graceSeconds: config.submitter.hiddenCastGraceSeconds,
              recheckMinSeconds: HIDDEN_CAST_RECHECK_MIN_SECONDS,
              recheckMaxSeconds: HIDDEN_CAST_RECHECK_MAX_SECONDS,
            },
          }
        : {}),
    },
    {
      store: new PostgresSubmitterStore(),
      // Built only when the check is on: off means no client and no API calls.
      ...(config.submitter.skipHiddenCasts
        ? {
            castVisibility:
              overrides.castVisibility ?? new FarcasterAppCastVisibility(config.services.farcasterAppApiUrl),
          }
        : {}),
      chain: gateway,
      policy: new PolicyCache(() => gateway.readPolicy(channel)),
      resolver: overrides.resolver ?? new NeynarTaggerResolver(config.services.neynarApiKey),
      signer: {
        address: signerAccount.address,
        sign: (typedData) => signerAccount.signTypedData(typedData),
      },
    },
  );
}

/** Start the supervised submitter loop. Call `stop()` for graceful shutdown. */
export async function startSubmitter(): Promise<SubmitterLoopHandle> {
  if (_running) {
    logger.warn("Submitter already running, ignoring duplicate start");
    return { stop: async () => {} };
  }

  const config = await getConfig();
  const submitter = await createDirectSubmitter(config);
  const store = new PostgresSubmitterStore();
  _running = true;
  metrics.batcherRunning.set(1);

  const handle = runSubmitterLoop(submitter, {
    pollIntervalMs: config.batching.pollIntervalMs,
    // Path-specific dead-letter: never open-request jobs or unclaimed PENDING jobs.
    deadLetter: () => store.deadLetterStale(DEAD_LETTER_MAX_AGE_SECONDS),
  });

  logger.info("Direct submitter started");
  return {
    stop: async () => {
      logger.info("Direct submitter stopping; waiting for the running cycle");
      await handle.stop();
      _running = false;
      metrics.batcherRunning.set(0);
    },
  };
}
