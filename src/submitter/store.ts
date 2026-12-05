/**
 * Persistence for the direct submitter: tag_jobs claims plus signed_requests.
 *
 * Job lifecycle on this path:
 *   PENDING (batch_id NULL)            queued, unclaimed
 *   PENDING (batch_id = claim id)      claimed by a submitter cycle
 *   PENDING (batch_id = request hash)  frozen into a signed request, not yet broadcast
 *   SUBMITTED (tx_hash)                request broadcast
 *   CONFIRMED                          request consumed onchain
 *   FAILED_FINAL                       unresolvable author, or a lone job's request reverted
 *   SKIPPED                            cast not shown in the Farcaster app; no record written
 *
 * A PENDING job with not_before in the future is deferred: unclaimed, and
 * not claimable until then (see deferJob).
 *
 * Every multi-row change runs in one transaction.
 */

import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Hex } from "viem";
import { getDb } from "../db/index.js";
import { signedRequests, tagJobs } from "../db/schema.js";
import type { TagJob, TagJobStatus } from "../stores/TagJobStore.js";
import { DRY_RUN_MOCK_HASH } from "../utils/constants.js";
import { dedupeTagStrings } from "../utils/hashtagExtractor.js";
import type { AuthorizedTagRequest, TagExecutionPayload } from "../vendor/channel-api-types/request.js";
import type { SignedRequest, SignedRequestStatus, StoredSignedRequest } from "./types.js";

/** A job as claimed, with what the hidden-cast check needs. */
export type ClaimedJob = TagJob & {
  /**
   * Seconds since created_at, measured by the database at the claim
   * (NOW() - created_at). Never derive the age from `createdAt` in the
   * process: created_at is a timestamp without time zone, and a process not
   * running in UTC reads it hours off.
   */
  ageSeconds: number;
  /** The job already passed the hidden-cast check (visibility_passed_at is set). */
  visibilityPassed: boolean;
};

export interface SubmitterStore {
  /**
   * Claim up to `limit` unclaimed PENDING jobs (least recently touched first,
   * FOR UPDATE SKIP LOCKED). Deferred jobs (not_before in the future) are not
   * claimed and take no slot.
   */
  claimJobs(limit: number, claimId: string): Promise<ClaimedJob[]>;
  /**
   * Record that these jobs, claimed by `claimId`, passed the hidden-cast
   * check (visible, or failed open at the grace period). Set once and kept:
   * the jobs are not checked again. Returns the number of jobs marked.
   */
  markVisibilityPassed(jobIds: string[], claimId: string): Promise<number>;
  /**
   * Put a job claimed by `claimId` back in the queue, not claimable for
   * `delaySeconds`. No penalty: status, attempt_count and last_error are
   * unchanged. Returns false (and changes nothing) if the job is not a
   * PENDING job under that claim.
   */
  deferJob(jobId: string, claimId: string, delaySeconds: number): Promise<boolean>;
  /**
   * Finish a job claimed by `claimId` without a record: status SKIPPED,
   * last_error = `reason`. Returns false (and changes nothing) if the job is
   * not a PENDING job under that claim.
   */
  skipJob(jobId: string, claimId: string, reason: string): Promise<boolean>;
  /** Release jobs still held by `claimId` (not frozen into a request). */
  releaseClaim(claimId: string): Promise<number>;
  /**
   * Release claims left by a cycle that never finished (crash, SIGTERM):
   * PENDING jobs with batch_id 'claim:%' not updated for `maxAgeSeconds`.
   */
  releaseOrphanedClaims(maxAgeSeconds: number): Promise<number>;
  /**
   * Dead-letter jobs stuck outside this path's control for `maxAgeSeconds`.
   * Never touches a job held by an open signed request, a live claim, or an
   * unclaimed PENDING job (time spent paused must not drop casts).
   */
  deadLetterStale(maxAgeSeconds: number): Promise<number>;
  /**
   * Store the resolved author address and, when the resolution had one, the
   * author's username (the target-data title uses it). Both stay fixed for
   * the job from then on.
   */
  setTagger(jobId: string, tagger: string, authorUsername?: string): Promise<void>;
  failJob(jobId: string, error: string): Promise<void>;
  /** Insert the signed request and move its jobs from the claim to the request, atomically. */
  saveSignedRequest(sr: SignedRequest, claimId: string): Promise<void>;
  /** SIGNED, BROADCAST and PARKED requests, oldest first. */
  listOpenRequests(): Promise<StoredSignedRequest[]>;
  markBroadcast(requestHash: Hex, txHash: Hex): Promise<void>;
  markConfirmed(requestHash: Hex, txHash: Hex | undefined): Promise<void>;
  /** Forget the request's last tx (it reverted and was decoded); the request stays open. */
  clearTxHash(requestHash: Hex): Promise<void>;
  /** Tagger resolution was unavailable: move the job behind the others. Not an attempt. */
  deferResolve(jobId: string): Promise<void>;
  /**
   * Definitive not_found for this job's fid. Count it, record the first such
   * time, move the job behind the others, and fail it once the first
   * not_found is `failAfterSeconds` old. Returns true if the job was failed.
   */
  noteResolveNotFound(jobId: string, error: string, failAfterSeconds: number): Promise<boolean>;
  park(requestHash: Hex, error: string, penalize: boolean): Promise<void>;
  /**
   * The request is provably dead. Release its jobs: without penalty back to
   * PENDING; with penalty a lone job fails, others retry alone (attempt + 1).
   */
  expire(requestHash: Hex, reason: string): Promise<void>;
  /** DRY_RUN: mark jobs done without a transaction. */
  markDryRun(jobIds: string[]): Promise<void>;
}

