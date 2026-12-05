/**
 * Farcaster Hub Connection Manager
 *
 * Manages gRPC connection to Farcaster Hub with:
 * - SSL/insecure connection handling based on hub URL
 * - Automatic reconnection with exponential backoff
 * - Force reconnect capability for stale stream recovery
 * - Event stream subscription with abort signal support
 */

import {
  type HubEvent,
  HubEventType,
  type HubRpcClient,
  createDefaultMetadataKeyInterceptor,
  getInsecureHubRpcClient,
  getSSLHubRpcClient,
} from "@farcaster/hub-nodejs";
import { getComponentLogger } from "../utils/logger.js";

const logger = getComponentLogger("FarcasterConnection");

// Reconnection configuration
export const INITIAL_BACKOFF_MS = 1000;
export const MAX_BACKOFF_MS = 60000;
export const BACKOFF_MULTIPLIER = 2;

/**
 * Configuration for Farcaster Hub connection
 */
export interface FarcasterConnectionConfig {
  hubUrl: string;
  apiKey?: string;
  /**
   * Persisted hub cursor. When set, each subscription resumes with fromId at
   * the last handled event id (redelivering it; tag_jobs dedupes), and the id
   * of each successfully handled event is saved every `cursorFlushMs`.
   */
  cursor?: { load: () => Promise<number | undefined>; save: (eventId: number) => Promise<void> };
  /** Default: 5000 ms. */
  cursorFlushMs?: number;
}

/**
 * Callbacks for connection events
 */
export interface ConnectionCallbacks {
  onEvent: (event: HubEvent) => Promise<void>;
  onConnected?: () => void;
  onDisconnected?: () => void;
  onError?: (error: Error) => void;
}

/**
 * Normalize Hub URL and determine if SSL is required
 */
export function normalizeHubUrl(rawHubUrl: string): { hubUrl: string; useSSL: boolean } {
  const hubUrl = rawHubUrl.trim();
  const lower = hubUrl.toLowerCase();
  const isLocal = lower.startsWith("localhost") || lower.startsWith("127.0.0.1") || lower.startsWith("0.0.0.0");

  const hasPort = /:\d+$/.test(hubUrl);
  const needsPort = (lower.includes("pinata") || lower.includes("neynar")) && !hasPort;
  const normalizedHubUrl = needsPort ? `${hubUrl}:443` : hubUrl;

  return {
    hubUrl: normalizedHubUrl,
    useSSL: !isLocal,
  };
}

/**
 * Manages connection to Farcaster Hub with automatic reconnection
 */
export class FarcasterConnection {
  private hubClient: HubRpcClient | null = null;
  private isRunning = false;
  private abortController: AbortController | null = null;
  /** Id of the last event whose callback succeeded. */
  private lastHandledId: number | undefined;
  private savedId: number | undefined;
  private cursorTimer: NodeJS.Timeout | null = null;

  constructor(
    private config: FarcasterConnectionConfig,
    private callbacks: ConnectionCallbacks,
  ) {}

  /**
   * Start the connection and subscription loop
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      logger.warn("Connection is already running");
      return;
    }

    this.isRunning = true;
    this.abortController = new AbortController();

    logger.info({ hubUrl: this.config.hubUrl }, "Starting Farcaster connection");

    if (this.config.cursor) {
      this.lastHandledId = await this.config.cursor.load();
      this.savedId = this.lastHandledId;
      logger.info({ fromId: this.lastHandledId }, "Loaded hub cursor");
      this.cursorTimer = setInterval(() => {
        this.flushCursor().catch((error) => logger.error({ error }, "Failed to save hub cursor"));
      }, this.config.cursorFlushMs ?? 5000);
    }

    // Run subscription loop (runs in background)
    this.runSubscriptionLoop().catch((error) => {
      logger.error({ error }, "Subscription loop failed");
      this.callbacks.onError?.(error instanceof Error ? error : new Error(String(error)));
    });
  }

  /**
   * Stop the connection and cleanup
   */
  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    logger.info("Stopping Farcaster connection...");
    this.isRunning = false;

    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    if (this.hubClient) {
      this.hubClient.close();
      this.hubClient = null;
    }

