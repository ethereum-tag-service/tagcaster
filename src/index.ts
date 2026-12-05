/**
 * Tagcaster Processor - Entry Point
 *
 * Layer 3 application that detects Farcaster casts with hashtags
 * and creates ETS tagging records via batch submission to ETSChannel.
 *
 * Components:
 * - FarcasterListener: Connects to Farcaster Hub, processes casts
 * - Batcher: Polls queue, submits batches, finalizes transactions
 */

import { getConfig } from "./config/index.js";
import { closeDatabase } from "./db/index.js";
import { FarcasterListener } from "./handlers/farcasterListener.js";
import { startMetricsServer, stopMetricsServer } from "./server.js";
import { startSubmitter } from "./submitter/index.js";
import { getComponentLogger } from "./utils/logger.js";

export const VERSION = "1.0.0";

const logger = getComponentLogger("Main");

let farcasterListener: FarcasterListener | null = null;
let submitterHandle: { stop: () => Promise<void> } | null = null;

async function cleanup() {
  logger.info("Starting cleanup...");

  if (submitterHandle) {
    // Waits for the running cycle, so its claim is released before the DB closes.
    try {
      await submitterHandle.stop();
    } catch (error) {
      logger.error({ error }, "Error stopping submitter");
    }
    submitterHandle = null;
  }

  try {
    await stopMetricsServer();
  } catch (error) {
    logger.error({ error }, "Error stopping metrics server");
  }

  if (farcasterListener) {
    logger.info("Cleaning up Farcaster listener...");
    try {
      await farcasterListener.stop();
      farcasterListener = null;
    } catch (error) {
      logger.error({ error }, "Error cleaning up Farcaster listener");
    }
  }

  try {
    await closeDatabase();
  } catch (error) {
    logger.error({ error }, "Error closing database");
  }

  logger.info("Cleanup complete");
}

async function main() {
  await cleanup();

  logger.info("Starting Tagcaster Processor Service");

  const config = await getConfig();

  logger.info(
    {
      env: config.env,
      chainId: config.blockchain.chainId,
    },
    "Service configuration",
  );

  try {
    // Start Farcaster listener
    if (config.services.tagcasterEnabled) {
      farcasterListener = new FarcasterListener();
      await farcasterListener.start();
      logger.info("FarcasterListener started successfully");
    } else {
      logger.info("FarcasterListener disabled (TAGCASTER_ENABLED=false)");
    }

    // Start the direct submitter (tag_jobs -> ETSChannel.applyTags)
    if (config.services.farcasterBatchingEnabled) {
      submitterHandle = await startSubmitter();
      logger.info("Direct submitter started");
    } else {
      logger.info("Submitter disabled (FARCASTER_BATCHING_ENABLED=false); jobs are queued only");
    }

    // Start metrics server (port 9092)
    startMetricsServer();

    logger.info("Tagcaster Processor Service started successfully");

    // Keep process alive until signalled, then clean up
    await new Promise<void>((resolve) => {
      const shutdown = async (signal: string) => {
        logger.info(`Received ${signal}, shutting down gracefully...`);
        await cleanup();
        resolve();
      };
      process.once("SIGINT", () => shutdown("SIGINT"));
      process.once("SIGTERM", () => shutdown("SIGTERM"));
      process.once("SIGUSR2", () => shutdown("SIGUSR2"));
    });
  } catch (error) {
    logger.error(
      {
        error: error instanceof Error ? error.message : error,
        stack: error instanceof Error ? error.stack : undefined,
      },
      "Failed to start Tagcaster Processor Service",
    );
    process.exit(1);
  }
}

main().catch((error) => {
  logger.error(
    {
      error: error instanceof Error ? error.message : error,
      stack: error instanceof Error ? error.stack : undefined,
    },
    "Uncaught error in main",
  );
  process.exit(1);
});
