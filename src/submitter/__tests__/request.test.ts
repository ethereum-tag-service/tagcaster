import {
  type AbiEvent,
  type AbiFunction,
  encodeAbiParameters,
  getAddress,
  keccak256,
  recoverTypedDataAddress,
  toEventSelector,
  toFunctionSelector,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  hashAuthorizedTagRequest,
  hashExtendedTagExecutionPayload,
  normalizeClientRequestId,
  toAuthorizedTagRequestTypedData,
} from "../../vendor/channel-api-types/canonicalize.js";
import { channelApiHashFixtures } from "../../vendor/channel-api-types/hashFixtures.js";
import { classifyTargetData } from "../../vendor/channel-api-types/metadataV0.js";
import {
  EMPTY_TARGET_DATA_ENVELOPE,
  MAX_TARGET_DATA_BYTES_PER_INPUT,
  MAX_TARGET_DATA_BYTES_PER_TX,
  type TargetDataEnvelope,
  targetDataByteLength,
  validateTargetDataBatch,
} from "../../vendor/channel-api-types/targetData.js";
import { ChannelApiPolicyPluginABI, ETSChannelABI, ETSCoreABI } from "../../vendor/contracts/abis.js";
import { channelApiPolicyAbi, etsChannelAbi, etsCoreFeeAbi } from "../abi.js";
import {
  type ResolvedJob,
  buildRequest,
  buildSignedRequest,
  deriveClientRequestId,
  dropUnaffordableTargetData,
  effectiveFeeCeilingWei,
  effectiveMaxRecords,
  estimateRecordFeeWei,
  planRequests,
  toApplyTagsArgs,
  truncateTags,
} from "../request.js";
import { buildCastTargetData } from "../targetData.js";
import type { PolicySnapshot } from "../types.js";

// Anvil dev keys. Never real keys.
const SIGNER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const TAGGER_A = getAddress("0x2222222222222222222222222222222222222222");
const TAGGER_B = getAddress("0x3333333333333333333333333333333333333333");
const CHANNEL = getAddress("0x1111111111111111111111111111111111111111");

function job(id: string, tagger: string, tags: string[], attemptCount = 0): ResolvedJob {
  return {
    jobId: id,
    castHash: id,
    fid: 1,
    tagger,
    targetURI: `https://warpcast.com/~/conversations/0x${id}`,
    recordType: "discovery",
    tags,
    tagCount: tags.length,
    status: "PENDING",
    attemptCount,
    createdAt: "2026-11-27T00:00:00.000Z",
    updatedAt: "2026-11-27T00:00:00.000Z",
  };
}

/** A validated cast-metadata envelope, as the submitter builds it. */
function envelope(username: string, castText: string): TargetDataEnvelope {
  const built = buildCastTargetData({ authorUsername: username, castText, castTimestamp: 1_796_000_000 });
  if (built.kind !== "metadata") throw new Error("test envelope did not validate");
  return built.envelope;
}

function withData(j: ResolvedJob, username: string, castText: string): ResolvedJob {
  return { ...j, targetData: envelope(username, castText) };
}

// Fees as deployed on Base Sepolia: 1e14 per tag, 1e14 per input with target data.
const FEES = { maxFeePerRequestWei: 10n ** 16n, taggingFeeWei: 10n ** 14n, targetDataFeeWei: 10n ** 14n };
const policy: PolicySnapshot = {
  policyRevision: 7n,
  maxRecordsPerRequest: 3,
  maxTagsPerRecord: 2,
  maxTagsPerRequest: 5,
  ...FEES,
};
/** The default TAGCASTER_MAX_TOTAL_FEE_WEI. */
const MAX_FEE = 10n ** 16n;

const ctx = {
  channel: CHANNEL,
  requestSigner: SIGNER.address,
  chainId: 84532,
  policyRevision: 7n,
  maxTotalFeeWei: 10n ** 15n,
  deadline: 1_900_000_000,
  maxTagsPerRecord: 2,
};

