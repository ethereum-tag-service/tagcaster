/**
 * Fork integration test: cast fixture -> tag_jobs -> applyTags -> CONFIRMED,
 * against an Anvil fork of Base Sepolia and a throwaway Postgres.
 *
 * Opt-in. Skipped unless TAGCASTER_FORK_TEST=1. Run it with
 * `scripts/fork-test.sh`, which starts both and tears them down.
 *
 * Uses only freshly generated keys funded with anvil_setBalance. Nothing is
 * sent to the real network.
 */

import { HubEventType, MessageType } from "@farcaster/hub-nodejs";
import {
  type Abi,
  type Address,
  type Hex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  parseEther,
  parseEventLogs,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN = process.env.TAGCASTER_FORK_TEST === "1";
const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8546";

// ETS Base Sepolia v2 (src/vendor/contracts/deployments.ts).
const FACTORY = getAddress("0x4c00Ac8CAF340166f3c68443Df031e666396e7DF");
const POLICY = getAddress("0x69917Ddfc49C1B0fA7dC8af213AB82bE62c9aB7b");
const ETS_CORE = getAddress("0xf5F5B9964074Ecab4e5CBbcA6A35f89bda95b6Ac");
const MULTICALL3 = getAddress("0xcA11bde05977b3631167028862bE2a173976CA11");
const SPONSORED = 2;
const ASSERTED = 0;

const multicall3Abi = [
  {
    name: "aggregate3",
    type: "function",
    stateMutability: "payable",
    inputs: [
      {
        name: "calls",
        type: "tuple[]",
        components: [
          { name: "target", type: "address" },
          { name: "allowFailure", type: "bool" },
          { name: "callData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      {
        name: "returnData",
        type: "tuple[]",
        components: [
          { name: "success", type: "bool" },
          { name: "returnData", type: "bytes" },
        ],
      },
    ],
  },
] as const;

/** A CastAdd hub event as the listener receives it (signature checks happen at the hub, not here). */
function castEvent(id: number, fid: number, hashByte: number, text: string) {
  return {
    type: HubEventType.MERGE_MESSAGE,
    id,
    mergeMessageBody: {
      message: {
        signatureScheme: 1,
        hash: new Uint8Array(20).fill(hashByte),
        data: {
          type: MessageType.CAST_ADD,
          fid,
          timestamp: 150_000_000,
          castAddBody: { text, embeds: [], mentions: [], mentionsPositions: [], embedsDeprecated: [] },
        },
      },
      deletedMessages: [],
    },
  };
}

describe.skipIf(!RUN)("fork: direct submitter against Base Sepolia contracts", () => {
  const owner = privateKeyToAccount(generatePrivateKey());
  const signerKeyHex = generatePrivateKey();
  const signer = privateKeyToAccount(signerKeyHex); // signer and submitter (MVP: one key)
  const taggers = [1, 2, 3, 4].map(() => privateKeyToAccount(generatePrivateKey()).address);
  const fids = { alice: 1001, bob: 1002 };
  const transport = http(RPC_URL);
  const publicClient = createPublicClient({ chain: baseSepolia, transport });
  const testClient = createTestClient({ chain: baseSepolia, mode: "anvil", transport });
  const ownerWallet = createWalletClient({ chain: baseSepolia, transport, account: owner });
  const signerWallet = createWalletClient({ chain: baseSepolia, transport, account: signer });
  let channel: Address;
  // Loaded after env is set (config reads env on first use).
  let mods: {
    abis: typeof import("../../vendor/contracts/abis.js");
    db: typeof import("../../db/index.js");
    schema: typeof import("../../db/schema.js");
  };

  async function send(hash: Promise<Hex>) {
    const receipt = await publicClient.waitForTransactionReceipt({ hash: await hash });
    expect(receipt.status).toBe("success");
    return receipt;
  }

  beforeAll(async () => {
    expect(await publicClient.getChainId()).toBe(84532);
    for (const a of [owner.address, signer.address]) {
      await testClient.setBalance({ address: a, value: parseEther("10") });
    }

    const abis = await import("../../vendor/contracts/abis.js");
    const factoryAbi = abis.ETSChannelFactoryABI as Abi;
    const policyAbi = abis.ChannelApiPolicyPluginABI as Abi;
    const channelAbi = abis.ETSChannelABI as Abi;

    // 1. Create a test channel (no role gate on addChannel).
    const name = `tcfork${Date.now() % 1_000_000_000}`;
    const { result, request } = await publicClient.simulateContract({
      address: FACTORY,
      abi: factoryAbi,
      functionName: "addChannel",
      args: [name],
      account: owner,
    });
    channel = getAddress(result as Address);
    await send(ownerWallet.writeContract(request));

    // 2. Configure its policy as the live Tagcaster channel: API on, SPONSORED
    // only, ASSERTED only, signer, size limits, risk caps (the v2 install
    // defaults are 1 record per request and 0.001 ETH per request).
    const policyCalls: Array<[string, unknown[]]> = [
      ["setApiEnabled", [channel, true]],
      ["setFundingMode", [channel, SPONSORED, true]],
      ["setAttributionMode", [channel, ASSERTED, true]],
      ["addSigner", [channel, signer.address, BigInt(Math.floor(Date.now() / 1000) + 365 * 86400)]],
      // The v2 Tagcaster limits, sized to the quoter's gas budget (scripts/setup-v2-channel.mjs).
      ["setRequestSizeLimits", [channel, 5, 5, 25]],
      ["setRiskCaps", [channel, parseEther("0.01"), parseEther("0.05"), 3600n]],
    ];
    for (const [functionName, args] of policyCalls) {
      await send(ownerWallet.writeContract({ address: POLICY, abi: policyAbi, functionName, args, chain: baseSepolia }));
    }

    // 3. Fund the channel's ETH balance (tagging fees are paid from it).
    await send(
      ownerWallet.writeContract({
        address: channel,
        abi: channelAbi,
        functionName: "deposit",
        value: parseEther("0.05"),
        chain: baseSepolia,
      }),
    );

    // 4. Point the processor config and DB at the fork.
    process.env.ENVIRONMENT = "baseSepolia";
    process.env.RPC_URL = RPC_URL;
    // The real config path: TAGCASTER_SIGNER_KEY is the signer and the submitter.
    process.env.TAGCASTER_SIGNER_KEY = signerKeyHex;
    process.env.TAGCASTER_CHANNEL_ADDRESS = channel;
    process.env.TAGCASTER_DRY_RUN = "false";
    // No test calls the Farcaster app API: the hidden-cast check is off here
    // (submitter.test.ts covers it with a fake; store.integration.test.ts covers its SQL).
    process.env.TAGCASTER_SKIP_HIDDEN_CASTS = "false";

    mods = {
      abis,
      db: await import("../../db/index.js"),
      schema: await import("../../db/schema.js"),
    };
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(mods.db.getDb(), { migrationsFolder: "drizzle/migrations" });
  }, 120_000);

  afterAll(async () => {
    if (mods) await mods.db.closeDatabase();
  });

  it("cast fixture -> tag_jobs -> applyTags -> CONFIRMED, record readable onchain (ASSERTED, SPONSORED)", async () => {
    const { getConfig } = await import("../../config/index.js");
    const { createDirectSubmitter } = await import("../index.js");
    const { StaticTaggerResolver } = await import("../resolver.js");
    const { CastProcessor } = await import("../../handlers/castProcessor.js");
    const { eq } = await import("drizzle-orm");
    const { tagJobs, signedRequests } = mods.schema;
    const db = mods.db.getDb();

    const config = await getConfig();
    expect(config.services.tagcasterChannelAddress).toBe(channel);

    // Ingest: raw casts into tag_jobs (no Neynar on this path).
    const processor = new CastProcessor({});
    await processor.processEvent(castEvent(1, fids.alice, 0xa1, "gm #forktest #tagcaster") as never);
    await processor.processEvent(castEvent(2, fids.bob, 0xb2, "#forktest one two") as never);
    await processor.processEvent(castEvent(3, fids.alice, 0xa3, "second #tagcaster cast") as never);
    const queued = await db.select().from(tagJobs);
    expect(queued.map((j) => [j.status, j.tagger])).toEqual([
      ["PENDING", null],
      ["PENDING", null],
      ["PENDING", null],
    ]);

    // Ingest stored what target data needs: the cast text and the cast time (150_000_000 s after the Farcaster epoch).
    expect(queued.map((j) => [j.castText, j.castTimestamp]).sort()).toEqual([
      ["#forktest one two", 1_759_459_200],
      ["gm #forktest #tagcaster", 1_759_459_200],
      ["second #tagcaster cast", 1_759_459_200],
    ]);

    // Submit. alice has a username; bob has none (his record goes out with empty target data).
    const submitter = await createDirectSubmitter(config, {
      resolver: new StaticTaggerResolver(
        { [fids.alice]: taggers[0], [fids.bob]: taggers[1] },
        { [fids.alice]: "alice" },
      ),
    });
    let result = await submitter.runCycle();
    for (let i = 0; i < 5 && result.kind !== "idle"; i++) result = await submitter.runCycle();
    expect(result.kind).toBe("idle");

    const jobs = await db.select().from(tagJobs);
    expect(jobs.every((j) => j.status === "CONFIRMED")).toBe(true);
    const requests = await db.select().from(signedRequests);
    expect(requests).toHaveLength(2); // one per tagger: alice (2 casts), bob (1 cast)
    expect(requests.every((r) => r.status === "CONFIRMED" && r.txHash)).toBe(true);
    const aliceRequest = requests.find((r) => getAddress(r.tagger) === taggers[0]);
    expect(aliceRequest?.jobIds).toHaveLength(2);

    // Receipt: RequestAuthorized with ASSERTED attribution and SPONSORED funding.
    const etsAbi = mods.abis.ETSCoreABI as Abi;
    const policyAbi = mods.abis.ChannelApiPolicyPluginABI as Abi;
    for (const r of requests) {
      const receipt = await publicClient.getTransactionReceipt({ hash: r.txHash as Hex });
      expect(receipt.status).toBe("success");
      expect(getAddress(receipt.from)).toBe(signer.address);
      const [authorized] = parseEventLogs({ abi: policyAbi, logs: receipt.logs, eventName: "RequestAuthorized" });
      expect(authorized.args).toMatchObject({ channel, requestHash: r.requestHash, attributionMode: ASSERTED, fundingMode: SPONSORED });
    }

    // Target data (tagcaster-u4g): alice's two inputs each emit a v0 observation
    // and pay one targetDataFee; bob's input (no username) emits and pays nothing.
    const { classifyTargetData } = await import("../../vendor/channel-api-types/metadataV0.js");
    const { hashTargetData } = await import("../../vendor/channel-api-types/targetData.js");
    const targetAbi = mods.abis.ETSTargetABI as Abi;
    const targetDataFee = (await publicClient.readContract({
      address: ETS_CORE,
      abi: etsAbi,
      functionName: "targetDataFee",
    })) as bigint;
    const observedTitles: string[] = [];
    for (const r of requests) {
      const receipt = await publicClient.getTransactionReceipt({ hash: r.txHash as Hex });
      const observed = parseEventLogs({ abi: targetAbi, logs: receipt.logs, eventName: "TargetDataObserved" }) as unknown as Array<{
        args: { tagger: Address; channel: Address; attributionMode: number; targetDataVersion: number; targetDataHash: Hex; targetData: Hex };
      }>;
      const feeLogs = parseEventLogs({ abi: etsAbi, logs: receipt.logs, eventName: "TargetDataFeeAccrued" }) as unknown as Array<{
        args: { channel: Address; amount: bigint };
      }>;
      const isAlice = getAddress(r.tagger) === taggers[0];
      expect(observed).toHaveLength(isAlice ? 2 : 0);
      expect(feeLogs.reduce((sum, l) => sum + l.args.amount, 0n)).toBe(isAlice ? 2n * targetDataFee : 0n);
      const inputs = (r.payload as { inputs: Array<{ targetDataVersion: number; targetData: Hex }> }).inputs;
      expect(inputs.map((i) => i.targetDataVersion)).toEqual(isAlice ? [1, 1] : [0]);
      for (const [i, log] of observed.entries()) {
        expect(log.args).toMatchObject({
          tagger: taggers[0],
          channel,
          attributionMode: ASSERTED,
          targetDataVersion: 1,
          targetData: inputs[i].targetData,
          targetDataHash: hashTargetData(inputs[i].targetData),
        });
        expect(classifyTargetData(1, log.args.targetData)).toEqual({ classification: "valid" });
        const metadata = JSON.parse(Buffer.from(log.args.targetData.slice(2), "hex").toString("utf8"));
        expect(metadata).toMatchObject({
          contentType: "application/vnd.farcaster.cast",
          semanticType: "https://schema.org/SocialMediaPosting",
          publishedAt: "2025-10-03T02:40:00Z",
        });
        expect(Object.keys(metadata).sort()).toEqual(["contentType", "publishedAt", "semanticType", "title"]);
        observedTitles.push(metadata.title);
      }
    }
    expect(observedTitles.sort()).toEqual(["@alice: gm #forktest #tagcaster", "@alice: second #tagcaster cast"]);

    // The records are readable onchain.
    for (const job of jobs) {
      const rawInput = {
        targetURI: job.targetUri,
        tagStrings: job.tags,
        recordType: job.recordType,
        targetDataVersion: 0,
        targetData: "0x",
      };
      const recordId = await publicClient.readContract({
        address: ETS_CORE,
        abi: etsAbi,
        functionName: "computeTaggingRecordIdFromRawInput",
        args: [rawInput, channel, job.tagger],
      });
      const [tagIds, , recordType, recordChannel, recordTagger] = (await publicClient.readContract({
        address: ETS_CORE,
        abi: etsAbi,
        functionName: "getTaggingRecordFromId",
        args: [recordId],
      })) as [bigint[], bigint, string, Address, Address];
      expect(tagIds).toHaveLength(job.tags.length);
      expect(recordType).toBe("discovery");
      expect(getAddress(recordChannel)).toBe(channel);
      expect(getAddress(recordTagger)).toBe(getAddress(job.tagger as string));

      expect(
        await publicClient.readContract({
          address: ETS_CORE,
          abi: etsAbi,
          functionName: "getTaggingRecordAttributionMode",
          args: [recordId],
        }),
      ).toBe(ASSERTED);
    }
    console.info(
      `[fork] channel ${channel}: ${jobs.length} casts -> ${requests.length} applyTags txs, all CONFIRMED: ${requests
        .map((r) => r.txHash)
        .join(", ")}`,
    );
  }, 120_000);

  it("a full batch of all-new tags (5 records × 5 tags, target data) lands within the v2 gas budget; the 6th record goes next", async () => {
    const { getConfig } = await import("../../config/index.js");
    const { createDirectSubmitter } = await import("../index.js");
    const { StaticTaggerResolver } = await import("../resolver.js");
    const { CastProcessor } = await import("../../handlers/castProcessor.js");
    const { eq } = await import("drizzle-orm");
    const { tagJobs, signedRequests } = mods.schema;
    const db = mods.db.getDb();

    // Tags no one has written on v2: every one is created (the costliest case).
    const run = Date.now().toString(36).replace(/[0-9]/g, (d) => "abcdefghij"[Number(d)]);
    const carol = { fid: 1003, tagger: privateKeyToAccount(generatePrivateKey()).address };
    const processor = new CastProcessor({});
    for (let i = 0; i < 6; i++) {
      const tags = Array.from({ length: 5 }, (_, t) => `#full${run}${"abcdef"[i]}${"vwxyz"[t]}`);
      await processor.processEvent(castEvent(10 + i, carol.fid, 0xc0 + i, `full batch ${tags.join(" ")}`) as never);
    }
    const queued = await db.select().from(tagJobs).where(eq(tagJobs.fid, carol.fid));
    expect(queued.map((j) => j.tags.length)).toEqual([5, 5, 5, 5, 5, 5]);

    const submitter = await createDirectSubmitter(await getConfig(), {
      resolver: new StaticTaggerResolver({ [carol.fid]: carol.tagger }, { [carol.fid]: "carol" }),
    });
    let result = await submitter.runCycle();
    for (let i = 0; i < 5 && result.kind !== "idle"; i++) result = await submitter.runCycle();
    expect(result.kind).toBe("idle");

    const jobs = await db.select().from(tagJobs).where(eq(tagJobs.fid, carol.fid));
    expect(jobs.every((j) => j.status === "CONFIRMED" && j.attemptCount === 0)).toBe(true);
    const requests = (await db.select().from(signedRequests)).filter((r) => getAddress(r.tagger) === carol.tagger);
    expect(requests.map((r) => r.jobIds.length).sort()).toEqual([1, 5]);
    for (const r of requests) {
      const receipt = await publicClient.getTransactionReceipt({ hash: r.txHash as Hex });
      expect(receipt.status).toBe("success");
      expect(receipt.gasUsed < 12_582_912n).toBe(true);
    }
  }, 120_000);

  it("the quoter rejects 6 records × 5 new tags with RequestOverGasBudget, classified as a request error", async () => {
    const { classifyError } = await import("../errors.js");
    const quoter = getAddress("0x7d91cAf4b147cA70DA6a88c839011F0AE7Fe7F30");
    const run = Date.now().toString(36).replace(/[0-9]/g, (d) => "abcdefghij"[Number(d)]);
    const inputs = Array.from({ length: 6 }, (_, i) => ({
      targetURI: `https://warpcast.com/~/conversations/0x${(0xd0 + i).toString(16).repeat(20)}`,
      tagStrings: Array.from({ length: 5 }, (_, t) => `#over${run}${"abcdef"[i]}${"vwxyz"[t]}`),
      recordType: "discovery",
      targetDataVersion: 0,
      targetData: "0x" as Hex,
    }));
    const error = await publicClient
      .readContract({
        address: quoter,
        abi: mods.abis.ETSQuoterABI as Abi,
        functionName: "quoteTaggingRequestFromRawInput",
        args: [ETS_CORE, inputs, channel, taggers[0], 0, ASSERTED],
      })
      .then(
        () => undefined,
        (e) => e,
      );
    expect(classifyError(error)).toMatchObject({ kind: "request", name: "RequestOverGasBudget" });
  }, 60_000);

  it("rebroadcast of a landed request: RequestHashAlreadyConsumed -> confirmed from the RequestAuthorized log", async () => {
    const { createViemChainGateway } = await import("../chain.js");
    const { classifyError } = await import("../errors.js");
    const { PostgresSubmitterStore } = await import("../store.js");
    const { getConfig } = await import("../../config/index.js");
    const { createDirectSubmitter } = await import("../index.js");
    const { StaticTaggerResolver } = await import("../resolver.js");

    const store = new PostgresSubmitterStore();
    const { signedRequests } = mods.schema;
    const [row] = await mods.db.getDb().select().from(signedRequests).limit(1);
    const sr = {
      requestHash: row.requestHash as Hex,
      clientRequestId: row.clientRequestId as Hex,
      channel: row.channel as Address,
      tagger: row.tagger as Address,
      jobIds: row.jobIds,
      request: row.request as never,
      payload: row.payload as never,
      signature: row.signature as Hex,
      deadline: row.deadline,
    };

    const gateway = await createViemChainGateway(channel, { chain: baseSepolia, transport, account: signer });
    const err = await gateway.simulateApplyTags(sr).then(
      () => undefined,
      (e) => e,
    );
    expect(classifyError(err)).toMatchObject({ kind: "consumed", name: "RequestHashAlreadyConsumed" });
    expect(await gateway.findRequestAuthorizedTx(channel, sr.requestHash)).toBe(row.txHash);

    // A lost-receipt state (BROADCAST, no tx hash recorded) resolves to CONFIRMED with the real tx.
    const submitter = await createDirectSubmitter(await getConfig(), { resolver: new StaticTaggerResolver({}) });
    const outcome = await submitter.drive({ ...sr, status: "BROADCAST", penalize: false, broadcastCount: 1 });
    expect(outcome).toEqual({ kind: "confirmed", txHash: row.txHash });
    expect((await store.listOpenRequests()).length).toBe(0);
  }, 60_000);

  it("Multicall3 aggregate3 of two signed requests lands in SPONSORED mode", async () => {
    const { buildSignedRequest } = await import("../request.js");
    const { etsChannelAbi } = await import("../abi.js");
    const { toApplyTagsArgs } = await import("../request.js");
    const { createViemChainGateway } = await import("../chain.js");
    const gateway = await createViemChainGateway(channel, { chain: baseSepolia, transport, account: signer });
    const policy = await gateway.readPolicy(channel);
    const block = await publicClient.getBlock();

    const requests = await Promise.all(
      [taggers[2], taggers[3]].map((tagger, i) =>
        buildSignedRequest(
          [
            {
              jobId: `mc${i}`,
              castHash: `mc${i}`,
              fid: 0,
              tagger,
              targetURI: `https://warpcast.com/~/conversations/0xmc${i}`,
              recordType: "discovery",
              tags: ["#multicall"],
              tagCount: 1,
              status: "PENDING",
              attemptCount: 0,
              createdAt: "",
              updatedAt: "",
            },
          ],
          {
            channel,
            requestSigner: signer.address,
            chainId: 84532,
            policyRevision: policy.policyRevision,
            maxTotalFeeWei: 10n ** 15n,
            deadline: Number(block.timestamp) + 600,
            maxTagsPerRecord: 5,
          },
          { address: signer.address, sign: (td) => signer.signTypedData(td) },
        ),
      ),
    );

    const calls = requests.map((sr) => ({
      target: channel,
      allowFailure: false,
      callData: encodeFunctionData({ abi: etsChannelAbi, functionName: "applyTags", args: toApplyTagsArgs(sr) }),
    }));
    const receipt = await send(
      signerWallet.writeContract({
        address: MULTICALL3,
        abi: multicall3Abi,
        functionName: "aggregate3",
        args: [calls],
        chain: baseSepolia,
      }),
    );
    const logs = parseEventLogs({
      abi: mods.abis.ChannelApiPolicyPluginABI as Abi,
      logs: receipt.logs,
      eventName: "RequestAuthorized",
    });
    expect(logs.map((l) => (l.args as { requestHash: Hex }).requestHash)).toEqual(requests.map((r) => r.requestHash));
    expect(logs.every((l) => (l.args as { fundingMode: number }).fundingMode === SPONSORED)).toBe(true);
    for (const sr of requests) expect(await gateway.isRequestHashConsumed(channel, sr.requestHash)).toBe(true);
    console.info(`[fork] Multicall3 aggregate3: 2 signed requests, SPONSORED, tx ${receipt.transactionHash}`);
  }, 60_000);

  it("replayTx decodes the reason of a mined, reverted applyTags (content error -> request)", async () => {
    const { buildSignedRequest, toApplyTagsArgs } = await import("../request.js");
    const { etsChannelAbi } = await import("../abi.js");
    const { createViemChainGateway } = await import("../chain.js");
    const { classifyError } = await import("../errors.js");
    const gateway = await createViemChainGateway(channel, { chain: baseSepolia, transport, account: signer });
    const policy = await gateway.readPolicy(channel);
    const block = await publicClient.getBlock();
    const sr = await buildSignedRequest(
      [
        {
          jobId: "bad",
          castHash: "bad",
          fid: 0,
          tagger: privateKeyToAccount(generatePrivateKey()).address,
          targetURI: "https://warpcast.com/~/conversations/0xbad",
          recordType: "discovery",
          tags: ["no hash prefix"], // invalid tag string: reverts in ETSToken
          tagCount: 1,
          status: "PENDING",
          attemptCount: 0,
          createdAt: "",
          updatedAt: "",
        },
      ],
      {
        channel,
        requestSigner: signer.address,
        chainId: 84532,
        policyRevision: policy.policyRevision,
        maxTotalFeeWei: 10n ** 16n,
        deadline: Number(block.timestamp) + 600,
        maxTagsPerRecord: 5,
      },
      { address: signer.address, sign: (td) => signer.signTypedData(td) },
    );

    // Explicit gas skips estimation, so the tx is mined and reverts.
    const txHash = await signerWallet.writeContract({
      address: channel,
      abi: etsChannelAbi,
      functionName: "applyTags",
      args: toApplyTagsArgs(sr),
      gas: 3_000_000n,
      chain: baseSepolia,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    expect(receipt.status).toBe("reverted");

    const error = await gateway.replayTx(txHash).then(
      () => undefined,
      (e) => e,
    );
    const classified = classifyError(error);
    expect(classified).toMatchObject({ kind: "request", name: "TagMustStartWithHash" });
    console.info(`[fork] reverted tx ${txHash} replayed: ${classified.name} -> ${classified.kind}`);
  }, 60_000);
});
