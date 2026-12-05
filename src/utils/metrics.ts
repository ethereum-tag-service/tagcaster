/**
 * Prometheus Metrics Definitions
 *
 * Metrics for the Tagcaster direct submitter. All metrics follow Prometheus naming conventions:
 * - Counters use `_total` suffix
 * - Names use underscores (not dots)
 * - Prefix `ets_tc_` for namespace
 *
 * "Batch" metrics count signed requests (one applyTags tx per request).
 */

import { Counter, Gauge, Histogram, Registry } from "prom-client";

// Create a dedicated registry for ETS metrics
// This allows us to collect default metrics separately if needed
export const registry = new Registry();

// ============================================================================
// Job Queue Metrics
// ============================================================================

/**
 * Total jobs enqueued (Counter)
 * Incremented in TagJobStore.enqueue() when a new job is created
 */
export const jobsEnqueued = new Counter({
  name: "ets_tc_jobs_enqueued_total",
  help: "Total jobs enqueued for batch processing",
  registers: [registry],
});

/**
 * Current pending job count (Gauge)
 * Updated periodically via queue depth polling
 */
export const jobsPending = new Gauge({
  name: "ets_tc_jobs_pending",
  help: "Current number of pending jobs awaiting batch assignment",
  registers: [registry],
});

/**
 * Current submitted job count (Gauge)
 * Jobs that have been submitted to chain but not yet confirmed
 * Updated periodically via queue depth polling
 */
export const jobsSubmitted = new Gauge({
  name: "ets_tc_jobs_submitted",
  help: "Current number of submitted jobs awaiting confirmation",
  registers: [registry],
});

/**
 * Age of oldest pending job in seconds (Gauge)
 * Useful for detecting stuck jobs or processing delays
 * Updated periodically via queue depth polling
 */
export const jobsOldestPendingAge = new Gauge({
  name: "ets_tc_jobs_oldest_pending_age_seconds",
  help: "Age of oldest pending job in seconds (0 if no pending jobs)",
  registers: [registry],
});

/**
 * Metrics staleness indicator (Gauge)
 * Set to 1 when queue depth polling fails repeatedly, indicating stale metrics.
 * Operators should alert on this value being 1.
 */
export const metricsStale = new Gauge({
  name: "ets_tc_metrics_stale",
  help: "Set to 1 when metrics polling is failing (queue metrics may be stale)",
  registers: [registry],
});

/**
 * Database query failures (Counter)
 * Incremented when database operations fail.
 * Labels: operation (claimForBatch, countByStatus, etc.)
 */
export const dbQueryFailures = new Counter({
  name: "ets_tc_db_query_failures_total",
  help: "Total database query failures",
  labelNames: ["operation"] as const,
  registers: [registry],
});

/**
 * Batcher workflow running status (Gauge)
 * Set to 1 when TagBatcherWorkflow singleton is running, 0 otherwise.
 * Operators should alert when this value is 0.
 */
export const batcherRunning = new Gauge({
  name: "ets_tc_batcher_running",
  help: "Set to 1 when TagBatcherWorkflow singleton is running",
  registers: [registry],
});

/**
 * Batcher watchdog restart count (Counter)
 * Incremented each time the watchdog restarts the batcher workflow.
 */
export const batcherRestarts = new Counter({
  name: "ets_tc_batcher_restarts_total",
  help: "Total times watchdog restarted the batcher workflow",
  registers: [registry],
});

/**
 * Total jobs confirmed (Counter)
 * Incremented in TagJobStore.markConfirmed()
 */
export const jobsCompleted = new Counter({
  name: "ets_tc_jobs_completed_total",
  help: "Total jobs confirmed on-chain",
  registers: [registry],
});

/**
 * Total jobs permanently failed (Counter)
 * Incremented by the direct submitter when it fails a job
 */
export const jobsFailedFinal = new Counter({
  name: "ets_tc_jobs_failed_final_total",
  help: "Total jobs permanently failed",
  registers: [registry],
});

