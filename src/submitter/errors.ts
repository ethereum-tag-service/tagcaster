/**
 * Map a failed simulation or broadcast to what the submitter does next.
 *
 * - consumed: the request already landed; find RequestAuthorized and confirm.
 * - pause: channel funding or policy blocks every request (funds, spend cap,
 *   API/funding/attribution mode off, signer or submitter not authorized,
 *   channel paused). Jobs stay PENDING; the submitter backs off and retries.
 * - stale: the signed policyRevision is behind. Refresh the policy cache and
 *   park the request; its jobs are re-batched once it is provably dead.
 * - limits: the request exceeds the live size limits (policy changed under the
 *   cache). Same handling as stale.
 * - expired: block.timestamp is past the signed deadline.
 * - request: a listed content error (REQUEST_ERRORS). Park it with a
 *   penalty: a lone job fails, jobs from a multi-record request retry alone.
 *   Unknown or unlisted reverts pause instead.
 * - transient: no revert data (RPC error, timeout). Nothing is known; retry.
 */

import { BaseError, ContractFunctionRevertedError, type Hex, InsufficientFundsError, decodeErrorResult } from "viem";
import { revertErrorAbi } from "./abi.js";

export type RevertClass = "consumed" | "pause" | "stale" | "limits" | "expired" | "request" | "transient";

export interface ClassifiedError {
  kind: RevertClass;
  /** Decoded custom error name, `Error(string)` reason, or the raw message. */
  name: string;
  message: string;
}

const PAUSE_ERRORS = new Set([
  // Channel balance and spend controls
  "InsufficientFunds",
  "SpendCapExceeded",
  "FeeCeilingExceeded",
  "RequestFeeCeilingExceeded",
  // Policy switches
  "ApiDisabled",
  "FundingModeDisabled",
  "AttributionModeDisabled",
  "ChannelApiPolicyNotConfigured",
  "ChannelNotInstalled",
  // Signer and submitter authorization
  "SignerNotAuthorized",
  "SignerExpired",
  "SubmitterNotAuthorized",
  "SubmitterExpired",
  "SubmitterEmergencyDisabled",
]);

const LIMIT_ERRORS = new Set([
  "RecordCountLimitExceeded",
  "TagsPerRecordLimitExceeded",
  "TotalTagsLimitExceeded",
  "TooManyTaggingInputs",
]);

/** OpenZeppelin Pausable reason strings (channel paused by owner or platform). */
const PAUSE_REASONS = new Set(["Pausable: paused"]);

/**
 * Reverts caused by one request's own content: a tag string, the target,
 * the record type, the target-data envelope, or a record that already holds
 * a stronger attribution. Only these fail jobs.
 */
const REQUEST_ERRORS = new Set([
  // ETSToken tag-string validation
  "InvalidTagFormat",
  "NumericOnlyTag",
  "SpacesInTag",
  "TagContainsPrefix",
  "TagMustStartWithHash",
  // ETS core input validation
  "NoTagsSupplied",
  "DuplicateTagInInput",
  "RecordTypeTooLong",
  "InvalidTargetDataEnvelope",
  "TargetDataSizeExceeded",
  "TargetDataBatchSizeExceeded",
  "ProvenanceFloorViolated",
  // ETSTarget
  "EmptyTarget",
  // ETSChannel: payload does not match the signed inputsHash
  "InputsHashMismatch",
]);

export function classifyErrorName(name: string): RevertClass {
  if (name === "RequestHashAlreadyConsumed") return "consumed";
  if (name === "StalePolicyRevision") return "stale";
  if (name === "RequestExpired") return "expired";
  if (LIMIT_ERRORS.has(name)) return "limits";
  if (REQUEST_ERRORS.has(name)) return "request";
  if (PAUSE_ERRORS.has(name) || PAUSE_REASONS.has(name)) return "pause";
  // Unknown or unlisted (channel-wide errors, unknown selectors, panics):
  // a config error must pause the queue, not drain it to FAILED_FINAL.
  return "pause";
}

function decodeRaw(raw: Hex): string | undefined {
  try {
    return decodeErrorResult({ abi: revertErrorAbi, data: raw }).errorName;
  } catch {
    return undefined;
  }
}

/**
 * Classify an error thrown by viem from simulateContract, writeContract or
 * a receipt wait.
 */
export function classifyError(error: unknown): ClassifiedError {
  const message = error instanceof Error ? error.message.split("\n")[0] : String(error);

  if (error instanceof BaseError) {
    // The submitter wallet cannot pay gas. Every request is blocked, so pause.
    if (error.walk((e) => e instanceof InsufficientFundsError)) {
      return { kind: "pause", name: "SubmitterInsufficientGasFunds", message };
    }

    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      const name =
        reverted.data?.errorName ??
        reverted.reason ??
        (reverted.raw ? decodeRaw(reverted.raw) : undefined) ??
        (reverted.signature ? `unknown:${reverted.signature}` : "unknown-revert");
      // `Error(string)` decodes to errorName "Error"; classify by its reason.
      const effectiveName = name === "Error" && reverted.reason ? reverted.reason : name;
      return { kind: classifyErrorName(effectiveName), name: effectiveName, message };
    }
  }

  return { kind: "transient", name: "transient", message };
}
