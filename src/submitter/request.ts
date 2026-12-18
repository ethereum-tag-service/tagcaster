/**
 * Pure request building: batch planning, AuthorizedTagRequest +
 * TagExecutionPayload construction, and signing. Hashing goes through the
 * vendored channel-api-types helpers, whose fixtures pin parity with
 * ETSChannel._hashPayload and _hashAuthorizedTagRequest.
 */

import { type Address, type Hex, getAddress, keccak256, toBytes } from "viem";
import {
  hashAuthorizedTagRequest,
  hashExtendedTagExecutionPayload,
  normalizeClientRequestId,
  toAuthorizedTagRequestTypedData,
} from "../vendor/channel-api-types/canonicalize.js";
import { APPLY_ACTION } from "../vendor/channel-api-types/enums.js";
import type { AuthorizedTagRequest, TagExecutionPayload } from "../vendor/channel-api-types/request.js";
import {
  EMPTY_TARGET_DATA_ENVELOPE,
  MAX_TAGGING_INPUTS_PER_TX,
  MAX_TARGET_DATA_BYTES_PER_TX,
  TARGET_DATA_VERSION_EMPTY,
  type TargetDataEnvelope,
  targetDataByteLength,
  validateTargetDataBatch,
} from "../vendor/channel-api-types/targetData.js";
import type { TagJob } from "../stores/TagJobStore.js";
import type { PolicySnapshot, SignedRequest } from "./types.js";

/** AttributionModeClaim 0: the channel's authorized signer asserts the tagger. */
export const ASSERTED_ATTRIBUTION = 0 as const;

/**
 * A job whose tagger has been resolved. `targetData` is the job's target-data
 * envelope, built once before planning (src/submitter/targetData.ts); a job
 * without one is sent with the empty envelope (version 0, "0x").
 */
export type ResolvedJob = TagJob & { tagger: string; targetData?: TargetDataEnvelope };

function envelopeOf(job: ResolvedJob): TargetDataEnvelope {
  return job.targetData ?? EMPTY_TARGET_DATA_ENVELOPE;
}

export type TypedDataSigner = (typedData: ReturnType<typeof toAuthorizedTagRequestTypedData>) => Promise<Hex>;

/**
 * The AuthorizedTagRequest version ETSChannel accepts (ETS Base Sepolia v2,
 * ets-lq3w.1): `requestSigner` is a signed field and the EIP-712 domain
 * version is "2". The channel reverts UnsupportedRequestVersion on any other.
 */
export const AUTHORIZED_REQUEST_VERSION = 2 as const;

export interface RequestContext {
  channel: Address;
  /** The channel's authorized signer that signs the request (`requestSigner`). */
  requestSigner: Address;
  chainId: number;
  policyRevision: bigint;
  maxTotalFeeWei: bigint;
  /** Unix seconds. */
  deadline: number;
  /** Per-record tag cap: min(maxTagsPerRecord, maxTagsPerRequest). */
  maxTagsPerRecord: number;
}

/** Records per request: the policy limit, never above the consensus cap of 10 inputs per tx. */
export function effectiveMaxRecords(policy: PolicySnapshot): number {
  return Math.max(1, Math.min(policy.maxRecordsPerRequest, MAX_TAGGING_INPUTS_PER_TX));
}

/** Tags kept per record: a single record must also fit the per-request tag limit. */
export function effectiveMaxTagsPerRecord(policy: PolicySnapshot): number {
  return Math.min(policy.maxTagsPerRecord, policy.maxTagsPerRequest);
}

/** Keep the first `max` tags; return the rest so the caller can log them. */
export function truncateTags(tags: string[], max: number): { kept: string[]; dropped: string[] } {
  return { kept: tags.slice(0, max), dropped: tags.slice(max) };
}

/**
 * The fee a request may be quoted at: the ceiling signed into it
 * (`maxTotalFeeWei`; above it the channel reverts RequestFeeCeilingExceeded)
 * or the channel policy's per-request ceiling (FeeCeilingExceeded),
 * whichever is lower.
 */
export function effectiveFeeCeilingWei(policy: PolicySnapshot, maxTotalFeeWei: bigint): bigint {
  return maxTotalFeeWei < policy.maxFeePerRequestWei ? maxTotalFeeWei : policy.maxFeePerRequestWei;
}

/**
 * Upper bound of the ETS protocol fee for one record: taggingFee per kept
 * tag (ETS charges new tags only, so a re-tag costs less) plus the flat
 * targetDataFee when the envelope is non-empty. Channel plugin fees are not
 * included; the onchain quote is the authority.
 */
export function estimateRecordFeeWei(tagCount: number, envelope: TargetDataEnvelope, policy: PolicySnapshot): bigint {
  const targetDataFee = envelope.targetDataVersion === TARGET_DATA_VERSION_EMPTY ? 0n : policy.targetDataFeeWei;
  return BigInt(tagCount) * policy.taggingFeeWei + targetDataFee;
}