describe("hash parity with vendored channel-api-types fixtures", () => {
  for (const fixture of channelApiHashFixtures) {
    it(`${fixture.name}: inputsHash, requestHash, clientRequestId`, () => {
      expect(hashExtendedTagExecutionPayload(fixture.payload)).toBe(fixture.expected.inputsHash);
      expect(hashAuthorizedTagRequest(fixture.request)).toBe(fixture.expected.requestHash);
      expect(normalizeClientRequestId(fixture.request.clientRequestId)).toBe(
        fixture.expected.normalizedClientRequestId,
      );
    });

    it(`${fixture.name}: applyTags payload ABI encoding hashes to inputsHash (ETSChannel._hashPayload)`, () => {
      const sr = {
        requestHash: fixture.expected.requestHash,
        clientRequestId: fixture.expected.normalizedClientRequestId,
        channel: fixture.request.channel,
        tagger: fixture.request.tagger,
        jobIds: [],
        request: fixture.request,
        payload: fixture.payload,
        signature: "0x" as const,
        deadline: fixture.request.deadline,
      };
      const [, payloadArg] = toApplyTagsArgs(sr);
      const payloadParam = etsChannelAbi[0].inputs[1];
      // keccak256(abi.encode(payload)) with payload a single struct argument.
      expect(keccak256(encodeAbiParameters([payloadParam], [payloadArg]))).toBe(fixture.expected.inputsHash);
    });
  }
});

describe("buildRequest", () => {
  it("builds an ASSERTED applyTags request whose inputsHash covers the truncated payload", () => {
    const jobs = [job("aa", TAGGER_A, ["#one", "#two", "#three"]), job("bb", TAGGER_A, ["#four"])];
    const { request, payload, requestHash } = buildRequest(jobs, ctx);

    expect(request).toMatchObject({
      requestVersion: 2,
      channel: CHANNEL,
      action: 0,
      attributionModeClaim: 0,
      tagger: TAGGER_A,
      maxTotalFeeWei: "1000000000000000",
      deadline: 1_900_000_000,
      chainId: 84532,
      policyRevision: "7",
      requestSigner: SIGNER.address,
    });
    expect(payload.inputs.map((i) => i.tagStrings)).toEqual([["#one", "#two"], ["#four"]]);
    expect(payload.inputs.every((i) => i.targetDataVersion === 0 && i.targetData === "0x")).toBe(true);
    expect(request.inputsHash).toBe(hashExtendedTagExecutionPayload(payload));
    expect(requestHash).toBe(hashAuthorizedTagRequest(request));
  });

  it("derives clientRequestId deterministically from the sorted cast hashes", () => {
    const a = deriveClientRequestId(["bb", "AA"]);
    expect(a).toBe(deriveClientRequestId(["aa", "bb"]));
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(a).not.toBe(deriveClientRequestId(["aa"]));
    const { request } = buildRequest([job("bb", TAGGER_A, ["#x"]), job("aa", TAGGER_A, ["#y"])], ctx);
    expect(request.clientRequestId).toBe(a);
  });

  it("rejects mixed taggers", () => {
    expect(() => buildRequest([job("aa", TAGGER_A, ["#x"]), job("bb", TAGGER_B, ["#y"])], ctx)).toThrow(
      /one tagger/,
    );
  });
});