/**
 * Total jobs skipped because the cast is not shown in the Farcaster app (Counter)
 * Incremented by the direct submitter when it finishes a job as SKIPPED.
 * These are not failures and never count in ets_tc_jobs_failed_final_total.
 */
export const jobsSkippedHidden = new Counter({
  name: "ets_tc_jobs_skipped_hidden_total",
  help: "Total jobs finished without a record because the cast is not shown in the Farcaster app",
  registers: [registry],
});

/**
 * Cast visibility checks against the Farcaster app API (Counter)
 * Labels: result (visible, hidden, unknown). A run of "unknown" means the API
 * is failing, rate-limiting or has changed shape.
 */
export const castVisibilityChecks = new Counter({
  name: "ets_tc_cast_visibility_checks_total",
  help: "Cast visibility checks against the Farcaster app API, by result",
  labelNames: ["result"] as const,
  registers: [registry],
});

/**
 * Jobs submitted without a visibility answer (Counter)
 * Incremented when a job at or past the grace period is submitted although
 * its last check was "unknown" (fail open).
 */
export const castVisibilityFailOpen = new Counter({
  name: "ets_tc_cast_visibility_fail_open_total",
  help: "Jobs submitted past the grace period with cast visibility unknown",
  registers: [registry],
});

// ============================================================================
// Batch Metrics
// ============================================================================

/**
 * Direct submitter paused (Gauge)
 * 1 while funds or policy errors block submission (jobs stay PENDING), 0 otherwise
 */
export const submitterPaused = new Gauge({
  name: "ets_tc_submitter_paused",
  help: "1 while the direct submitter is paused on a funds or policy error",
  registers: [registry],
});

/**
 * Submitter cycles in a row that threw or paused (Gauge)
 * 0 after any cycle that ran normally; /health is degraded from 3
 */
export const submitterConsecutiveFailures = new Gauge({
  name: "ets_tc_submitter_consecutive_failures",
  help: "Submitter cycles in a row that failed or paused; 0 after a normal cycle",
  registers: [registry],
});

/**
 * Total batches submitted (Counter)
 * Incremented when a batch is submitted to the chain
 */
export const batchesSubmitted = new Counter({
  name: "ets_tc_batches_submitted_total",
  help: "Total batches submitted to chain",
  registers: [registry],
});

/**
 * Jobs per batch (Histogram)
 * Observed in batch submission to track batch efficiency
 */
export const batchSize = new Histogram({
  name: "ets_tc_batch_size",
  help: "Number of jobs per batch",
  buckets: [1, 2, 5, 10, 15, 20],
  registers: [registry],
});

/**
 * Tags per batch (Histogram)
 * Observed in batch submission to correlate with gas usage
 */
export const batchTags = new Histogram({
  name: "ets_tc_batch_tags",
  help: "Total tags per batch",
  buckets: [5, 10, 20, 30, 40, 50, 60],
  registers: [registry],
});

// ============================================================================
// Transaction Metrics
// ============================================================================

/**
 * Transaction confirmation time in milliseconds (Histogram)
 * Measured from submission to receipt confirmation
 */
export const txConfirmationTime = new Histogram({
  name: "ets_tc_tx_confirmation_time_ms",
  help: "Transaction confirmation time in milliseconds",
  buckets: [1000, 5000, 10000, 30000, 60000, 120000],
  registers: [registry],
});

/**
 * Total reverted transactions (Counter)
 * Incremented when transaction receipt shows reverted status
 */
export const txReverted = new Counter({
  name: "ets_tc_tx_reverted_total",
  help: "Total reverted transactions",
  registers: [registry],
});

// ============================================================================
// RPC Transport Metrics
// ============================================================================

/**
 * RPC configuration issues (Gauge)
 * Set to 1 when there's a configuration problem that should be alerted on.
 * Labels: issue (public_fallback, invalid_api_key, unsupported_chain)
 */
export const rpcConfigIssue = new Gauge({
  name: "ets_tc_rpc_config_issue",
  help: "RPC configuration issue detected (1 = issue present)",
  labelNames: ["issue"] as const,
  registers: [registry],
});
