import {
  type Abi,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  type Hex,
  HttpRequestError,
  InsufficientFundsError,
  encodeErrorResult,
} from "viem";
import { describe, expect, it } from "vitest";
import { etsChannelAbi, revertErrorAbi } from "../abi.js";
import { RPC_UNAUTHORIZED, type RevertClass, classifyError, rpcAuthStatus } from "../errors.js";

const CHANNEL = "0x1111111111111111111111111111111111111111";
const SIGNER = "0x2222222222222222222222222222222222222222";
const HASH = `0x${"ab".repeat(32)}` as Hex;

/** A revert as viem reports it from simulateContract against the typed applyTags ABI (no error entries). */
function revert(errorName: string, args: readonly unknown[], abi: Abi = revertErrorAbi): ContractFunctionExecutionError {
  const candidates = abi.filter(
    (item) => item.type === "error" && item.name === errorName && item.inputs.length === args.length,
  );
  const data = encodeErrorResult({ abi: candidates, errorName, args });
  const cause = new ContractFunctionRevertedError({ abi: etsChannelAbi, data, functionName: "applyTags" });
  return new ContractFunctionExecutionError(cause, { abi: etsChannelAbi, functionName: "applyTags", args: [] });
}

describe("classifyError", () => {
  const cases: Array<[string, readonly unknown[], RevertClass]> = [
    ["RequestHashAlreadyConsumed", [CHANNEL, HASH], "consumed"],
    ["StalePolicyRevision", [CHANNEL, 1n, 2n], "stale"],
    ["RequestExpired", [1n, 2n], "expired"],
    ["InsufficientFunds", [10n, 1n], "pause"],
    ["RequestFeeCeilingExceeded", [10n, 1n], "pause"],
    ["SpendCapExceeded", [CHANNEL, 1n, 2n, 3n, 4n], "pause"],
    ["FeeCeilingExceeded", [CHANNEL, 1n, 2n], "pause"],
    ["ApiDisabled", [CHANNEL], "pause"],
    ["FundingModeDisabled", [CHANNEL, 2], "pause"],
    ["AttributionModeDisabled", [CHANNEL, 0], "pause"],
    // Channel-level SignerNotAuthorized(address) and policy-level SignerNotAuthorized(address,address)
    ["SignerNotAuthorized", [SIGNER], "pause"],
    ["SignerExpired", [SIGNER, 1n, 2n], "pause"],
    ["SubmitterEmergencyDisabled", [SIGNER, CHANNEL], "pause"],
    ["RecordCountLimitExceeded", [CHANNEL, 2, 1], "limits"],
    ["TagsPerRecordLimitExceeded", [CHANNEL, 6, 5], "limits"],
    ["TotalTagsLimitExceeded", [CHANNEL, 6, 5], "limits"],
    // Listed content errors fail the request
    ["InputsHashMismatch", [HASH, HASH], "request"],
    ["InvalidTagFormat", [1n, 2n, 3n], "request"],
    ["NoTagsSupplied", [], "request"],
    ["InvalidTargetDataEnvelope", [0n, 1, 0n], "request"],
    ["RecordTypeTooLong", [99n], "request"],
    // ETS v2 content errors: one cast's tag or target, never the channel
    ["ControlCharacterInTag", [3n], "request"],
    ["DisallowedCharacterInTag", [3n], "request"],
    ["InvalidUtf8InTag", [3n], "request"],
    ["TargetURITooLong", [3000n], "request"],
    ["TooManyTagsInRecord", [1n, 91n], "request"],
    // ETS v2 channel-wide errors pause
    ["ValueNotAccepted", [1n], "pause"],
    ["RequestFeeExceedsQuote", [2n, 1n], "pause"],
    ["ChannelApiPolicyRejectedRequest", [HASH], "pause"],
    ["ProtocolPaused", [], "pause"],
    // ETS v2 quoter gas budget: depends on the batch, so the batch splits
    ["RequestOverGasBudget", [15_468_000n, 12_582_912n], "request"],
    // Systemic or unlisted errors pause, never fail jobs
    ["SignatureInvalid", [], "pause"],
    ["NotAuthorizedChannel", [CHANNEL, CHANNEL], "pause"],
    ["CallerNotChannel", [CHANNEL], "pause"],
    ["AccessGateDenied", [CHANNEL, SIGNER], "pause"],
    ["RequestChainIdMismatch", [1n, 2n], "pause"],
  ];

  for (const [name, args, kind] of cases) {
    it(`${name}(${args.length} args) -> ${kind}`, () => {
      const result = classifyError(revert(name, args));
      expect(result.name).toBe(name);
      expect(result.kind).toBe(kind);
    });
  }

  it("decodes the two-argument policy SignerNotAuthorized too", () => {
    expect(classifyError(revert("SignerNotAuthorized", [CHANNEL, SIGNER])).kind).toBe("pause");
  });

  it("maps a paused channel (Error(string)) to pause", () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] }],
      errorName: "Error",
      args: ["Pausable: paused"],
    });
    const cause = new ContractFunctionRevertedError({ abi: etsChannelAbi, data, functionName: "applyTags" });
    expect(classifyError(cause)).toMatchObject({ kind: "pause", name: "Pausable: paused" });
  });

  it("maps an unknown selector to pause (never fails jobs)", () => {
    const cause = new ContractFunctionRevertedError({ abi: etsChannelAbi, data: "0xdeadbeef", functionName: "applyTags" });
    expect(classifyError(cause).kind).toBe("pause");
  });

  it("maps an unlisted Error(string) reason to pause", () => {
    const data = encodeErrorResult({
      abi: [{ type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] }],
      errorName: "Error",
      args: ["something unexpected"],
    });
    const cause = new ContractFunctionRevertedError({ abi: etsChannelAbi, data, functionName: "applyTags" });
    expect(classifyError(cause).kind).toBe("pause");
  });

  it("maps submitter gas shortfall to pause", () => {
    expect(classifyError(new InsufficientFundsError()).kind).toBe("pause");
  });

  it("maps errors without revert data to transient", () => {
    expect(classifyError(new Error("fetch failed")).kind).toBe("transient");
  });
});

