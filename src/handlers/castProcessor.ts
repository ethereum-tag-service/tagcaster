/**
 * Cast Processor Module
 *
 * Processes Farcaster cast events and executes tagging actions for casts
 * containing valid ETS-compliant hashtags. Includes TTL-based deduplication.
 */

import type { CastAddMessage, HubEvent } from "@farcaster/hub-nodejs";
import { HubEventType, isCastAddMessage } from "@farcaster/hub-nodejs";
import { getTagJobStore } from "../stores/index.js";
import type { ExtractedHashtag } from "../types/index.js";
import { clipCastText } from "../utils/castText.js";
import { TAGCASTER_BOT_FID } from "../utils/constants.js";
import { extractHashtags, hasHashtags } from "../utils/hashtagExtractor.js";
import { getComponentLogger } from "../utils/logger.js";

const logger = getComponentLogger("CastProcessor");

// Farcaster epoch for timestamp conversion (January 1, 2021)
const FARCASTER_EPOCH_MS = new Date("2021-01-01T00:00:00Z").getTime();

// TTL-based memory management defaults
const DEFAULT_CAST_TTL_MS = 3600000; // 1 hour
const DEFAULT_EVICTION_INTERVAL_MS = 300000; // 5 minutes

/** Convert Farcaster timestamp to Unix timestamp in seconds */
export function farcasterToUnixTimestamp(fcTimestamp: number): number {
  return Math.floor((FARCASTER_EPOCH_MS + fcTimestamp * 1000) / 1000);
}

/** Convert bytes to hex string */
export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/** Build Warpcast URL from cast hash */
export function buildCastUrl(castHash: string): string {
  return `https://warpcast.com/~/conversations/0x${castHash}`;
}

/** Configuration for CastProcessor */
export interface CastProcessorConfig {
  castTtlMs?: number; // Default: 1 hour
  evictionIntervalMs?: number; // Default: 5 minutes
}

/** Callbacks for CastProcessor events */
export interface CastProcessorCallbacks {
  onJobProcessed?: () => void;
  onEventProcessed?: () => void;
}

/** Handles hashtag extraction from Farcaster casts and direct processing */
export class CastProcessor {
  private processedCasts = new Map<string, number>(); // hash -> timestamp for TTL eviction
  private evictionInterval: NodeJS.Timeout | null = null;
  private readonly castTtlMs: number;
  private readonly evictionIntervalMs: number;

  constructor(
    private config: CastProcessorConfig,
    private callbacks?: CastProcessorCallbacks,
  ) {
    this.castTtlMs = config.castTtlMs ?? DEFAULT_CAST_TTL_MS;
    this.evictionIntervalMs = config.evictionIntervalMs ?? DEFAULT_EVICTION_INTERVAL_MS;
  }

  /** Start the cast processor (begins eviction interval) */
  start(): void {
    this.startEvictionInterval();
  }

  /** Stop the cast processor (cleans up eviction interval) */
  stop(): void {
    this.stopEvictionInterval();
  }

  /** Process a single Hub event - filters for CastAddMessage with hashtags */
  async processEvent(event: HubEvent): Promise<void> {
    if (event.type !== HubEventType.MERGE_MESSAGE) {
      return;
    }

    const message = event.mergeMessageBody?.message;
    if (!message || !isCastAddMessage(message)) {
      return;
    }

    // Notify callback for health tracking
    this.callbacks?.onEventProcessed?.();

    // Process the cast
    await this.processCast(message);
  }

  /** Get the count of processed casts (for health monitoring) */
  getProcessedCastsCount(): number {
    return this.processedCasts.size;
  }