    if (this.cursorTimer) {
      clearInterval(this.cursorTimer);
      this.cursorTimer = null;
    }
    try {
      await this.flushCursor();
    } catch (error) {
      logger.error({ error }, "Failed to save hub cursor on stop");
    }

    this.callbacks.onDisconnected?.();
    logger.info("Farcaster connection stopped");
  }

  /** Save the last handled event id if it moved since the last save. */
  async flushCursor(): Promise<void> {
    const id = this.lastHandledId;
    if (!this.config.cursor || id === undefined || id === this.savedId) return;
    await this.config.cursor.save(id);
    this.savedId = id;
  }

  /** Last successfully handled hub event id (for tests and health). */
  getLastHandledId(): number | undefined {
    return this.lastHandledId;
  }

  /**
   * Force reconnection (for stale stream recovery)
   *
   * The key insight: the `for await (const event of stream)` iterator won't exit
   * just because we close the hubClient. We need to abort the controller to break
   * out of the iterator, then create a fresh one for the next connection attempt.
   */
  forceReconnect(): void {
    logger.warn("Forcing reconnection");

    // Abort current stream iteration - this breaks out of the for-await loop
    if (this.abortController) {
      this.abortController.abort();
    }

    // Close the hub client
    if (this.hubClient) {
      this.hubClient.close();
      this.hubClient = null;
    }

    // Create fresh abort controller for next connection attempt
    // (do this after aborting so the subscription loop can continue)
    this.abortController = new AbortController();
  }

  /**
   * Check if connection is active
   */
  isConnected(): boolean {
    return this.isRunning && this.hubClient !== null;
  }

  /**
   * Main subscription loop with automatic reconnection
   */
  private async runSubscriptionLoop(): Promise<void> {
    let backoffMs = INITIAL_BACKOFF_MS;

    while (this.isRunning) {
      try {
        logger.info("Entering connectAndSubscribe...");
        await this.connectAndSubscribe();
        // If we get here, stream ended normally (which shouldn't happen)
        logger.warn("Stream ended without error - will reconnect");
        backoffMs = INITIAL_BACKOFF_MS; // Reset on clean exit
      } catch (error: any) {
        // Check if this was a forced reconnection (abort signal)
        const isAbortError =
          error?.name === "AbortError" ||
          error?.code === "CANCELLED" ||
          error?.message?.includes("aborted") ||
          error?.message?.includes("CANCELLED");

        if (isAbortError && this.isRunning) {
          // This was a forced reconnect, not a shutdown
          logger.info("Stream aborted for reconnection - reconnecting immediately");
          backoffMs = INITIAL_BACKOFF_MS; // No backoff for forced reconnects
        } else if (!this.isRunning) {
          // Normal shutdown
          logger.info("Subscription loop exiting - connection stopped");
          break;
        } else {
          // Actual error - use backoff
          logger.error({ error: error?.message || error, backoffMs }, "Hub connection error, will retry...");
          this.callbacks.onError?.(error instanceof Error ? error : new Error(String(error)));
        }
      }

      // Only continue if we're still running
      if (!this.isRunning) {
        break;
      }

      // Wait before reconnecting (skip for forced reconnects with reset backoff)
      if (backoffMs > INITIAL_BACKOFF_MS) {
        logger.info({ backoffMs }, "Waiting before reconnect...");
        await this.sleep(backoffMs);
      }

      backoffMs = Math.min(backoffMs * BACKOFF_MULTIPLIER, MAX_BACKOFF_MS);

      // Clean up old client if still exists
      if (this.hubClient) {
        this.hubClient.close();
        this.hubClient = null;
      }
    }

    logger.info("Subscription loop terminated");
  }

  /**
   * Connect to Hub and process events
   */
  private async connectAndSubscribe(): Promise<void> {
    const { hubUrl: normalizedUrl, useSSL } = normalizeHubUrl(this.config.hubUrl);
    const apiKey = this.config.apiKey;

    logger.info({ hubUrl: normalizedUrl, ssl: useSSL, hasApiKey: !!apiKey }, "Connecting to Farcaster Hub...");

    // Create Hub client
    // Note: Farcaster Hub can send large initial sync messages (~1.75GB)
    // We set the limit to max int32 (2GB - 1 byte) to accommodate this
    const grpcMaxMessageSize = 2 * 1024 * 1024 * 1024 - 1; // Max int32: 2,147,483,647

    if (useSSL) {
      const options = apiKey
        ? {
            interceptors: [createDefaultMetadataKeyInterceptor("x-api-key", apiKey)],
            "grpc.max_receive_message_length": grpcMaxMessageSize,
          }
        : {
            "grpc.max_receive_message_length": grpcMaxMessageSize,
          };
      this.hubClient = getSSLHubRpcClient(normalizedUrl, options);
    } else {
      this.hubClient = getInsecureHubRpcClient(normalizedUrl, {
        "grpc.max_receive_message_length": grpcMaxMessageSize,
      });
    }

    // Wait for connection
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15000;
      this.hubClient!.$.waitForReady(deadline, (error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });

    logger.info("Connected to Farcaster Hub");
    this.callbacks.onConnected?.();

    // Subscribe to events
    const fromId = this.lastHandledId;
    const subscribeResult = await this.hubClient.subscribe({
      eventTypes: [HubEventType.MERGE_MESSAGE],
      ...(fromId !== undefined ? { fromId } : {}),
    });
    if (fromId !== undefined) logger.info({ fromId }, "Resuming hub subscription from cursor");

    if (subscribeResult.isErr()) {
      throw new Error(`Failed to subscribe: ${subscribeResult.error.message}`);
    }

    const stream = subscribeResult.value;
    logger.info("Subscription active - listening for events...");

    // Process events with abort signal support
    // The key challenge: `for await` blocks waiting for next event, so abort checks
    // inside the loop don't help when the stream is stale. We use Promise.race
    // to make the iterator interruptible.
    //
    // IMPORTANT: We must clean up the abort listener after each iteration to prevent
    // a memory leak. Each unresolved Promise.race loser keeps its abort listener
    // attached to the AbortSignal (~10 events/sec × 3600s × ~1KB/listener ≈ 36 MB/hr).
    const iterator = stream[Symbol.asyncIterator]();

    while (true) {
      // Create an abort-aware promise with cleanup to prevent memory leaks.
      const { promise: abortPromise, cleanup: cleanupAbort } = this.createAbortPromise();

      // Race between next event and abort signal
      let result: IteratorResult<HubEvent>;
      try {
        result = await Promise.race([iterator.next(), abortPromise]);
        // iterator.next() won — clean up the abort listener to prevent memory leak
        cleanupAbort();
      } catch (error: any) {
        if (error?.message?.includes("aborted")) {
          // Abort listener fired — { once: true } already removed it
          logger.info("Abort signal received - breaking out of stream");
          throw error; // Let subscription loop handle reconnection
        }
        // Non-abort error (e.g. gRPC transport) — clean up the orphaned abort listener
        cleanupAbort();
        throw error;
      }

      if (result.done) {
        logger.warn("Stream ended unexpectedly - will trigger reconnect");
        break;
      }

      try {
        await this.callbacks.onEvent(result.value);
      } catch (error) {
        // Do not advance the cursor past an unhandled event. With a cursor,
        // reconnect (with backoff) and resume from the last handled id.
        logger.error({ error, eventId: result.value.id }, "Error in event callback");
        if (this.config.cursor) throw error;
        continue;
      }
      this.lastHandledId = result.value.id;
    }
  }

  /**
   * Create an abort-aware promise with a cleanup function.
   *
   * Returns a promise that rejects on abort, plus a cleanup function that
   * removes the abort listener. The caller MUST call cleanup() when the
   * abort promise is not the one that settled the race — otherwise the
   * listener leaks.
   */
  private createAbortPromise(): { promise: Promise<never>; cleanup: () => void } {
    const signal = this.abortController?.signal;

    if (!signal) {
      return {
        promise: Promise.reject(new Error("No abort controller — connection shutting down")),
        cleanup: () => {},
      };
    }

    let onAbort: (() => void) | undefined;

    const promise = new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(new Error("Stream aborted for reconnection"));
        return;
      }
      onAbort = () => reject(new Error("Stream aborted for reconnection"));
      signal.addEventListener("abort", onAbort, { once: true });
    });

    const cleanup = () => {
      if (onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    return { promise, cleanup };
  }

  /**
   * Sleep helper
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
