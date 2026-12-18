/**
 * Chain access for the direct submitter. The submitter depends on the
 * `ChainGateway` interface so its state machine can be unit-tested without a
 * node; `createViemChainGateway` is the real implementation.
 */

import {
  type Account,
  type Address,
  BaseError,
  type Chain,
  ContractFunctionRevertedError,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
  createPublicClient,
  createWalletClient,
} from "viem";
import { channelApiPolicyAbi, etsChannelAbi, etsCoreFeeAbi } from "./abi.js";
import { toApplyTagsArgs } from "./request.js";
import type { PolicySnapshot, SignedRequest } from "./types.js";

export type ReceiptStatus = "success" | "reverted";

export interface ChainGateway {
  /** Address that sends applyTags (msg.sender; SPONSORED funding mode). */
  readonly submitterAddress: Address;
  readPolicy(channel: Address): Promise<PolicySnapshot>;
  /**
   * ETSChannel.requestHashConsumed(requestHash) on `channel`, read at
   * `blockNumber` when given (so it is at least as fresh as that block).
   */
  isRequestHashConsumed(channel: Address, requestHash: Hex, blockNumber?: bigint): Promise<boolean>;
  /** Hash of the tx whose RequestAuthorized(channel, requestHash) log consumed the request, if found. */
  findRequestAuthorizedTx(channel: Address, requestHash: Hex): Promise<Hex | undefined>;
  latestBlock(): Promise<{ number: bigint; timestamp: number }>;
  /** Simulate applyTags. Throws the viem error on revert. */
  simulateApplyTags(sr: SignedRequest): Promise<void>;
  /** Broadcast applyTags. Returns the tx hash. Throws in dry-run mode. */
  sendApplyTags(sr: SignedRequest): Promise<Hex>;
  /** Wait for a receipt. Returns undefined on timeout. */
  waitForReceipt(txHash: Hex, timeoutMs: number): Promise<ReceiptStatus | undefined>;
  /** Receipt status if mined, "pending" if known but unmined, undefined if unknown (dropped or never sent). */
  getTxState(txHash: Hex): Promise<ReceiptStatus | "pending" | undefined>;
  /**
   * Replay a mined tx with eth_call at its block (same from/to/data/value) to
   * recover its revert reason. Resolves if the replay does not revert
   * (inconclusive); throws a ContractFunctionRevertedError on a revert, or
   * the RPC error if the replay itself fails.
   */
  replayTx(txHash: Hex): Promise<void>;
}

export interface ViemChainGatewayOptions {
  chain: Chain;
  transport: Transport;
  account: Account;
  /** ChannelApiPolicyPlugin address. Read from ETSChannel.channelApiPolicy() when omitted. */
  policyAddress?: Address;
  /** ETS core address. Read from ETSChannel.ets() when omitted. */
  etsCoreAddress?: Address;
  /**
   * How far back to scan for RequestAuthorized logs (default 2_000 blocks,
   * about 67 min on Base). A request lands before its deadline, so recent
   * blocks cover the normal case.
   */
  logLookbackBlocks?: bigint;
  /** eth_getLogs block range per call (default 200; public RPCs cap the range). */
  logChunkBlocks?: bigint;
  /** DRY_RUN: sendApplyTags throws instead of broadcasting. */
  dryRun?: boolean;
}

export class DryRunBroadcastError extends Error {
  constructor() {
    super("DRY_RUN: applyTags broadcast refused");
    this.name = "DryRunBroadcastError";
  }
}

