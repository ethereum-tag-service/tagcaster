import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { SignedRequestStatus } from "../submitter/types.js";
import type { TagJobStatus } from "../stores/TagJobStore.js";

/**
 * tag_jobs table - Persistent storage for individual tagging jobs (one per Farcaster cast)
 *
 * Enables batching, idempotency, and status tracking through the job lifecycle.
 * Primary key is castHash which provides natural idempotency.
 */
export const tagJobs = pgTable(
  "tag_jobs",
  {
    // Primary identification
    jobId: text("job_id").primaryKey(), // castHash (hex string)
    castHash: text("cast_hash").notNull(), // same as jobId for clarity

    // Cast/tagger data
    fid: integer("fid").notNull(), // Farcaster user ID
    tagger: text("tagger"), // cast author's ETH address; resolved by the submitter, null until then
    targetUri: text("target_uri").notNull(), // Farcaster cast URL
    recordType: text("record_type").notNull(), // e.g. "CAST"
    tags: jsonb("tags").$type<string[]>().notNull(), // normalized, de-duped tag strings
    tagCount: integer("tag_count").notNull(), // tags.length for batch formation queries

    // Target-data sources (tagcaster-u4g). Nullable: rows queued earlier have
    // none, and a job without a username is submitted with empty target data.
    authorUsername: text("author_username"), // Farcaster username; set by the submitter with tagger
    castText: text("cast_text"), // normalized cast text clipped to 101 or 102 characters (clipCastText), not the whole cast
    castTimestamp: bigint("cast_timestamp", { mode: "number" }), // cast time, unix seconds

    // Status tracking
    status: text("status").$type<TagJobStatus>().notNull().default("PENDING"),
    batchId: text("batch_id"), // claim id while claimed; signed request hash once frozen into a signed request
    txHash: text("tx_hash"), // transaction hash when submitted
    attemptCount: integer("attempt_count").notNull().default(0), // retry counter
    // Definitive "no address" resolutions (unavailable never counts). The job
    // fails once the first one (resolve_failed_at) is 24 h old.
    resolveAttempts: integer("resolve_attempts").notNull().default(0),
    resolveFailedAt: timestamp("resolve_failed_at"),
    // Deferral (tagcaster-mau): the submitter does not claim the job before
    // this time. Set while a young job's cast is hidden in, or unknown to,
    // the Farcaster app. NULL: claimable now. Not a failure and not a penalty.
    notBefore: timestamp("not_before"),
    // When the job passed the hidden-cast check: its cast was visible, or the
    // check failed open at the grace period. Set once; the job is not checked
    // again, however long it then stays PENDING. NULL: not passed yet.
    visibilityPassedAt: timestamp("visibility_passed_at"),

    // Timestamps
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),

    // Error tracking
    lastError: text("last_error"), // last failure reason
  },
  (table) => [
    // Indexes for efficient queries
    index("tag_jobs_status_idx").on(table.status),
    index("tag_jobs_status_created_idx").on(table.status, table.createdAt),
    // Submitter claim order: least recently touched first
    index("tag_jobs_status_updated_idx").on(table.status, table.updatedAt),
    index("tag_jobs_batch_id_idx").on(table.batchId),
    index("tag_jobs_tx_hash_idx").on(table.txHash),
  ],
);

/**
 * signed_requests - one signed AuthorizedTagRequest per row, the unit of
 * submission idempotency.
 *
 * A row is written before its first broadcast. From then on the batch
 * composition is frozen: every rebroadcast sends this exact request, payload
 * and signature. Jobs point at the row through tag_jobs.batch_id =
 * request_hash. The jobs go back to the queue only when the request is
 * provably dead: chain time past `deadline` and the channel reports the hash
 * as not consumed (`ETSChannel.requestHashConsumed`, ETS v2).
 */
export const signedRequests = pgTable(
  "signed_requests",
  {
    requestHash: text("request_hash").primaryKey(), // EIP-712 digest the channel consumes
    clientRequestId: text("client_request_id").notNull(),
    channel: text("channel").notNull(),
    tagger: text("tagger").notNull(),
    jobIds: jsonb("job_ids").$type<string[]>().notNull(),
    request: jsonb("request").notNull(), // AuthorizedTagRequest (wire shape)
    payload: jsonb("payload").notNull(), // TagExecutionPayload (wire shape)
    signature: text("signature").notNull(),
    deadline: bigint("deadline", { mode: "number" }).notNull(), // unix seconds, signed into the request
    status: text("status").$type<SignedRequestStatus>().notNull().default("SIGNED"),
    // When parked: release the jobs with a penalty (request-specific revert) or without (stale policy).
    penalize: boolean("penalize").notNull().default(false),
    txHash: text("tx_hash"), // latest broadcast, or the confirming tx
    broadcastCount: integer("broadcast_count").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("signed_requests_status_created_idx").on(table.status, table.createdAt)],
);

/**
 * hub_cursor - last Farcaster hub event id whose cast has been enqueued.
 * The listener resubscribes with fromId after a restart; tag_jobs dedupes
 * the overlap by cast hash.
 */
export const hubCursor = pgTable("hub_cursor", {
  name: text("name").primaryKey(),
  eventId: bigint("event_id", { mode: "number" }).notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