/**
 * Drop target data a record cannot afford.
 *
 * A record whose estimated fee alone is over the fee ceiling would be
 * rejected by the channel every time (RequestFeeCeilingExceeded or
 * FeeCeilingExceeded, which pause the submitter) and planned the same way
 * again, stalling the queue. When such a record fits the ceiling without
 * its targetDataFee, it gets the empty envelope instead: the record is
 * written, without an observation. A record that is over the ceiling even
 * without target data is left as it is.
 *
 * Applies to every job, a retried one (attemptCount > 0) included. Run it
 * before planRequests and before signing, so the signed bytes already hold
 * the decision. Returns the jobs in order and the ids that lost target data.
 */
export function dropUnaffordableTargetData(
  jobs: ResolvedJob[],
  policy: PolicySnapshot,
  maxTotalFeeWei: bigint,
): { jobs: ResolvedJob[]; dropped: string[] } {
  const maxTagsPerRecord = effectiveMaxTagsPerRecord(policy);
  const feeCeilingWei = effectiveFeeCeilingWei(policy, maxTotalFeeWei);
  const dropped: string[] = [];
  const out = jobs.map((job) => {
    const envelope = envelopeOf(job);
    if (envelope.targetDataVersion === TARGET_DATA_VERSION_EMPTY) return job;
    const tagCount = Math.min(job.tags.length, maxTagsPerRecord);
    if (estimateRecordFeeWei(tagCount, envelope, policy) <= feeCeilingWei) return job;
    if (estimateRecordFeeWei(tagCount, EMPTY_TARGET_DATA_ENVELOPE, policy) > feeCeilingWei) return job;
    dropped.push(job.jobId);
    return { ...job, targetData: { ...EMPTY_TARGET_DATA_ENVELOPE } };
  });
  return { jobs: out, dropped };
}

/**
 * Group resolved jobs into request-sized batches.
 *
 * - One tagger per request (the signed `tagger` field covers every record).
 * - At most `effectiveMaxRecords` records and `maxTagsPerRequest` tags
 *   (after per-record truncation) per request.
 * - The estimated protocol fee of a request (tagging fees plus one
 *   targetDataFee per record with target data) stays within
 *   `effectiveFeeCeilingWei`, and its target-data bytes within the consensus
 *   cap of 16,384 per transaction. A record that exceeds a limit starts the
 *   next request. Run dropUnaffordableTargetData first: it gives a record
 *   that only fits the ceiling without target data the empty envelope. A
 *   single record over the ceiling even then still gets its own request;
 *   the channel rejects it and the submitter pauses.
 * - A job that has failed before (attemptCount > 0) goes alone, so a
 *   request-specific revert can be pinned on the job that causes it.
 * - FIFO: jobs keep their claim order within each tagger.
 */
export function planRequests(jobs: ResolvedJob[], policy: PolicySnapshot, maxTotalFeeWei: bigint): ResolvedJob[][] {
  const maxRecords = effectiveMaxRecords(policy);
  const maxTagsPerRecord = effectiveMaxTagsPerRecord(policy);
  const feeCeilingWei = effectiveFeeCeilingWei(policy, maxTotalFeeWei);
  const groups: ResolvedJob[][] = [];
  const open = new Map<string, { jobs: ResolvedJob[]; tags: number; feeWei: bigint; dataBytes: number }>();

  for (const job of jobs) {
    const tagCount = Math.min(job.tags.length, maxTagsPerRecord);
    if (job.attemptCount > 0) {
      groups.push([job]);
      continue;
    }
    const envelope = envelopeOf(job);
    const feeWei = estimateRecordFeeWei(tagCount, envelope, policy);
    const dataBytes = targetDataByteLength(envelope.targetData);

    const key = job.tagger.toLowerCase();
    let current = open.get(key);
    if (
      current &&
      (current.jobs.length >= maxRecords ||
        current.tags + tagCount > policy.maxTagsPerRequest ||
        current.feeWei + feeWei > feeCeilingWei ||
        current.dataBytes + dataBytes > MAX_TARGET_DATA_BYTES_PER_TX)
    ) {
      current = undefined;
    }
    if (!current) {
      current = { jobs: [], tags: 0, feeWei: 0n, dataBytes: 0 };
      open.set(key, current);
      groups.push(current.jobs);
    }
    current.jobs.push(job);
    current.tags += tagCount;
    current.feeWei += feeWei;
    current.dataBytes += dataBytes;
  }

  return groups;
}

/** Deterministic clientRequestId: keccak256 of the sorted cast hashes, comma-joined. */
export function deriveClientRequestId(castHashes: string[]): Hex {
  const sorted = [...castHashes].map((h) => h.toLowerCase()).sort();
  return normalizeClientRequestId(keccak256(toBytes(sorted.join(","))));
}