describe("buildSignedRequest", () => {
  it("signs EIP-712 typed data that recovers to the signer (not the tagger)", async () => {
    const sr = await buildSignedRequest([job("aa", TAGGER_A, ["#x"])], ctx, {
      address: SIGNER.address,
      sign: (td) => SIGNER.signTypedData(td),
    });
    const recovered = await recoverTypedDataAddress({
      ...toAuthorizedTagRequestTypedData(sr.request),
      signature: sr.signature,
    });
    expect(recovered).toBe(SIGNER.address);
    expect(recovered).not.toBe(sr.tagger);
    expect(sr.jobIds).toEqual(["aa"]);
    expect(sr.deadline).toBe(ctx.deadline);
  });

  it("refuses to sign when the tagger is the signer (would resolve to SELF)", async () => {
    await expect(
      buildSignedRequest([job("aa", SIGNER.address, ["#x"])], ctx, {
        address: SIGNER.address,
        sign: (td) => SIGNER.signTypedData(td),
      }),
    ).rejects.toThrow(/tagger equals signer/);
  });

  it("signs under the ETSChannel v2 domain, with requestSigner as a signed field", async () => {
    const sr = await buildSignedRequest([job("aa", TAGGER_A, ["#x"])], ctx, {
      address: SIGNER.address,
      sign: (td) => SIGNER.signTypedData(td),
    });
    const typed = toAuthorizedTagRequestTypedData(sr.request);
    expect(typed.domain).toMatchObject({ version: "2", chainId: 84532, verifyingContract: CHANNEL });
    expect(typed.types.AuthorizedTagRequest.at(-1)).toEqual({ name: "requestSigner", type: "address" });
    expect(typed.message.requestSigner).toBe(SIGNER.address);
    // A different signer in the signed struct is a different request.
    const other = buildRequest([job("aa", TAGGER_A, ["#x"])], { ...ctx, requestSigner: TAGGER_B });
    expect(other.requestHash).not.toBe(sr.requestHash);
  });

  it("refuses to sign a request whose requestSigner is another address", async () => {
    await expect(
      buildSignedRequest([job("aa", TAGGER_A, ["#x"])], { ...ctx, requestSigner: TAGGER_B }, {
        address: SIGNER.address,
        sign: (td) => SIGNER.signTypedData(td),
      }),
    ).rejects.toThrow(/requestSigner is not the signing key/);
  });

  it("passes requestSigner to applyTags as the request's last field", async () => {
    const sr = await buildSignedRequest([job("aa", TAGGER_A, ["#x"])], ctx, {
      address: SIGNER.address,
      sign: (td) => SIGNER.signTypedData(td),
    });
    const [requestArg] = toApplyTagsArgs(sr);
    expect(requestArg.requestVersion).toBe(2);
    expect(requestArg.requestSigner).toBe(SIGNER.address);
    const requestParam = etsChannelAbi[0].inputs[0];
    expect(requestParam.components.map((c) => c.name)).toEqual([
      "requestVersion",
      "channel",
      "action",
      "attributionModeClaim",
      "tagger",
      "inputsHash",
      "maxTotalFeeWei",
      "deadline",
      "chainId",
      "clientRequestId",
      "policyRevision",
      "requestSigner",
    ]);
  });
});

describe("ABI fragments match the vendored ETS v2 ABIs", () => {
  const signatures = (abi: readonly unknown[]) =>
    new Set(
      (abi as AbiFunction[])
        .filter((item) => item.type === "function")
        .map((item) => `${toFunctionSelector(item)} ${item.stateMutability}`),
    );
  const vendoredChannel = signatures(ETSChannelABI as readonly unknown[]);
  const vendoredPolicy = signatures(ChannelApiPolicyPluginABI as readonly unknown[]);
  const vendoredCore = signatures(ETSCoreABI as readonly unknown[]);

  it.each([
    ["ETSChannel", etsChannelAbi, vendoredChannel],
    ["ChannelApiPolicyPlugin", channelApiPolicyAbi, vendoredPolicy],
    ["ETS core", etsCoreFeeAbi, vendoredCore],
  ] as const)("every %s function the submitter calls exists with the same selector", (_, fragment, vendored) => {
    for (const item of (fragment as readonly unknown[]).filter(
      (i): i is AbiFunction => (i as AbiFunction).type === "function",
    )) {
      expect(vendored.has(`${toFunctionSelector(item)} ${item.stateMutability}`), item.name).toBe(true);
    }
  });

  it("the RequestAuthorized event matches the vendored policy plugin", () => {
    const fragment = channelApiPolicyAbi.find((i) => i.type === "event" && i.name === "RequestAuthorized");
    const vendored = (ChannelApiPolicyPluginABI as readonly AbiEvent[]).find(
      (i) => i.type === "event" && i.name === "RequestAuthorized",
    );
    expect(fragment && vendored && toEventSelector(fragment as AbiEvent)).toBe(vendored && toEventSelector(vendored));
  });
});