type JobRow = {
  job_id: string;
  cast_hash: string;
  fid: number;
  tagger: string | null;
  target_uri: string;
  record_type: string;
  tags: string[];
  tag_count: number;
  author_username: string | null;
  cast_text: string | null;
  /** bigint column: node-postgres returns it as a string in raw rows. */
  cast_timestamp: string | number | null;
  status: string;
  batch_id: string | null;
  tx_hash: string | null;
  attempt_count: number;
  created_at: Date | string;
  updated_at: Date | string;
  last_error: string | null;
};

/** claimJobs row: tag_jobs.* plus the age computed in SQL. */
type ClaimedJobRow = JobRow & {
  visibility_passed_at: Date | string | null;
  age_seconds: number | string;
};

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function rowToJob(row: JobRow): TagJob {
  return {
    jobId: row.job_id,
    castHash: row.cast_hash,
    fid: row.fid,
    tagger: row.tagger ?? undefined,
    targetURI: row.target_uri,
    recordType: row.record_type,
    // Rows queued before tagcaster-4q8 can repeat a tag; ETS rejects such an
    // input, so every reader of a job sees each tag once.
    tags: dedupeTagStrings(row.tags),
    tagCount: row.tag_count,
    authorUsername: row.author_username ?? undefined,
    castText: row.cast_text ?? undefined,
    castTimestamp: row.cast_timestamp === null || row.cast_timestamp === undefined ? undefined : Number(row.cast_timestamp),
    status: row.status as TagJobStatus,
    batchId: row.batch_id ?? undefined,
    txHash: row.tx_hash ?? undefined,
    attemptCount: row.attempt_count,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    lastError: row.last_error ?? undefined,
  };
}

const OPEN_STATUSES: SignedRequestStatus[] = ["SIGNED", "BROADCAST", "PARKED"];

