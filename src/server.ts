/**
 * Tagcaster Metrics Server
 *
 * HTTP server exposing Prometheus metrics and health check endpoints.
 * Runs on port 9092 (separate from ETS TP which uses 9091).
 *
 * Endpoints:
 * - GET /metrics - Prometheus-formatted metrics
 * - GET /health  - Health check including batcher status
 */

import type { Server } from "node:http";
import express from "express";
import { getSubmitterHealth } from "./submitter/index.js";
import { getConfig } from "./config/index.js";
import { getTagJobStore } from "./stores/index.js";
import { getComponentLogger } from "./utils/logger.js";
import {
  batcherRunning,
  jobsOldestPendingAge,
  jobsPending,
  jobsSubmitted,
  metricsStale,
  registry,
} from "./utils/metrics.js";

const logger = getComponentLogger("MetricsServer");

const METRICS_PORT = 9092;
const QUEUE_DEPTH_POLL_INTERVAL_MS = 10_000;
const MAX_CONSECUTIVE_FAILURES = 3;

let pollIntervalId: ReturnType<typeof setInterval> | null = null;
let httpServer: Server | null = null;
let consecutiveFailures = 0;

async function updateQueueDepthMetrics(): Promise<void> {
  try {
    const store = getTagJobStore();

    const [pendingCount, submittedCount, oldestPendingAge] = await Promise.all([
      store.countByStatus("PENDING"),
      store.countByStatus("SUBMITTED"),
      store.getOldestPendingAgeSeconds(),
    ]);

    jobsPending.set(pendingCount);
    jobsSubmitted.set(submittedCount);
    jobsOldestPendingAge.set(oldestPendingAge);

    consecutiveFailures = 0;
    metricsStale.set(0);
    logger.debug({ pendingCount, submittedCount, oldestPendingAge }, "Queue depth metrics updated");
  } catch (error) {
    consecutiveFailures++;
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error(
      { error: errorMessage, consecutiveFailures, maxFailures: MAX_CONSECUTIVE_FAILURES },
      "Failed to update queue depth metrics",
    );

    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      metricsStale.set(1);
      logger.warn({ consecutiveFailures }, "Queue depth metrics are stale - database may be unavailable");
    }
  }
}

export function startMetricsServer(): void {
  const app = express();

  app.get("/metrics", async (_req, res) => {
    try {
      res.set("Content-Type", registry.contentType);
      res.end(await registry.metrics());
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error({ error: errorMessage }, "Failed to generate metrics");
      res.status(500).end("Error generating metrics");
    }
  });

  app.get("/health", async (_req, res) => {
    try {
      const config = await getConfig();

      if (!config.services.farcasterBatchingEnabled) {
        res.status(200).json({
          status: "ok",
          batcher: { running: false, status: "DISABLED" },
        });
        return;
      }

      const { running, consecutiveFailures, stalled, lastError } = getSubmitterHealth();
      batcherRunning.set(running ? 1 : 0);

      // Not running, or every recent cycle failed or paused: nothing is being written.
      const healthy = running && !stalled;

      res.status(healthy ? 200 : 503).json({
        status: healthy ? "ok" : "degraded",
        batcher: { running, consecutiveFailures, ...(lastError ? { lastError } : {}) },
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error({ error: errorMessage }, "Health check failed");
      res.status(500).json({
        status: "error",
        error: errorMessage,
      });
    }
  });

  httpServer = app.listen(METRICS_PORT, () => {
    logger.info({ port: METRICS_PORT }, "Metrics server listening");
  });

  httpServer.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") {
      logger.error({ port: METRICS_PORT }, "Metrics server port already in use");
    } else {
      logger.error({ error: error.message, code: error.code }, "Metrics server error");
    }
  });

  updateQueueDepthMetrics();
  pollIntervalId = setInterval(updateQueueDepthMetrics, QUEUE_DEPTH_POLL_INTERVAL_MS);
  logger.info({ intervalMs: QUEUE_DEPTH_POLL_INTERVAL_MS }, "Queue depth metrics polling started");
}

export async function stopMetricsServer(): Promise<void> {
  if (pollIntervalId) {
    clearInterval(pollIntervalId);
    pollIntervalId = null;
    logger.info("Queue depth metrics polling stopped");
  }

  return new Promise((resolve) => {
    if (httpServer) {
      httpServer.close(() => {
        logger.info("Metrics server stopped");
        httpServer = null;
        resolve();
      });
    } else {
      resolve();
    }
  });
}
