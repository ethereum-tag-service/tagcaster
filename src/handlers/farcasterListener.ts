/**
 * Farcaster Cast Event Listener (Orchestrator)
 *
 * Thin orchestrator that wires together the modular components:
 * - FarcasterConnection: Hub connection with auto-reconnection
 * - StreamHealthMonitor: Stale stream detection and Discord alerts
 * - CastProcessor: Hashtag extraction and direct processing
 */

import { type Config, getConfig } from "../config/index.js";
import { PostgresHubCursorStore } from "../stores/HubCursorStore.js";
import { getComponentLogger } from "../utils/logger.js";
import { CastProcessor, type CastProcessorConfig } from "./castProcessor.js";
import { FarcasterConnection, type FarcasterConnectionConfig } from "./farcasterConnection.js";
import { type HealthStatus, StreamHealthMonitor } from "./streamHealthMonitor.js";

const logger = getComponentLogger("FarcasterListener");

export class FarcasterListener {
  private connection: FarcasterConnection | null = null;
  private healthMonitor: StreamHealthMonitor | null = null;
  private castProcessor: CastProcessor | null = null;
  private isRunning = false;
  private config: Config | null = null;

  async start(): Promise<void> {
    if (this.isRunning) {
      logger.warn("Farcaster listener is already running");
      return;
    }

    try {
      this.config = await getConfig();

      // Check if Tagcaster is enabled
      if (!this.config.services.tagcasterEnabled) {
        logger.info("Tagcaster is disabled, not starting Farcaster listener");
        return;
      }

      // Validate required configuration
      if (!this.config.services.tagcasterChannelAddress) {
        throw new Error("TAGCASTER_CHANNEL_ADDRESS is required when TAGCASTER_ENABLED=true");
      }

      // Initialize CastProcessor (enqueues raw casts; the submitter resolves taggers)
      const processorConfig: CastProcessorConfig = {};
      this.castProcessor = new CastProcessor(processorConfig, {
        onJobProcessed: () => this.healthMonitor?.recordWorkflow(),
        onEventProcessed: () => this.healthMonitor?.recordEvent(),
      });

      // Initialize StreamHealthMonitor
      this.healthMonitor = new StreamHealthMonitor(
        {
          onStaleStream: () => this.connection?.forceReconnect(),
          getProcessedCastsCount: () => this.castProcessor?.getProcessedCastsCount() ?? 0,
        },
        this.config.env,
      );

      // Initialize FarcasterConnection (hubUrl has default in getConfig)
      const connectionConfig: FarcasterConnectionConfig = {
        hubUrl: this.config.services.farcasterHubUrl ?? "hub-grpc-api.neynar.com",
        apiKey: this.config.services.neynarApiKey,
        cursor: new PostgresHubCursorStore(),
      };
      this.connection = new FarcasterConnection(connectionConfig, {
        onEvent: async (event) => this.castProcessor?.processEvent(event),
      });

      this.isRunning = true;

      logger.info(
        {
          hubUrl: this.config.services.farcasterHubUrl,
          channelAddress: this.config.services.tagcasterChannelAddress,
          hasNeynarKey: !!this.config.services.neynarApiKey,
        },
        "Starting Farcaster listener",
      );

      // Start all components
      this.castProcessor.start();
      this.healthMonitor.start();
      await this.connection.start();

      logger.info("Farcaster listener started successfully");
    } catch (error) {
      logger.error({ error }, "Failed to start Farcaster listener");
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    logger.info("Stopping Farcaster listener...");
    this.isRunning = false;

    // Stop all components
    this.healthMonitor?.stop();
    this.castProcessor?.stop();
    await this.connection?.stop();

    logger.info(
      {
        eventsProcessed: this.healthMonitor?.getEventsProcessed() ?? 0,
        workflowsStarted: this.healthMonitor?.getWorkflowsStarted() ?? 0,
      },
      "Farcaster listener stopped",
    );
  }

  /** Get health status for monitoring */
  getHealth(): HealthStatus {
    return (
      this.healthMonitor?.getHealth(this.isRunning) ?? {
        isRunning: this.isRunning,
        lastEventTime: null,
        timeSinceLastEventMs: null,
        eventsProcessed: 0,
        workflowsStarted: 0,
        processedCastsCount: 0,
      }
    );
  }
}
