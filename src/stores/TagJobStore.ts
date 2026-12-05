/**
 * TagJobStore Interface
 *
 * Ingest-side storage for tagging jobs (one per Farcaster cast) plus the
 * queue counts the metrics server reads. The direct submitter claims, signs
 * and confirms jobs through its own store (src/submitter/store.ts).
 *
 * Design decisions:
 * - jobId = castHash provides natural idempotency
 * - Idempotent insert via ON CONFLICT DO NOTHING
 */

/**
 * TagJob status values:
 * - PENDING: Queued, or claimed / frozen into a signed request not yet broadcast
 * - SUBMITTED: Its signed request was broadcast
 * - CONFIRMED: Its signed request was consumed onchain
 * - FAILED_RETRY: Written only by the removed batcher (legacy rows)
 * - FAILED_FINAL: Failed permanently
 * - SKIPPED: Finished without a record, on purpose (last_error says why):
 *   the cast is not shown in the Farcaster app. Not a failure.
 */
export type TagJobStatus = "PENDING" | "SUBMITTED" | "CONFIRMED" | "FAILED_RETRY" | "FAILED_FINAL" | "SKIPPED";

/**
 * TagJob represents a single "cast → tagging record" unit of work.
 */
export interface TagJob {
  /** Cast hash (hex string) - PRIMARY KEY */
  jobId: string;

  /** Same as jobId for clarity */
  castHash: string;

  /** Farcaster user ID */
  fid: number;

  /**
   * Cast author's ETH address. Unset at enqueue; the submitter resolves it
   * from `fid` (Neynar is off the ingest path).
   */
  tagger?: string;

  /**
   * Cast author's Farcaster username, for the target-data title. Unset at
   * enqueue; the submitter stores it together with `tagger`. A job without
   * one is submitted with empty target data.
   */
  authorUsername?: string;

  /**
   * Cast text for the target-data title: normalized and clipped
   * (src/utils/castText.ts clipCastText), not the whole cast. Unset on rows
   * queued before tagcaster-u4g.
   */
  castText?: string;

  /** Cast timestamp, Unix seconds. Unset on rows queued before tagcaster-u4g. */
  castTimestamp?: number;

  /** Farcaster cast URL */
  targetURI: string;

  /** Record type (e.g., "discovery") */
  recordType: string;

  /** Normalized, de-duped tag strings */
  tags: string[];

  /** Number of tags */
  tagCount: number;

  /** Current job status */
  status: TagJobStatus;

  /** Claim id while claimed; signed request hash once frozen into a request */
  batchId?: string;

  /** Transaction hash when submitted or confirmed */
  txHash?: string;

  /** Penalized retries (a job with attemptCount > 0 is sent alone) */
  attemptCount: number;

  /** ISO timestamp of creation */
  createdAt: string;

  /** ISO timestamp of last update */
  updatedAt: string;

  /** Last failure reason */
  lastError?: string;
}

/**
 * Input for creating a new TagJob.
 * Status, attemptCount, and timestamps are set automatically.
 */
export type TagJobInput = Omit<TagJob, "status" | "attemptCount" | "createdAt" | "updatedAt">;

/**
 * TagJobStore interface.
 *
 * Implementations:
 * - PostgresTagJobStore: the dedicated Tagcaster Postgres database
 */
export interface TagJobStore {
  /**
   * Idempotent enqueue - creates job if not exists, no-op if exists.
   *
   * @param job Job data to enqueue
   * @returns true if created, false if already existed
   */
  enqueue(job: TagJobInput): Promise<boolean>;

  /**
   * Count jobs by status. Used for queue depth metrics.
   */
  countByStatus(status: TagJobStatus): Promise<number>;

  /**
   * Age of the oldest PENDING job in seconds (0 if none). Used for queue health metrics.
   */
  getOldestPendingAgeSeconds(): Promise<number>;
}