describe("planRequests", () => {
  it("puts one tagger per request and caps records per request", () => {
    const jobs = [
      job("1", TAGGER_A, ["#a"]),
      job("2", TAGGER_B, ["#b"]),
      job("3", TAGGER_A, ["#c"]),
      job("4", TAGGER_A, ["#d"]),
      job("5", TAGGER_A, ["#e"]),
    ];
    const groups = planRequests(jobs, policy, MAX_FEE).map((g) => g.map((j) => j.jobId));
    expect(groups).toEqual([["1", "3", "4"], ["2"], ["5"]]);
  });

  it("caps total tags per request after per-record truncation", () => {
    // maxTagsPerRecord 2, maxTagsPerRequest 5: 2 + 2 = 4, a third 2-tag record would be 6.
    const jobs = [job("1", TAGGER_A, ["#a", "#b", "#c"]), job("2", TAGGER_A, ["#d", "#e"]), job("3", TAGGER_A, ["#f", "#g"])];
    expect(planRequests(jobs, policy, MAX_FEE).map((g) => g.map((j) => j.jobId))).toEqual([["1", "2"], ["3"]]);
  });

  it("sends previously failed jobs alone", () => {
    const jobs = [job("1", TAGGER_A, ["#a"]), job("2", TAGGER_A, ["#b"], 1), job("3", TAGGER_A, ["#c"])];
    expect(planRequests(jobs, policy, MAX_FEE).map((g) => g.map((j) => j.jobId))).toEqual([["1", "3"], ["2"]]);
  });

  it("never exceeds the consensus cap of 10 inputs per tx", () => {
    const wide = { ...policy, maxRecordsPerRequest: 50, maxTagsPerRequest: 1000 };
    expect(effectiveMaxRecords(wide)).toBe(10);
    const jobs = Array.from({ length: 12 }, (_, i) => job(String(i), TAGGER_A, ["#t"]));
    expect(planRequests(jobs, wide, MAX_FEE).map((g) => g.length)).toEqual([10, 2]);
  });

  it("with the default policy (1 record per request) every job is its own request", () => {
    const fresh = { policyRevision: 0n, maxRecordsPerRequest: 1, maxTagsPerRecord: 5, maxTagsPerRequest: 5, ...FEES };
    expect(planRequests([job("1", TAGGER_A, ["#a"]), job("2", TAGGER_A, ["#b"])], fresh, MAX_FEE)).toHaveLength(2);
  });
});

