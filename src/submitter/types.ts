/**
 * Direct submitter types.
 *
 * Write path: tag_jobs (raw casts) -> resolve fid to tagger -> one
 * AuthorizedTagRequest per tagger, signed by the channel's authorized signer
 * (ASSERTED) -> ETSChannel.applyTags from Tagcaster's wallet (SPONSORED) ->
 * receipt -> CONFIRMED.
 */

import type { Address, Hex } from "viem";
import type { AuthorizedTagRequest, TagExecutionPayload } from "../vendor/channel-api-types/request.js";

/**
 * signed_requests.status:
 * - SIGNED: persisted, not yet seen broadcast by this process
 * - BROADCAST: sent at least once; tx_hash is the latest attempt
 * - PARKED: never broadcast again (stale policy or request-specific revert);
 *   the jobs go back to the queue once the request is provably dead
 * - CONFIRMED: consumed onchain; jobs CONFIRMED
 * - EXPIRED: provably dead (deadline passed, hash not consumed); jobs released
 */
export type SignedRequestStatus = "SIGNED" | "BROADCAST" | "PARKED" | "CONFIRMED" | "EXPIRED";

export interface SignedRequest {
  requestHash: Hex;
  clientRequestId: Hex;
  channel: Address;
  tagger: Address;
  jobIds: string[];
  request: AuthorizedTagRequest;
  payload: TagExecutionPayload;
  signature: Hex;
  /** Unix seconds; equals request.deadline. */
  deadline: number;
}

export interface StoredSignedRequest extends SignedRequest {
  status: SignedRequestStatus;
  penalize: boolean;
  txHash?: Hex;
  broadcastCount: number;
  lastError?: string;
}

/**
 * Onchain limits and fees for the channel: the request-size policy and
 * per-request fee ceiling from ChannelApiPolicyPlugin, and the protocol fees
 * from ETS core. Request planning uses the fees to keep each request's
 * protocol fee under the fee ceiling.
 */
export interface PolicySnapshot {
  policyRevision: bigint;
  maxRecordsPerRequest: number;
  maxTagsPerRecord: number;
  maxTagsPerRequest: number;
  /** ChannelApiPolicyPlugin.maxFeePerRequestWei: a request quoted above it reverts (FeeCeilingExceeded). */
  maxFeePerRequestWei: bigint;
  /** ETS.taggingFee: protocol fee per new tag. */
  taggingFeeWei: bigint;
  /** ETS.targetDataFee: flat protocol fee per input with a non-empty target-data envelope. */
  targetDataFeeWei: bigint;
}

/** Outcome of resolving a Farcaster fid to the cast author's ETH address. */
export type TaggerResolution =
  /** `username` is the author's Farcaster username when the account has a usable one. */
  | { status: "ok"; address: Address; username?: string }
  /** The fid has no usable address. The job fails; retrying will not help. */
  | { status: "not_found"; error: string }
  /** Resolution is unavailable right now (Neynar down, no API key). The job waits. */
  | { status: "unavailable"; error: string };

export interface TaggerResolver {
  resolve(fid: number): Promise<TaggerResolution>;
}