export async function createViemChainGateway(
  channel: Address,
  options: ViemChainGatewayOptions,
): Promise<ChainGateway> {
  const publicClient: PublicClient = createPublicClient({ chain: options.chain, transport: options.transport });
  const walletClient: WalletClient = createWalletClient({
    chain: options.chain,
    transport: options.transport,
    account: options.account,
  });
  const policyAddress =
    options.policyAddress ??
    (await publicClient.readContract({ address: channel, abi: etsChannelAbi, functionName: "channelApiPolicy" }));
  // ETS core, as the channel knows it: the contract that quotes and collects
  // the protocol fees. Read on the first policy read, then kept.
  let etsCore: Address | undefined = options.etsCoreAddress;
  const etsCoreOf = async (ch: Address): Promise<Address> => {
    etsCore ??= await publicClient.readContract({ address: ch, abi: etsChannelAbi, functionName: "ets" });
    return etsCore;
  };
  const lookback = options.logLookbackBlocks ?? 2_000n;
  const chunk = options.logChunkBlocks ?? 200n;
  const account = options.account;

  return {
    submitterAddress: account.address,

    async readPolicy(ch) {
      const read = (functionName: "policyRevision" | "maxRecordsPerRequest" | "maxTagsPerRecord" | "maxTagsPerRequest") =>
        publicClient.readContract({ address: policyAddress, abi: channelApiPolicyAbi, functionName, args: [ch] });
      const etsCoreAddress = await etsCoreOf(ch);
      const readFee = (functionName: "taggingFee" | "targetDataFee") =>
        publicClient.readContract({ address: etsCoreAddress, abi: etsCoreFeeAbi, functionName });
      const [
        policyRevision,
        maxRecordsPerRequest,
        maxTagsPerRecord,
        maxTagsPerRequest,
        maxFeePerRequestWei,
        taggingFeeWei,
        targetDataFeeWei,
      ] = await Promise.all([
        read("policyRevision"),
        read("maxRecordsPerRequest"),
        read("maxTagsPerRecord"),
        read("maxTagsPerRequest"),
        publicClient.readContract({
          address: policyAddress,
          abi: channelApiPolicyAbi,
          functionName: "maxFeePerRequestWei",
          args: [ch],
        }),
        readFee("taggingFee"),
        readFee("targetDataFee"),
      ]);
      return {
        policyRevision: BigInt(policyRevision),
        maxRecordsPerRequest: Number(maxRecordsPerRequest),
        maxTagsPerRecord: Number(maxTagsPerRecord),
        maxTagsPerRequest: Number(maxTagsPerRequest),
        maxFeePerRequestWei,
        taggingFeeWei,
        targetDataFeeWei,
      };
    },

    isRequestHashConsumed(ch, requestHash, blockNumber) {
      // ETS v2: the channel marks request hashes consumed in its own storage.
      return publicClient.readContract({
        address: ch,
        abi: etsChannelAbi,
        functionName: "requestHashConsumed",
        args: [requestHash],
        ...(blockNumber !== undefined ? { blockNumber } : {}),
      });
    },

    async findRequestAuthorizedTx(ch, requestHash) {
      // Newest first, in chunks: the RPC caps the eth_getLogs block range.
      const latest = await publicClient.getBlockNumber();
      const floor = latest > lookback ? latest - lookback : 0n;
      for (let toBlock = latest; toBlock >= floor; toBlock -= chunk) {
        const fromBlock = toBlock - chunk + 1n > floor ? toBlock - chunk + 1n : floor;
        const logs = await publicClient.getContractEvents({
          address: policyAddress,
          abi: channelApiPolicyAbi,
          eventName: "RequestAuthorized",
          args: { channel: ch, requestHash },
          fromBlock,
          toBlock,
        });
        if (logs[0]) return logs[0].transactionHash ?? undefined;
        if (fromBlock === floor) break;
      }
      return undefined;
    },

    async latestBlock() {
      const block = await publicClient.getBlock({ blockTag: "latest" });
      return { number: block.number, timestamp: Number(block.timestamp) };
    },

    async simulateApplyTags(sr) {
      await publicClient.simulateContract({
        address: sr.channel,
        abi: etsChannelAbi,
        functionName: "applyTags",
        args: toApplyTagsArgs(sr),
        account,
      });
    },

    async sendApplyTags(sr) {
      if (options.dryRun) throw new DryRunBroadcastError();
      return walletClient.writeContract({
        address: sr.channel,
        abi: etsChannelAbi,
        functionName: "applyTags",
        args: toApplyTagsArgs(sr),
        account,
        chain: options.chain,
      });
    },

    async waitForReceipt(txHash, timeoutMs) {
      try {
        const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: timeoutMs });
        return receipt.status;
      } catch (error) {
        if (error instanceof Error && error.name === "WaitForTransactionReceiptTimeoutError") return undefined;
        throw error;
      }
    },

    async replayTx(txHash) {
      const [tx, receipt] = await Promise.all([
        publicClient.getTransaction({ hash: txHash }),
        publicClient.getTransactionReceipt({ hash: txHash }),
      ]);
      if (!tx.to) throw new Error(`replayTx: ${txHash} has no recipient`);
      try {
        await publicClient.call({
          account: tx.from,
          to: tx.to,
          data: tx.input,
          value: tx.value,
          blockNumber: receipt.blockNumber,
        });
      } catch (error) {
        // The revert data sits on whichever error in the chain carries it
        // (RawContractError, or the node's RpcRequestError `data`).
        const hasRevertData = (e: unknown) => {
          const data = (e as { data?: unknown }).data;
          return typeof data === "string" && /^0x[0-9a-fA-F]{8,}$/.test(data);
        };
        const carrier = error instanceof BaseError ? error.walk(hasRevertData) : undefined;
        const data = carrier ? (carrier as unknown as { data: string }).data : undefined;
        if (data) {
          throw new ContractFunctionRevertedError({ abi: etsChannelAbi, data: data as Hex, functionName: "applyTags" });
        }
        throw error;
      }
    },

    async getTxState(txHash) {
      try {
        const receipt = await publicClient.getTransactionReceipt({ hash: txHash });
        return receipt.status;
      } catch (error) {
        if (!(error instanceof Error && error.name === "TransactionReceiptNotFoundError")) throw error;
      }
      try {
        await publicClient.getTransaction({ hash: txHash });
        return "pending";
      } catch (error) {
        if (error instanceof Error && error.name === "TransactionNotFoundError") return undefined;
        throw error;
      }
    },
  };
}

/** Policy cache: onchain reads with a TTL, invalidated on StalePolicyRevision or limit reverts. */
export class PolicyCache {
  private cached: { value: PolicySnapshot; expiresAt: number } | null = null;

  constructor(
    private readonly read: () => Promise<PolicySnapshot>,
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async get(): Promise<PolicySnapshot> {
    if (this.cached && this.now() < this.cached.expiresAt) return this.cached.value;
    const value = await this.read();
    this.cached = { value, expiresAt: this.now() + this.ttlMs };
    return value;
  }

  invalidate(): void {
    this.cached = null;
  }
}