describe("planRequests: fee ceiling and target-data size", () => {
  // The Tagcaster channel's limits on Base Sepolia.
  const live: PolicySnapshot = {
    policyRevision: 7n,
    // The v2 channel's limits (scripts/setup-v2-channel.mjs): sized to the quoter's gas budget.
    maxRecordsPerRequest: 5,
    maxTagsPerRecord: 5,
    maxTagsPerRequest: 25,
    ...FEES,
  };
  const ids = (groups: ResolvedJob[][]) => groups.map((g) => g.map((j) => j.jobId));
  const five = ["#a", "#b", "#c", "#d", "#e"];

  it("estimates a record at taggingFee per kept tag plus targetDataFee only with target data", () => {
    expect(estimateRecordFeeWei(1, EMPTY_TARGET_DATA_ENVELOPE, live)).toBe(10n ** 14n);
    expect(estimateRecordFeeWei(1, envelope("alice", "gm"), live)).toBe(2n * 10n ** 14n);
    expect(estimateRecordFeeWei(5, envelope("alice", "gm"), live)).toBe(6n * 10n ** 14n);
  });

  it("uses the lower of the signed ceiling and the channel's per-request ceiling", () => {
    expect(effectiveFeeCeilingWei(live, 10n ** 15n)).toBe(10n ** 15n);
    expect(effectiveFeeCeilingWei({ ...live, maxFeePerRequestWei: 10n ** 13n }, 10n ** 15n)).toBe(10n ** 13n);
  });

  it("the fullest request the live limits allow (5 records, 25 tags, all with target data) fits the default ceiling", () => {
    const jobs = Array.from({ length: 6 }, (_, i) => withData(job(`f${i}`, TAGGER_A, five), "alice", "x".repeat(300)));
    const groups = planRequests(jobs, live, MAX_FEE);
    expect(groups.map((g) => g.length)).toEqual([5, 1]);
    const fee = groups[0].reduce((sum, j) => sum + estimateRecordFeeWei(5, j.targetData!, live), 0n);
    expect(fee).toBe(3n * 10n ** 15n); // 25 tags + 5 target-data fees
    expect(fee <= MAX_FEE).toBe(true);
    const { payload } = buildRequest(groups[0], { ...ctx, maxTagsPerRecord: 5 });
    expect(validateTargetDataBatch(payload.inputs)).toEqual([]);
  });

  it("starts a new request when the target-data fee would pass the fee ceiling", () => {
    // Ceiling 5e14. With target data each 1-tag record costs 2e14: two fit, the third does not.
    const jobs = ["1", "2", "3", "4", "5"].map((id) => withData(job(id, TAGGER_A, ["#t"]), "alice", "gm"));
    expect(ids(planRequests(jobs, live, 5n * 10n ** 14n))).toEqual([["1", "2"], ["3", "4"], ["5"]]);
    // Without target data the same records cost 1e14 each: five fit.
    const bare = ["1", "2", "3", "4", "5"].map((id) => job(id, TAGGER_A, ["#t"]));
    expect(ids(planRequests(bare, live, 5n * 10n ** 14n))).toEqual([["1", "2", "3", "4", "5"]]);
  });

  it("counts the target-data fee only for inputs that carry target data", () => {
    // Ceiling 5e14: 2e14 (data) + 1e14 + 1e14 + 1e14 = 5e14 fits; the next data record does not.
    const jobs = [
      withData(job("1", TAGGER_A, ["#t"]), "alice", "gm"),
      job("2", TAGGER_A, ["#t"]),
      job("3", TAGGER_A, ["#t"]),
      job("4", TAGGER_A, ["#t"]),
      withData(job("5", TAGGER_A, ["#t"]), "alice", "gm"),
    ];
    expect(ids(planRequests(jobs, live, 5n * 10n ** 14n))).toEqual([["1", "2", "3", "4"], ["5"]]);
  });

  it("respects the channel's per-request ceiling when it is below the signed one", () => {
    const tight = { ...live, maxFeePerRequestWei: 4n * 10n ** 14n };
    const jobs = ["1", "2", "3"].map((id) => withData(job(id, TAGGER_A, ["#t"]), "alice", "gm"));
    expect(ids(planRequests(jobs, tight, MAX_FEE))).toEqual([["1", "2"], ["3"]]);
  });

  it("a single record over the ceiling still gets its own request", () => {
    const jobs = [withData(job("1", TAGGER_A, five), "alice", "gm"), withData(job("2", TAGGER_A, five), "alice", "gm")];
    expect(ids(planRequests(jobs, live, 10n ** 14n))).toEqual([["1"], ["2"]]);
  });

  it("a lone record over the ceiling with target data, but within it without, loses its target data", () => {
    // Ceiling 5e14. 5 tags + target data = 6e14 (over); 5 tags alone = 5e14 (fits).
    const ceiling = 5n * 10n ** 14n;
    const heavy = withData(job("1", TAGGER_A, five), "alice", "gm");
    const light = withData(job("2", TAGGER_A, ["#t"]), "alice", "gm"); // 2e14: keeps its data
    const bare = job("3", TAGGER_A, five); // no target data to drop
    const result = dropUnaffordableTargetData([heavy, light, bare], live, ceiling);

    expect(result.dropped).toEqual(["1"]);
    expect(result.jobs.map((j) => j.jobId)).toEqual(["1", "2", "3"]);
    expect(result.jobs[0].targetData).toEqual({ targetDataVersion: 0, targetData: "0x" });
    expect(result.jobs[1].targetData).toEqual(light.targetData);
    expect(result.jobs[2].targetData).toBeUndefined();
    expect(heavy.targetData!.targetDataVersion).toBe(1); // input not mutated

    // Every planned request is now within the ceiling, and the payload carries the decision.
    for (const group of planRequests(result.jobs, live, ceiling)) {
      const fee = group.reduce(
        (sum, j) => sum + estimateRecordFeeWei(j.tags.length, j.targetData ?? EMPTY_TARGET_DATA_ENVELOPE, live),
        0n,
      );
      expect(fee <= ceiling).toBe(true);
    }
    const { payload } = buildRequest([result.jobs[0]], { ...ctx, maxTagsPerRecord: 5 });
    expect(payload.inputs[0]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });
  });

  it("applies the same rule to a retried job (attemptCount > 0), which is planned alone", () => {
    const ceiling = 5n * 10n ** 14n;
    const retried = withData(job("1", TAGGER_A, five, 1), "alice", "gm");
    const result = dropUnaffordableTargetData([retried], live, ceiling);
    expect(result.dropped).toEqual(["1"]);
    expect(result.jobs[0].targetData).toEqual({ targetDataVersion: 0, targetData: "0x" });
    expect(ids(planRequests(result.jobs, live, ceiling))).toEqual([["1"]]);

    // A retried job that fits keeps its target data.
    const fits = withData(job("2", TAGGER_A, ["#t"], 1), "alice", "gm");
    expect(dropUnaffordableTargetData([fits], live, ceiling)).toEqual({ jobs: [fits], dropped: [] });
  });

  it("counts kept tags only, uses the lower ceiling, and leaves a record that is over the ceiling even without target data", () => {
    // maxTagsPerRecord 5: seven tags are estimated as five.
    const seven = withData(job("1", TAGGER_A, [...five, "#f", "#g"]), "alice", "gm");
    expect(dropUnaffordableTargetData([seven], live, 6n * 10n ** 14n).dropped).toEqual([]);
    // The channel's per-request ceiling is the lower one here.
    const tight = { ...live, maxFeePerRequestWei: 5n * 10n ** 14n };
    expect(dropUnaffordableTargetData([seven], tight, MAX_FEE).dropped).toEqual(["1"]);
    // Over the ceiling with or without target data: nothing to gain, left unchanged.
    const hopeless = withData(job("2", TAGGER_A, five), "alice", "gm");
    const result = dropUnaffordableTargetData([hopeless], live, 10n ** 14n);
    expect(result).toEqual({ jobs: [hopeless], dropped: [] });
  });

  it("keeps a request's target data within 16,384 bytes", () => {
    // 2,000-byte envelopes (not cast metadata; the planner counts any bytes): 8 fit, the 9th would be 18,000.
    const big: TargetDataEnvelope = { targetDataVersion: 1, targetData: `0x${"7b".repeat(2000)}` };
    const jobs: ResolvedJob[] = Array.from({ length: 10 }, (_, i) => ({ ...job(`b${i}`, TAGGER_A, ["#t"]), targetData: big }));
    // Record limit above 8, so the byte cap is what splits.
    const groups = planRequests(jobs, { ...live, maxRecordsPerRequest: 10, maxTagsPerRequest: 50 }, MAX_FEE);
    expect(groups.map((g) => g.length)).toEqual([8, 2]);
    for (const group of groups) {
      const { payload } = buildRequest(group, { ...ctx, maxTagsPerRecord: 5 });
      expect(validateTargetDataBatch(payload.inputs)).toEqual([]);
    }
  });

  it("ten casts with the longest possible title stay far below both byte caps", () => {
    const worst = envelope("a".repeat(64), `${'"'.repeat(99)} ${"é".repeat(200)}`);
    const bytes = targetDataByteLength(worst.targetData);
    expect(bytes).toBeLessThan(MAX_TARGET_DATA_BYTES_PER_INPUT / 2);
    expect(bytes * 10).toBeLessThan(MAX_TARGET_DATA_BYTES_PER_TX / 2);
  });
});