  /** Process a cast and start workflow if it has valid hashtags */
  private async processCast(message: CastAddMessage): Promise<void> {
    const data = message.data;
    if (!data || !data.castAddBody) {
      return;
    }

    // @tagcaster's own replies name hashtags. They are not tagging (tagcaster-iuh).
    if (data.fid === TAGCASTER_BOT_FID) {
      return;
    }

    const castBody = data.castAddBody;
    const text = castBody.text || "";

    // Quick check for hashtags
    if (!hasHashtags(text)) {
      return;
    }

    // Extract and validate hashtags
    const hashtags = extractHashtags(text);
    if (hashtags.length === 0) {
      return;
    }

    const castHash = bytesToHex(message.hash);

    // Check for duplicate (periodic eviction handles cleanup)
    if (this.processedCasts.has(castHash)) {
      return;
    }

    logger.debug(
      {
        castHash: castHash.slice(0, 16),
        fid: data.fid,
        hashtagCount: hashtags.length,
        hashtags: hashtags.map((h) => h.originalInput),
      },
      "Found cast with hashtags",
    );

    // Mark as processed with timestamp for TTL eviction
    this.processedCasts.set(castHash, Date.now());

    // Process tagging actions directly
    await this.processCastTags(castHash, data.fid, hashtags, data.timestamp, text);
  }

  /**
   * Enqueue the raw cast (castHash, fid, tags) with what its target data
   * needs: the clipped cast text and the cast timestamp. The submitter
   * resolves the author's address and username later; Neynar is off the
   * ingest path.
   */
  private async processCastTags(
    castHash: string,
    authorFid: number,
    hashtags: ExtractedHashtag[],
    fcTimestamp: number,
    text: string,
  ): Promise<void> {
    const castUrl = buildCastUrl(castHash);
    const castTimestamp = farcasterToUnixTimestamp(fcTimestamp);
    const timestamp = new Date(castTimestamp * 1000).toISOString();

    try {
      const tagStrings = hashtags.map((h) => h.originalInput);

      // Idempotent (ON CONFLICT DO NOTHING on cast hash). A throw here keeps the
      // listener from advancing the hub cursor past this event.
      const wasCreated = await getTagJobStore().enqueue({
        jobId: castHash,
        castHash,
        fid: authorFid,
        targetURI: castUrl,
        recordType: "discovery",
        tags: tagStrings,
        tagCount: tagStrings.length,
        castText: clipCastText(text),
        castTimestamp,
      });

      this.callbacks?.onJobProcessed?.();

      logger.info(
        {
          castHash: castHash.slice(0, 16),
          fid: authorFid,
          tagCount: tagStrings.length,
          timestamp,
          wasCreated,
        },
        wasCreated ? "Tag job enqueued" : "Tag job already queued (idempotent)",
      );
    } catch (error) {
      logger.error(
        {
          castHash: castHash.slice(0, 16),
          fid: authorFid,
          error: error instanceof Error ? error.message : String(error),
        },
        "Failed to process Farcaster cast",
      );
      // Allow the redelivered event (resubscribe from the hub cursor) to retry.
      this.processedCasts.delete(castHash);
      throw error;
    }
  }

  /** Evict stale entries from processedCasts based on TTL */
  private evictStaleCasts(): void {
    const now = Date.now();
    let evictedCount = 0;
    for (const [hash, timestamp] of this.processedCasts) {
      if (now - timestamp > this.castTtlMs) {
        this.processedCasts.delete(hash);
        evictedCount++;
      }
    }
    if (evictedCount > 0) {
      logger.debug(
        {
          evictedCount,
          remainingCount: this.processedCasts.size,
        },
        "Evicted stale casts from memory",
      );
    }
  }

  /** Start periodic eviction interval */
  private startEvictionInterval(): void {
    if (this.evictionInterval) {
      return;
    }

    logger.info(
      {
        intervalMs: this.evictionIntervalMs,
        ttlMs: this.castTtlMs,
      },
      "Starting TTL-based cast eviction",
    );

    this.evictionInterval = setInterval(() => {
      try {
        this.evictStaleCasts();
      } catch (error) {
        logger.error(
          { error: error instanceof Error ? error.message : String(error) },
          "Failed to evict stale casts - memory may grow",
        );
      }
    }, this.evictionIntervalMs);
  }

  /** Stop periodic eviction interval */
  private stopEvictionInterval(): void {
    if (this.evictionInterval) {
      clearInterval(this.evictionInterval);
      this.evictionInterval = null;
      logger.info("Stopped TTL-based cast eviction");
    }
  }
}