/**
 * One input per job. Each carries the job's prebuilt target-data envelope,
 * or the empty envelope (version 0, "0x") when the job has none. The bytes
 * are copied as given, never rebuilt here, so the signed inputsHash covers
 * exactly what was validated.
 */
export function buildPayload(jobs: ResolvedJob[], maxTagsPerRecord: number): TagExecutionPayload {
  return {
    inputs: jobs.map((job) => {
      const { targetDataVersion, targetData } = envelopeOf(job);
      return {
        targetURI: job.targetURI,
        tagStrings: truncateTags(job.tags, maxTagsPerRecord).kept,
        recordType: job.recordType,
        targetDataVersion,
        targetData,
      };
    }),
  };
}

/** Build the unsigned request, payload and request hash for one batch. */
export function buildRequest(
  jobs: ResolvedJob[],
  ctx: RequestContext,
): { request: AuthorizedTagRequest; payload: TagExecutionPayload; requestHash: Hex } {
  if (jobs.length === 0) throw new Error("buildRequest: no jobs");
  const tagger = getAddress(jobs[0].tagger);
  for (const job of jobs) {
    if (getAddress(job.tagger) !== tagger) throw new Error("buildRequest: one tagger per request");
  }

  const payload = buildPayload(jobs, ctx.maxTagsPerRecord);
  const violations = validateTargetDataBatch(
    payload.inputs.map(({ targetDataVersion, targetData }) => ({ targetDataVersion, targetData })),
  );
  if (violations.length > 0) {
    throw new Error(`buildRequest: target-data violation ${violations[0].error}`);
  }

  const request: AuthorizedTagRequest = {
    requestVersion: AUTHORIZED_REQUEST_VERSION,
    channel: getAddress(ctx.channel),
    action: APPLY_ACTION,
    attributionModeClaim: ASSERTED_ATTRIBUTION,
    tagger,
    inputsHash: hashExtendedTagExecutionPayload(payload),
    maxTotalFeeWei: ctx.maxTotalFeeWei.toString(),
    deadline: ctx.deadline,
    chainId: ctx.chainId,
    clientRequestId: deriveClientRequestId(jobs.map((j) => j.castHash)),
    policyRevision: ctx.policyRevision.toString(),
    requestSigner: getAddress(ctx.requestSigner),
  };

  return { request, payload, requestHash: hashAuthorizedTagRequest(request) };
}

/** Build and sign one batch. The signer must not be the tagger (that would resolve to SELF, not ASSERTED). */
export async function buildSignedRequest(
  jobs: ResolvedJob[],
  ctx: RequestContext,
  signer: { address: Address; sign: TypedDataSigner },
): Promise<SignedRequest> {
  const { request, payload, requestHash } = buildRequest(jobs, ctx);
  if (getAddress(request.tagger) === getAddress(signer.address)) {
    throw new Error("buildSignedRequest: tagger equals signer; ASSERTED attribution needs a distinct signer");
  }
  // The channel checks the signature against the signed requestSigner field.
  if (getAddress(request.requestSigner) !== getAddress(signer.address)) {
    throw new Error("buildSignedRequest: requestSigner is not the signing key's address");
  }
  const signature = await signer.sign(toAuthorizedTagRequestTypedData(request));
  return {
    requestHash,
    clientRequestId: request.clientRequestId as Hex,
    channel: request.channel,
    tagger: request.tagger,
    jobIds: jobs.map((j) => j.jobId),
    request,
    payload,
    signature,
    deadline: request.deadline,
  };
}

/** applyTags call arguments from a stored request (bigint fields restored from the wire shape). */
export function toApplyTagsArgs(sr: SignedRequest) {
  const r = sr.request;
  return [
    {
      requestVersion: r.requestVersion,
      channel: r.channel,
      action: r.action,
      attributionModeClaim: r.attributionModeClaim,
      tagger: r.tagger,
      inputsHash: r.inputsHash,
      maxTotalFeeWei: BigInt(r.maxTotalFeeWei),
      deadline: BigInt(r.deadline),
      chainId: BigInt(r.chainId),
      clientRequestId: normalizeClientRequestId(r.clientRequestId),
      policyRevision: BigInt(r.policyRevision),
      requestSigner: r.requestSigner,
    },
    {
      inputs: sr.payload.inputs.map((input) => ({
        targetURI: input.targetURI,
        tagStrings: input.tagStrings,
        recordType: input.recordType,
        targetDataVersion: input.targetDataVersion,
        targetData: input.targetData,
      })),
    },
    {
      requestSignature: sr.signature,
      // ASSERTED: no delegation. The struct is still ABI-encoded, so send zeros.
      delegation: {
        version: 0,
        tagger: "0x0000000000000000000000000000000000000000",
        channel: "0x0000000000000000000000000000000000000000",
        validUntil: 0n,
        epoch: 0n,
        chainId: 0n,
      },
      delegationSignature: "0x",
    },
  ] as const;
}