describe("buildRequest with target data", () => {
  it("mixes inputs with and without target data and signs over the exact bytes", () => {
    const withMeta = withData(job("aa", TAGGER_A, ["#one"]), "alice", "gm #one");
    const bare = job("bb", TAGGER_A, ["#two"]);
    const { request, payload } = buildRequest([withMeta, bare], ctx);

    expect(payload.inputs[0]).toMatchObject({ targetDataVersion: 1, targetData: withMeta.targetData!.targetData });
    expect(payload.inputs[1]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });
    expect(classifyTargetData(payload.inputs[0].targetDataVersion, payload.inputs[0].targetData)).toEqual({
      classification: "valid",
    });
    expect(classifyTargetData(payload.inputs[1].targetDataVersion, payload.inputs[1].targetData)).toEqual({
      classification: "none",
    });
    expect(validateTargetDataBatch(payload.inputs)).toEqual([]);
    expect(request.inputsHash).toBe(hashExtendedTagExecutionPayload(payload));
  });

  it("is deterministic: the same jobs give the same payload, inputsHash and requestHash", () => {
    const jobs = () => [withData(job("aa", TAGGER_A, ["#one"]), "alice", "gm #one"), job("bb", TAGGER_A, ["#two"])];
    const a = buildRequest(jobs(), ctx);
    const b = buildRequest(jobs(), ctx);
    expect(b.payload).toEqual(a.payload);
    expect(b.requestHash).toBe(a.requestHash);
  });

  it("target data changes the inputsHash but not the clientRequestId", () => {
    const bare = buildRequest([job("aa", TAGGER_A, ["#one"])], ctx);
    const meta = buildRequest([withData(job("aa", TAGGER_A, ["#one"]), "alice", "gm")], ctx);
    const renamed = buildRequest([withData(job("aa", TAGGER_A, ["#one"]), "alice2", "gm")], ctx);
    expect(meta.request.inputsHash).not.toBe(bare.request.inputsHash);
    expect(renamed.request.inputsHash).not.toBe(meta.request.inputsHash);
    expect(meta.request.clientRequestId).toBe(bare.request.clientRequestId);
    expect(renamed.request.clientRequestId).toBe(bare.request.clientRequestId);
  });

  it("applyTags arguments carry the envelope and hash to the signed inputsHash", () => {
    const { request, payload, requestHash } = buildRequest(
      [withData(job("aa", TAGGER_A, ["#one"]), "alice", "gm"), job("bb", TAGGER_A, ["#two"])],
      ctx,
    );
    const [, payloadArg] = toApplyTagsArgs({
      requestHash,
      clientRequestId: request.clientRequestId as `0x${string}`,
      channel: request.channel,
      tagger: request.tagger,
      jobIds: ["aa", "bb"],
      request,
      payload,
      signature: "0x",
      deadline: request.deadline,
    });
    expect(payloadArg.inputs[0].targetDataVersion).toBe(1);
    expect(payloadArg.inputs[1]).toMatchObject({ targetDataVersion: 0, targetData: "0x" });
    expect(keccak256(encodeAbiParameters([etsChannelAbi[0].inputs[1]], [payloadArg]))).toBe(request.inputsHash);
  });

  it("refuses an envelope the contract would reject (version 1 with no bytes)", () => {
    const bad: ResolvedJob = { ...job("aa", TAGGER_A, ["#one"]), targetData: { targetDataVersion: 1, targetData: "0x" } };
    expect(() => buildRequest([bad], ctx)).toThrow(/InvalidTargetDataEnvelope/);
  });
});

describe("truncateTags", () => {
  it("keeps the first N tags and returns the rest", () => {
    expect(truncateTags(["#a", "#b", "#c"], 2)).toEqual({ kept: ["#a", "#b"], dropped: ["#c"] });
    expect(truncateTags(["#a"], 5)).toEqual({ kept: ["#a"], dropped: [] });
  });
});
