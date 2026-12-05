/**
 * Stream Health Monitor
 *
 * Monitors stream health and triggers alerts/reconnections when stale.
 * Features: periodic watchdog, Discord alerts, rate-limited alerting.
 */

import { getComponentLogger } from "../utils/logger.js";

const logger = getComponentLogger("StreamHealthMonitor");

// Configuration constants
const STALE_STREAM_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes without events = stale
const WATCHDOG_INTERVAL_MS = 60 * 1000; // Check every 60 seconds
const DISCORD_ALERT_THRESHOLD = 3; // Alert after 3 consecutive stale detections
const DISCORD_RATE_LIMIT_MS = 60 * 60 * 1000; // Max one alert per hour

export interface HealthStatus {
  isRunning: boolean;
  lastEventTime: number | null;
  timeSinceLastEventMs: number | null;
  eventsProcessed: number;
  workflowsStarted: number;
  processedCastsCount: number;
}

export interface HealthMonitorCallbacks {
  onStaleStream: () => void;
  getProcessedCastsCount: () => number;
}

export class StreamHealthMonitor {
  private lastEventTime: number | null = null;
  private eventsProcessed = 0;
  private workflowsStarted = 0;
  private watchdogInterval: NodeJS.Timeout | null = null;
  private consecutiveStaleDetections = 0;
  private lastDiscordAlertTime: number | null = null;

  constructor(
    private callbacks: HealthMonitorCallbacks,
    private env?: string,
  ) {}

  start(): void {
    if (this.watchdogInterval) return;

    logger.info(
      { intervalMs: WATCHDOG_INTERVAL_MS, staleThresholdMs: STALE_STREAM_THRESHOLD_MS },
      "Starting stale stream watchdog",
    );

    this.watchdogInterval = setInterval(() => this.checkStreamHealth(), WATCHDOG_INTERVAL_MS);
  }

  stop(): void {
    if (this.watchdogInterval) {
      clearInterval(this.watchdogInterval);
      this.watchdogInterval = null;
      logger.info("Stopped stale stream watchdog");
    }
  }

  recordEvent(): void {
    this.lastEventTime = Date.now();
    this.eventsProcessed++;
  }

  recordWorkflow(): void {
    this.workflowsStarted++;
  }

  getHealth(isRunning: boolean): HealthStatus {
    return {
      isRunning,
      lastEventTime: this.lastEventTime,
      timeSinceLastEventMs: this.lastEventTime ? Date.now() - this.lastEventTime : null,
      eventsProcessed: this.eventsProcessed,
      workflowsStarted: this.workflowsStarted,
      processedCastsCount: this.callbacks.getProcessedCastsCount(),
    };
  }

  getEventsProcessed(): number {
    return this.eventsProcessed;
  }

  getWorkflowsStarted(): number {
    return this.workflowsStarted;
  }

  private checkStreamHealth(): void {
    if (!this.lastEventTime) {
      logger.debug("No events received yet, skipping stale check");
      return;
    }

    const timeSinceLastEvent = Date.now() - this.lastEventTime;

    if (timeSinceLastEvent > STALE_STREAM_THRESHOLD_MS) {
      this.consecutiveStaleDetections++;

      logger.warn(
        {
          timeSinceLastEventMs: timeSinceLastEvent,
          lastEventTime: new Date(this.lastEventTime).toISOString(),
          eventsProcessed: this.eventsProcessed,
          consecutiveStaleDetections: this.consecutiveStaleDetections,
        },
        "Stream appears stale - forcing reconnection",
      );

      if (this.consecutiveStaleDetections >= DISCORD_ALERT_THRESHOLD) {
        this.sendDiscordAlert("stale", timeSinceLastEvent);
      }

      this.callbacks.onStaleStream();
    } else if (this.consecutiveStaleDetections > 0) {
      const previousCount = this.consecutiveStaleDetections;
      logger.info({ previousStaleCount: previousCount }, "Stream recovered, resetting stale counter");

      if (previousCount >= DISCORD_ALERT_THRESHOLD) {
        this.sendDiscordAlert("recovery", 0, previousCount);
      }

      this.consecutiveStaleDetections = 0;
    }
  }

  private async sendDiscordAlert(
    type: "stale" | "recovery",
    timeSinceLastEventMs = 0,
    previousFailures = 0,
  ): Promise<void> {
    const now = Date.now();

    // Rate limit only stale alerts
    if (type === "stale" && this.lastDiscordAlertTime && now - this.lastDiscordAlertTime < DISCORD_RATE_LIMIT_MS) {
      logger.debug("Discord alert rate-limited, skipping");
      return;
    }

    const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
    if (!webhookUrl) {
      if (type === "stale") logger.warn("DISCORD_WEBHOOK_URL not configured, cannot send alert");
      return;
    }

    const isStale = type === "stale";
    const minutesSinceLastEvent = Math.round(timeSinceLastEventMs / 60000);

    const embed = {
      title: isStale ? "Tagcaster - Stale Stream Alert" : "Tagcaster - Stream Recovered",
      color: isStale ? 0xf59e0b : 0x22c55e,
      description: isStale
        ? `No Farcaster events received for ${minutesSinceLastEvent} minutes. Auto-reconnecting...`
        : "Farcaster stream connection restored and receiving events.",
      fields: [
        {
          name: isStale ? "Consecutive Failures" : "Previous Failures",
          value: (isStale ? this.consecutiveStaleDetections : previousFailures).toString(),
          inline: true,
        },
        {
          name: "Events Processed (Session)",
          value: this.eventsProcessed.toLocaleString(),
          inline: true,
        },
        {
          name: "Environment",
          value: this.env || "unknown",
          inline: true,
        },
      ],
      timestamp: new Date().toISOString(),
    };

    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ embeds: [embed] }),
      });

      if (response.ok) {
        if (isStale) this.lastDiscordAlertTime = now;
        logger.info(`Sent Discord ${type} alert`);
      } else {
        logger.error({ status: response.status }, `Failed to send Discord ${type} alert`);
      }
    } catch (error) {
      logger.error({ error }, `Error sending Discord ${type} alert`);
    }
  }
}