describe("a rejected RPC key", () => {
  const FAKE_KEY = "testAlchemyKey_0123456789abcdefXYZ";
  const URL = `https://base-sepolia.g.alchemy.com/v2/${FAKE_KEY}`;
  const http = (status: number) => new HttpRequestError({ url: URL, status, body: { method: "eth_call" }, details: "Must be authenticated!" });
  /** As viem throws it from readContract: the HTTP error wrapped in the contract-call error. */
  const wrapped = (status: number) =>
    new ContractFunctionExecutionError(http(status), { abi: etsChannelAbi, functionName: "applyTags", args: [] });

  it("finds 401 and 403 at any depth, and nothing else", () => {
    expect(rpcAuthStatus(http(401))).toBe(401);
    expect(rpcAuthStatus(wrapped(403))).toBe(403);
    expect(rpcAuthStatus(wrapped(429))).toBeNull();
    expect(rpcAuthStatus(http(500))).toBeNull();
    expect(rpcAuthStatus(new Error("401"))).toBeNull();
    expect(rpcAuthStatus(revert("RequestHashAlreadyConsumed", [CHANNEL, HASH]))).toBeNull();
  });

  it("classifies it as the RpcUnauthorized pause with a fixed message that carries no URL or key", () => {
    const classified = classifyError(wrapped(401));
    expect(classified).toEqual({
      kind: "pause",
      name: RPC_UNAUTHORIZED,
      message: "RPC key rejected (HTTP 401); redeploy to restage secrets",
    });
    expect(JSON.stringify(classified)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(classified)).not.toContain("alchemy");
  });

  it("leaves other HTTP failures transient", () => {
    expect(classifyError(wrapped(429)).kind).toBe("transient");
    expect(classifyError(http(503)).kind).toBe("transient");
  });
});
