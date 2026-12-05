import { eq, sql } from "drizzle-orm";
import { getDb } from "../db/index.js";
import { tagJobs } from "../db/schema.js";
import { getComponentLogger } from "../utils/logger.js";
import * as metrics from "../utils/metrics.js";
import type { TagJobInput, TagJobStatus, TagJobStore } from "./TagJobStore.js";

const logger = getComponentLogger("PostgresTagJobStore");

/**
 * PostgreSQL implementation of TagJobStore (ingest + queue metrics).
 */
export class PostgresTagJobStore implements TagJobStore {
  async enqueue(job: TagJobInput): Promise<boolean> {
    try {
      const result = await getDb()
        .insert(tagJobs)
        .values({
          jobId: job.jobId,
          castHash: job.castHash,
          fid: job.fid,
          tagger: job.tagger ?? null,
          targetUri: job.targetURI,
          recordType: job.recordType,
          tags: job.tags,
          tagCount: job.tagCount,
          authorUsername: job.authorUsername ?? null,
          castText: job.castText ?? null,
          castTimestamp: job.castTimestamp ?? null,
          status: "PENDING",
          attemptCount: 0,
        })
        .onConflictDoNothing({ target: tagJobs.jobId });

      // onConflictDoNothing returns rowCount = 0 if conflict occurred
      const wasInserted = (result.rowCount ?? 0) > 0;

      if (wasInserted) {
        metrics.jobsEnqueued.inc();
      }

      logger.debug({ jobId: job.jobId, wasInserted }, "Job enqueue attempt");
      return wasInserted;
    } catch (error) {
      logger.error({ error, jobId: job.jobId }, "Failed to enqueue job");
      throw error;
    }
  }

  async countByStatus(status: TagJobStatus): Promise<number> {
    try {
      const [result] = await getDb()
        .select({ count: sql<string>`count(*)::text` })
        .from(tagJobs)
        .where(eq(tagJobs.status, status));

      // PostgreSQL count(*) returns bigint, cast to text for safe parsing
      const countStr = result?.count ?? "0";
      return Number.parseInt(countStr, 10) || 0;
    } catch (error) {
      metrics.dbQueryFailures.labels({ operation: "countByStatus" }).inc();
      logger.error({ error, status }, "Failed to count jobs by status");
      throw error;
    }
  }

  async getOldestPendingAgeSeconds(): Promise<number> {
    try {
      // Single query - MIN returns null if no pending jobs exist
      const [result] = await getDb()
        .select({
          oldestCreatedAt: sql<Date>`MIN(created_at)`,
        })
        .from(tagJobs)
        .where(eq(tagJobs.status, "PENDING"));

      if (!result?.oldestCreatedAt) {
        return 0;
      }

      const oldestTime = new Date(result.oldestCreatedAt).getTime();
      const ageMs = Date.now() - oldestTime;
      return Math.max(0, ageMs / 1000);
    } catch (error) {
      metrics.dbQueryFailures.labels({ operation: "getOldestPendingAgeSeconds" }).inc();
      logger.error({ error }, "Failed to get oldest pending job age");
      throw error;
    }
  }
}
