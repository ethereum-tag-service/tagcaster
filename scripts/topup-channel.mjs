#!/usr/bin/env node
/**
 * Top up the Tagcaster channel's ETH balance (tagging fees) when it runs low.
 *
 *   node scripts/topup-channel.mjs            # decide, and deposit if needed
 *   node scripts/topup-channel.mjs --dry-run  # decide only; never sends
 *
 * Rule (owner decision 2026-11-28, tagcaster-dw5): when the channel balance is
 * below TOPUP_THRESHOLD_ETH, call ETSChannel.deposit() with TOPUP_AMOUNT_ETH
 * from the funder wallet, unless that would take the funder's deposits to
 * this channel in the current UTC day above TOPUP_DAILY_MAX_ETH. The daily
 * total is read from ChannelFunded events onchain, so there is no local state.
 *
 * Environment (values are never printed):
 *   TOPUP_FUNDER_KEY        required: private key of the funding wallet
 *   TOPUP_EXPECTED_FUNDER   optional: refuse unless the key's address matches
 *   ALCHEMY_API_KEY         required unless TOPUP_RPC_URL is set (the public
 *                           Base Sepolia RPC limits eth_getLogs to 200 blocks)
 *   TOPUP_RPC_URL           optional RPC override
 *   TOPUP_CHANNEL_ADDRESS   default: TAGCASTER_CHANNEL_ADDRESS
 *   TOPUP_THRESHOLD_ETH     default 0.03
 *   TOPUP_AMOUNT_ETH        default 0.2
 *   TOPUP_DAILY_MAX_ETH     default 0.5
 *
 * Prints one JSON line per run. Exit 0 on no-op or a confirmed deposit, 1 on
 * any error or a refused deposit (daily ceiling, low funder balance).
 */

import { createPublicClient, createWalletClient, formatEther, http, isAddress, parseAbiItem, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

const DRY_RUN = process.argv.includes("--dry-run");
const LOG_CHUNK_BLOCKS = 10_000n;
const GAS_RESERVE_WEI = parseEther("0.001");
const CHANNEL_FUNDED = parseAbiItem("event ChannelFunded(address indexed funder, uint256 amount)");
const DEPOSIT_ABI = [{ type: "function", name: "deposit", stateMutability: "payable", inputs: [], outputs: [] }];

function out(fields) {
  console.log(JSON.stringify({ time: new Date().toISOString(), dryRun: DRY_RUN, ...fields }));
}

function fail(reason, fields = {}) {
  out({ result: "error", reason, ...fields });
  process.exit(1);
}

function ethEnv(name, fallback) {
  const raw = process.env[name] ?? fallback;
  try {
    const wei = parseEther(raw);
    if (wei <= 0n) throw new Error();
    return wei;
  } catch {
    fail(`${name} must be a positive ETH amount`);
  }
}

function rpcUrl() {
  if (process.env.TOPUP_RPC_URL) return process.env.TOPUP_RPC_URL;
  const key = process.env.ALCHEMY_API_KEY;
  if (!key) fail("set ALCHEMY_API_KEY or TOPUP_RPC_URL");
  return `https://base-sepolia.g.alchemy.com/v2/${key}`;
}

function funderAccount() {
  let key = process.env.TOPUP_FUNDER_KEY?.trim();
  if (!key) fail("TOPUP_FUNDER_KEY is required");
  if (!key.startsWith("0x")) key = `0x${key}`;
  try {
    return privateKeyToAccount(key);
  } catch {
    fail("TOPUP_FUNDER_KEY is not a valid private key");
  }
}

/** Sum of ChannelFunded amounts from `funder` to `channel` since UTC midnight. */
async function fundedTodayWei(client, channel, funder) {
  const now = new Date();
  const midnight = BigInt(Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000));
  const latest = await client.getBlock();
  // Base produces a block every 2 s. Start an hour early so clock drift cannot
  // skip a deposit; logs before midnight are dropped by timestamp below.
  const span = (latest.timestamp - midnight) / 2n + 1_800n;
  let from = latest.number > span ? latest.number - span : 0n;
  let total = 0n;
  while (from <= latest.number) {
    const to = from + LOG_CHUNK_BLOCKS - 1n < latest.number ? from + LOG_CHUNK_BLOCKS - 1n : latest.number;
    const logs = await client.getLogs({ address: channel, event: CHANNEL_FUNDED, args: { funder }, fromBlock: from, toBlock: to });
    for (const log of logs) {
      const block = await client.getBlock({ blockNumber: log.blockNumber });
      if (block.timestamp >= midnight) total += log.args.amount;
    }
    from = to + 1n;
  }
  return total;
}

