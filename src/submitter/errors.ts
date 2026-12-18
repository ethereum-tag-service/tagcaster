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
 *
 * An RPC provider answering 401 or 403 is a pause named RpcUnauthorized: the
 * API key is rejected and nothing works until a redeploy restages it.
 */

import {
  BaseError,
  ContractFunctionRevertedError,
  type Hex,
  HttpRequestError,
  InsufficientFundsError,
  RpcRequestError,
  decodeErrorResult,
} from "viem";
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
  // ETS v2: the policy refused a request the channel passed it; value sent
  // with a sponsored request; a request that paid more than its quote; the
  // protocol paused. Channel-wide, never one request's content.
  "ChannelApiPolicyRejectedRequest",
  "ValueNotAccepted",
  "RequestFeeExceedsQuote",
  "ProtocolPaused",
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
  // ETSToken tag-character rules (ETS v2)
  "ControlCharacterInTag",
  "DisallowedCharacterInTag",
  "InvalidUtf8InTag",
  // ETS core input validation
  "NoTagsSupplied",
  "DuplicateTagInInput",
  "RecordTypeTooLong",
  "InvalidTargetDataEnvelope",
  "TargetDataSizeExceeded",
  "TargetDataBatchSizeExceeded",
  "ProvenanceFloorViolated",
  "TooManyTagsInRecord",
  // ETSTarget
  "EmptyTarget",
  "TargetURITooLong",
  // ETSChannel: payload does not match the signed inputsHash
  "InputsHashMismatch",
  // ETS v2 quoter: the request's gas estimate is above REQUEST_GAS_BUDGET.
  // It depends on the batch (records, tags, tags new to ETS, URI and data
  // bytes), not on the channel: jobs from a multi-record request retry
  // alone, and a record over the budget on its own fails.
  "RequestOverGasBudget",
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

/** Pause name for an RPC provider that rejects the API key. */
export const RPC_UNAUTHORIZED = "RpcUnauthorized";

/**
 * 401 or 403 when the RPC provider refused the request as unauthenticated or
 * forbidden: the API key is wrong, rotated or revoked. null otherwise.
 *
 * viem carries the HTTP status on two classes, depending on the response body:
 * HttpRequestError when the body is not a JSON-RPC error, and RpcRequestError
 * when it is. Alchemy answers a rejected key with HTTP 401 and the JSON-RPC
 * error -32600 "Must be authenticated!", so it arrives as RpcRequestError
 * (under InvalidRequestRpcError, "JSON is not a valid request object.").
 */
export function rpcAuthStatus(error: unknown): 401 | 403 | null {
  if (!(error instanceof BaseError)) return null;
  const rejected = (status: unknown): status is 401 | 403 => status === 401 || status === 403;
  const found = error.walk(
    (e) => (e instanceof HttpRequestError || e instanceof RpcRequestError) && rejected(e.status),
  );
  return found instanceof HttpRequestError || found instanceof RpcRequestError
    ? rejected(found.status)
      ? found.status
      : null
    : null;
}

/** What to tell the operator. Fixed text: it never carries the URL or the key. */
export function rpcUnauthorizedMessage(status: 401 | 403): string {
  return `RPC key rejected (HTTP ${status}); redeploy to restage secrets`;
}

/**
 * Classify an error thrown by viem from simulateContract, writeContract or
 * a receipt wait.
 */
export function classifyError(error: unknown): ClassifiedError {
  const message = error instanceof Error ? error.message.split("\n")[0] : String(error);

  // The provider rejects the key: every call fails until a redeploy. Pause, never "transient".
  const authStatus = rpcAuthStatus(error);
  if (authStatus) return { kind: "pause", name: RPC_UNAUTHORIZED, message: rpcUnauthorizedMessage(authStatus) };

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