export class PostgresSubmitterStore implements SubmitterStore {
  async claimJobs(limit: number, claimId: string): Promise<ClaimedJob[]> {
    const result = await getDb().execute(sql`
      UPDATE ${tagJobs}
      SET batch_id = ${claimId}, updated_at = NOW()
      WHERE job_id IN (
        SELECT job_id FROM ${tagJobs}
        WHERE status = 'PENDING' AND batch_id IS NULL
          -- Deferred jobs wait out not_before and take no claim slot.
          AND (not_before IS NULL OR not_before <= NOW())
        -- Least recently touched first: a job whose resolution just failed was
        -- bumped (updated_at = NOW()) and goes behind the others.
        ORDER BY updated_at ASC, created_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      -- The age is computed here, in the database: both sides of the
      -- subtraction are read in the session time zone, whatever TZ the
      -- process runs in.
      RETURNING *, EXTRACT(EPOCH FROM (NOW() - created_at))::float8 AS age_seconds
    `);
    const jobs = (result.rows as ClaimedJobRow[]).map((row) => ({
      ...rowToJob(row),
      ageSeconds: Math.max(0, Number(row.age_seconds)),
      visibilityPassed: row.visibility_passed_at !== null && row.visibility_passed_at !== undefined,
    }));
    // UPDATE ... RETURNING does not preserve the subquery order; keep FIFO by creation within the claim.
    return jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.jobId.localeCompare(b.jobId));
  }

  async markVisibilityPassed(jobIds: string[], claimId: string): Promise<number> {
    if (jobIds.length === 0) return 0;
    const result = await getDb()
      .update(tagJobs)
      .set({ visibilityPassedAt: sql`NOW()` })
      .where(and(inArray(tagJobs.jobId, jobIds), eq(tagJobs.status, "PENDING"), eq(tagJobs.batchId, claimId)));
    return result.rowCount ?? 0;
  }

  async deferJob(jobId: string, claimId: string, delaySeconds: number): Promise<boolean> {
    const result = await getDb().execute(sql`
      UPDATE ${tagJobs}
      SET not_before = NOW() + make_interval(secs => ${delaySeconds}), batch_id = NULL, updated_at = NOW()
      WHERE job_id = ${jobId} AND status = 'PENDING' AND batch_id = ${claimId}
    `);
    return (result.rowCount ?? 0) > 0;
  }

  async skipJob(jobId: string, claimId: string, reason: string): Promise<boolean> {
    const result = await getDb()
      .update(tagJobs)
      .set({ status: "SKIPPED", batchId: null, lastError: reason, updatedAt: new Date() })
      .where(and(eq(tagJobs.jobId, jobId), eq(tagJobs.status, "PENDING"), eq(tagJobs.batchId, claimId)));
    return (result.rowCount ?? 0) > 0;
  }

  async releaseClaim(claimId: string): Promise<number> {
    const result = await getDb()
      .update(tagJobs)
      .set({ batchId: null, updatedAt: new Date() })
      .where(and(eq(tagJobs.batchId, claimId), eq(tagJobs.status, "PENDING")));
    return result.rowCount ?? 0;
  }

  async releaseOrphanedClaims(maxAgeSeconds: number): Promise<number> {
    const result = await getDb().execute(sql`
      UPDATE ${tagJobs}
      SET batch_id = NULL, updated_at = NOW()
      WHERE status = 'PENDING'
        AND batch_id LIKE 'claim:%'
        AND updated_at < NOW() - make_interval(secs => ${maxAgeSeconds})
    `);
    return result.rowCount ?? 0;
  }

  async deadLetterStale(maxAgeSeconds: number): Promise<number> {
    // Only rows no live part of this path owns: PENDING/SUBMITTED/FAILED_RETRY
    // whose batch_id is neither a claim nor an open signed request (legacy
    // batcher rows). Unclaimed PENDING jobs are never aged out.
    const result = await getDb().execute(sql`
      UPDATE ${tagJobs} j
      SET status = 'FAILED_FINAL',
          last_error = ${`Dead-lettered: stuck outside the direct submitter for >${Math.floor(maxAgeSeconds / 3600)} hours`},
          updated_at = NOW()
      WHERE j.status IN ('PENDING', 'SUBMITTED', 'FAILED_RETRY')
        AND j.batch_id IS NOT NULL
        AND j.batch_id NOT LIKE 'claim:%'
        AND j.updated_at < NOW() - make_interval(secs => ${maxAgeSeconds})
        AND NOT EXISTS (
          SELECT 1 FROM ${signedRequests} s
          WHERE s.request_hash = j.batch_id AND s.status IN ('SIGNED', 'BROADCAST', 'PARKED')
        )
    `);
    return result.rowCount ?? 0;
  }

  async setTagger(jobId: string, tagger: string, authorUsername?: string): Promise<void> {
    await getDb()
      .update(tagJobs)
      .set({ tagger, authorUsername: authorUsername ?? null, updatedAt: new Date() })
      .where(eq(tagJobs.jobId, jobId));
  }

  async failJob(jobId: string, error: string): Promise<void> {
    await getDb()
      .update(tagJobs)
      .set({ status: "FAILED_FINAL", batchId: null, lastError: error, updatedAt: new Date() })
      .where(eq(tagJobs.jobId, jobId));
  }

  async saveSignedRequest(sr: SignedRequest, claimId: string): Promise<void> {
    await getDb().transaction(async (tx) => {
      await tx.insert(signedRequests).values({
        requestHash: sr.requestHash,
        clientRequestId: sr.clientRequestId,
        channel: sr.channel,
        tagger: sr.tagger,
        jobIds: sr.jobIds,
        request: sr.request,
        payload: sr.payload,
        signature: sr.signature,
        deadline: sr.deadline,
        status: "SIGNED",
      });
      const moved = await tx
        .update(tagJobs)
        .set({ batchId: sr.requestHash, updatedAt: new Date() })
        .where(and(inArray(tagJobs.jobId, sr.jobIds), eq(tagJobs.batchId, claimId), eq(tagJobs.status, "PENDING")));
      if ((moved.rowCount ?? 0) !== sr.jobIds.length) {
        throw new Error(
          `saveSignedRequest: expected to freeze ${sr.jobIds.length} jobs under claim ${claimId}, moved ${moved.rowCount ?? 0}`,
        );
      }
    });
  }

  async listOpenRequests(): Promise<StoredSignedRequest[]> {
    const rows = await getDb()
      .select()
      .from(signedRequests)
      .where(inArray(signedRequests.status, OPEN_STATUSES))
      .orderBy(asc(signedRequests.createdAt));
    return rows.map((row) => ({
      requestHash: row.requestHash as Hex,
      clientRequestId: row.clientRequestId as Hex,
      channel: row.channel as Hex,
      tagger: row.tagger as Hex,
      jobIds: row.jobIds,
      request: row.request as AuthorizedTagRequest,
      payload: row.payload as TagExecutionPayload,
      signature: row.signature as Hex,
      deadline: row.deadline,
      status: row.status,
      penalize: row.penalize,
      txHash: (row.txHash as Hex | null) ?? undefined,
      broadcastCount: row.broadcastCount,
      lastError: row.lastError ?? undefined,
    }));
  }

  async markBroadcast(requestHash: Hex, txHash: Hex): Promise<void> {
    await getDb().transaction(async (tx) => {
      await tx
        .update(signedRequests)
        .set({
          status: "BROADCAST",
          txHash,
          broadcastCount: sql`${signedRequests.broadcastCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(signedRequests.requestHash, requestHash));
      await tx
        .update(tagJobs)
        .set({ status: "SUBMITTED", txHash, updatedAt: new Date() })
        .where(and(eq(tagJobs.batchId, requestHash), inArray(tagJobs.status, ["PENDING", "SUBMITTED"])));
    });
  }

  async markConfirmed(requestHash: Hex, txHash: Hex | undefined): Promise<void> {
    await getDb().transaction(async (tx) => {
      const [row] = await tx
        .update(signedRequests)
        .set({ status: "CONFIRMED", ...(txHash ? { txHash } : {}), lastError: null, updatedAt: new Date() })
        .where(eq(signedRequests.requestHash, requestHash))
        .returning({ jobIds: signedRequests.jobIds });
      if (!row || row.jobIds.length === 0) return;
      // Onchain is the truth: every job the request carried is CONFIRMED,
      // whatever its prior status (e.g. dead-lettered by a legacy rule).
      await tx
        .update(tagJobs)
        .set({
          status: "CONFIRMED",
          batchId: requestHash,
          ...(txHash ? { txHash } : {}),
          lastError: null,
          updatedAt: new Date(),
        })
        .where(inArray(tagJobs.jobId, row.jobIds));
    });
  }

  async clearTxHash(requestHash: Hex): Promise<void> {
    await getDb()
      .update(signedRequests)
      .set({ txHash: null, updatedAt: new Date() })
      .where(eq(signedRequests.requestHash, requestHash));
  }

  async deferResolve(jobId: string): Promise<void> {
    await getDb().update(tagJobs).set({ updatedAt: new Date() }).where(eq(tagJobs.jobId, jobId));
  }

  async noteResolveNotFound(jobId: string, error: string, failAfterSeconds: number): Promise<boolean> {
    const expired = sql`COALESCE(resolve_failed_at, NOW()) <= NOW() - make_interval(secs => ${failAfterSeconds})`;
    const result = await getDb().execute(sql`
      UPDATE ${tagJobs}
      SET resolve_attempts = resolve_attempts + 1,
          resolve_failed_at = COALESCE(resolve_failed_at, NOW()),
          status = CASE WHEN ${expired} THEN 'FAILED_FINAL' ELSE status END,
          batch_id = CASE WHEN ${expired} THEN NULL ELSE batch_id END,
          last_error = CASE WHEN ${expired}
            THEN ${`Tagger resolution failed for ${Math.floor(failAfterSeconds / 3600)}h: ${error}`}
            ELSE ${`Tagger resolution failed (retrying): ${error}`} END,
          updated_at = NOW()
      WHERE job_id = ${jobId}
      RETURNING status
    `);
    return (result.rows[0] as { status?: string } | undefined)?.status === "FAILED_FINAL";
  }

  async park(requestHash: Hex, error: string, penalize: boolean): Promise<void> {
    await getDb()
      .update(signedRequests)
      .set({ status: "PARKED", penalize, lastError: error, updatedAt: new Date() })
      .where(eq(signedRequests.requestHash, requestHash));
  }

  async expire(requestHash: Hex, reason: string): Promise<void> {
    await getDb().transaction(async (tx) => {
      const [row] = await tx
        .select({ jobIds: signedRequests.jobIds, penalize: signedRequests.penalize, lastError: signedRequests.lastError })
        .from(signedRequests)
        .where(eq(signedRequests.requestHash, requestHash));
      if (!row) return;
      await tx
        .update(signedRequests)
        .set({ status: "EXPIRED", lastError: row.lastError ?? reason, updatedAt: new Date() })
        .where(eq(signedRequests.requestHash, requestHash));

      const held = and(eq(tagJobs.batchId, requestHash), inArray(tagJobs.status, ["PENDING", "SUBMITTED"]));
      if (row.penalize && row.jobIds.length === 1) {
        await tx
          .update(tagJobs)
          .set({ status: "FAILED_FINAL", batchId: null, txHash: null, lastError: row.lastError, updatedAt: new Date() })
          .where(held);
        return;
      }
      await tx
        .update(tagJobs)
        .set({
          status: "PENDING",
          batchId: null,
          txHash: null,
          ...(row.penalize
            ? { attemptCount: sql`${tagJobs.attemptCount} + 1`, lastError: row.lastError }
            : {}),
          updatedAt: new Date(),
        })
        .where(held);
    });
  }

  async markDryRun(jobIds: string[]): Promise<void> {
    if (jobIds.length === 0) return;
    await getDb()
      .update(tagJobs)
      .set({ status: "CONFIRMED", txHash: DRY_RUN_MOCK_HASH, updatedAt: new Date() })
      .where(inArray(tagJobs.jobId, jobIds));
  }
}