async function main() {
  const channel = process.env.TOPUP_CHANNEL_ADDRESS ?? process.env.TAGCASTER_CHANNEL_ADDRESS;
  if (!channel || !isAddress(channel)) fail("TOPUP_CHANNEL_ADDRESS (or TAGCASTER_CHANNEL_ADDRESS) must be an address");
  const threshold = ethEnv("TOPUP_THRESHOLD_ETH", "0.03");
  const amount = ethEnv("TOPUP_AMOUNT_ETH", "0.2");
  const dailyMax = ethEnv("TOPUP_DAILY_MAX_ETH", "0.5");
  if (amount > dailyMax) fail("TOPUP_AMOUNT_ETH is above TOPUP_DAILY_MAX_ETH");

  const account = funderAccount();
  const expected = process.env.TOPUP_EXPECTED_FUNDER;
  if (expected && expected.toLowerCase() !== account.address.toLowerCase()) {
    fail("funder key does not match TOPUP_EXPECTED_FUNDER", { funder: account.address, expected });
  }

  const transport = http(rpcUrl(), { timeout: 30_000, retryCount: 2 });
  const client = createPublicClient({ chain: baseSepolia, transport });
  const chainId = await client.getChainId();
  if (chainId !== baseSepolia.id) fail("RPC is not Base Sepolia", { chainId });

  const base = { channel, funder: account.address };
  const balance = await client.getBalance({ address: channel });
  if (balance >= threshold) {
    out({ result: "ok", ...base, channelBalanceEth: formatEther(balance), thresholdEth: formatEther(threshold) });
    return;
  }

  const today = await fundedTodayWei(client, channel, account.address);
  const status = {
    ...base,
    channelBalanceEth: formatEther(balance),
    thresholdEth: formatEther(threshold),
    amountEth: formatEther(amount),
    fundedTodayEth: formatEther(today),
    dailyMaxEth: formatEther(dailyMax),
  };
  if (today + amount > dailyMax) fail("daily ceiling reached; not depositing", status);

  const funderBalance = await client.getBalance({ address: account.address });
  if (funderBalance < amount + GAS_RESERVE_WEI) {
    fail("funder balance too low", { ...status, funderBalanceEth: formatEther(funderBalance) });
  }

  // Another sender using this wallet could have a tx in flight; wait for it
  // rather than racing its nonce.
  const [pending, mined] = await Promise.all([
    client.getTransactionCount({ address: account.address, blockTag: "pending" }),
    client.getTransactionCount({ address: account.address, blockTag: "latest" }),
  ]);
  if (pending > mined) fail("funder has a pending transaction; retry next run", status);

  if (DRY_RUN) {
    out({ result: "would-deposit", ...status });
    return;
  }

  const wallet = createWalletClient({ account, chain: baseSepolia, transport });
  const hash = await wallet.writeContract({ address: channel, abi: DEPOSIT_ABI, functionName: "deposit", value: amount });
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") fail("deposit reverted", { ...status, txHash: hash });
  const after = await client.getBalance({ address: channel });
  out({ result: "deposited", ...status, txHash: hash, block: receipt.blockNumber.toString(), channelBalanceAfterEth: formatEther(after) });
}

main().catch((error) => {
  // Name and message only: error objects can carry the RPC URL (with its API key).
  const message = String(error?.shortMessage ?? error?.message ?? error).replace(/\/v2\/[A-Za-z0-9_-]+/g, "/v2/<redacted>");
  fail("unexpected error", { name: error?.name, message });
});
