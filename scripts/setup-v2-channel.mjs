#!/usr/bin/env node
/**
 * Set up the Tagcaster channel on ETS Base Sepolia v2 and move the 2026-11-25
 * channel's balance into it (tagcaster-qg3; docs/RUNBOOK.md, "Cutover to ETS
 * Base Sepolia v2").
 *
 *   with-secrets ets -- node scripts/setup-v2-channel.mjs             # plan only; sends nothing
 *   with-secrets ets -- node scripts/setup-v2-channel.mjs --execute   # send the planned transactions
 *
 * Plan-then-execute. It reads the chain, then lists only the steps whose
 * state differs from the target, so a second run after a partial run
 * continues where the first stopped. Every transaction is sent from the
 * channel owner key, and needs owner approval.
 *
 *   1. ETSChannelFactory.addChannel("Tagcaster")
 *   2. policy.setApiEnabled(channel, true)
 *   3. policy.setFundingMode(channel, SPONSORED, true)
 *   4. policy.setAttributionMode(channel, ASSERTED, true)
 *   5. policy.addSigner(channel, signer, now + 180 days)
 *   6. policy.setRequestSizeLimits(channel, 5, 5, 25) (gas arithmetic at LIMITS)
 *   7. policy.setRiskCaps(channel, 0.01 ETH, 0.05 ETH, 3600 s)
 *   8. old channel: withdrawETH(owner, its balance, read again just before sending)
 *   9. channel.deposit() with the amount step 8 withdrew
 *
 * Owner decision 2026-12-18: the v2 channel is funded with the old channel's
 * balance; the top-up timer covers it afterwards. Withdrawing the old
 * channel's balance pauses a submitter still writing there
 * (InsufficientFunds; jobs stay PENDING). Disable the top-up timer first, or
 * it refills the old channel.
 *
 * Environment (values are never printed):
 *   TAGCASTER_OWNER_KEY   required with --execute; optional for the plan, which
 *                         then checks it matches the expected owner
 *   SETUP_RPC_URL         default https://sepolia.base.org (public, no key)
 *
 * Flags:
 *   --execute             send the planned transactions; without it nothing is sent
 *   --deposit-eth <eth>   deposit this amount from the owner in step 9 instead
 *                         (for a run interrupted between steps 8 and 9)
 *
 * Prints one JSON line per step. Exit 0 when the plan is empty or every step
 * confirmed; 1 on any error, a failed check or a reverted transaction.
 */

import {
  createPublicClient,
  createWalletClient,
  formatEther,
  getAddress,
  http,
  parseAbi,
  parseEther,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

// ETS Base Sepolia v2 (src/vendor/contracts/deployments.ts).
const ACCESS_CONTROLS = getAddress("0xF331143603Bd1c8D1aefb55C6Bab02e7274BA815");
const FACTORY = getAddress("0x4c00Ac8CAF340166f3c68443Df031e666396e7DF");
const POLICY = getAddress("0x69917Ddfc49C1B0fA7dC8af213AB82bE62c9aB7b");
// Tagcaster keys (BASE-SEPOLIA-DEPLOYMENT.md, Tagcaster channel).
const OWNER = getAddress("0xc0d2e5c324e0874E30773ED6df210c6759583f71");
const SIGNER = getAddress("0xf40fCF53FB64A44315AaF763A0E9cC8361fe73e8");
// The Tagcaster channel on the 2026-11-25 contracts.
const OLD_CHANNEL = getAddress("0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322");

const CHANNEL_NAME = "Tagcaster";
const SPONSORED = 2; // IChannelApiPolicy.FundingMode
const ASSERTED = 0; // IChannelApiPolicy.AttributionMode
// Sized to the v2 ETSQuoter gas budget (REQUEST_GAS_BUDGET 12,582,912) for
// the worst Tagcaster request: APPEND, every record and tag new to ETS, a
// 79-byte cast URL, record type "discovery", target data at the 2,048-byte
// per-record cap.
//   fixed      600,000 base + 1,000,000 router allowance          = 1,600,000
//   per record 350,000 + 79 × 780 + 9 × 20 + 2,048 × 32           =   477,336
//   per tag    105,000 appended + 220,000 created                 =   325,000
//   5 records, 25 tags: 1,600,000 + 5 × 477,336 + 25 × 325,000    = 12,111,680
// 6 records of 5 tags is 12,589,016, over the budget. The live quoter
// agrees (keyless eth_call, 2026-12-18, 405-byte envelopes): 5 × 5 passes;
// 6 × 5 reverts at 13,898,560; 10 × 3 without target data at 15,468,000.
const LIMITS = { maxRecords: 5, maxTagsPerRecord: 5, maxTagsPerRequest: 25 };
const RISK = { maxFeePerRequestWei: parseEther("0.01"), spendCapWei: parseEther("0.05"), windowSec: 3600n };
const SIGNER_VALIDITY_SECONDS = 180n * 86_400n;
/** Re-add the signer when its authorization ends within this many seconds. */
const SIGNER_RENEW_WITHIN_SECONDS = 30n * 86_400n;
const GAS_RESERVE_WEI = parseEther("0.002");

const accessControlsAbi = parseAbi([
  "function getChannelAddressFromName(string) view returns (address)",
  "function getChannelAddressFromOwner(address) view returns (address)",
]);
const factoryAbi = parseAbi(["function addChannel(string) returns (address)"]);
const channelAbi = parseAbi([
  "function getOwner() view returns (address)",
  "function channelApiPolicy() view returns (address)",
  "function deposit() payable",
  "function withdrawETH(address to, uint256 amount)",
]);
const policyAbi = parseAbi([
  "function apiEnabled(address) view returns (bool)",
  "function isFundingModeEnabled(address, uint8) view returns (bool)",
  "function isAttributionModeAccepted(address, uint8) view returns (bool)",
  "function signerValidUntil(address, address) view returns (uint64)",
  "function isRouterSubmitter(address, address) view returns (bool)",
  "function maxRecordsPerRequest(address) view returns (uint32)",
  "function maxTagsPerRecord(address) view returns (uint32)",
  "function maxTagsPerRequest(address) view returns (uint32)",
  "function maxFeePerRequestWei(address) view returns (uint256)",
  "function spendCapPerWindowWei(address) view returns (uint256 cap, uint256 windowSec)",
  "function setApiEnabled(address, bool)",
  "function setFundingMode(address, uint8, bool)",
  "function setAttributionMode(address, uint8, bool)",
  "function addSigner(address, address, uint64)",
  "function setRequestSizeLimits(address, uint32, uint32, uint32)",
  "function setRiskCaps(address, uint256, uint256, uint256)",
]);

const EXECUTE = process.argv.includes("--execute");
const NEW_CHANNEL = "<new channel>";

function out(fields) {
  console.log(
    JSON.stringify({ time: new Date().toISOString(), execute: EXECUTE, ...fields }, (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    ),
  );
}

function fail(reason, fields = {}) {
  out({ result: "error", reason, ...fields });
  process.exit(1);
}

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function ownerAccount() {
  let key = process.env.TAGCASTER_OWNER_KEY?.trim();
  if (!key) {
    if (EXECUTE) fail("TAGCASTER_OWNER_KEY is required with --execute");
    return undefined;
  }
  if (!key.startsWith("0x")) key = `0x${key}`;
  let account;
  try {
    account = privateKeyToAccount(key);
  } catch {
    fail("TAGCASTER_OWNER_KEY is not a valid private key");
  }
  if (getAddress(account.address) !== OWNER) fail("TAGCASTER_OWNER_KEY is not the expected owner", { owner: OWNER });
  return account;
}

/** Steps whose chain state differs from the target, in order. `channel` may be NEW_CHANNEL. */
async function plan(client, channel) {
  const steps = [];
  const exists = channel !== NEW_CHANNEL;
  const read = (functionName, args) => client.readContract({ address: POLICY, abi: policyAbi, functionName, args });
  const policyCall = (n, label, functionName, args) =>
    steps.push({ step: n, label, to: POLICY, abi: policyAbi, functionName, args });

  if (!exists) {
    steps.push({ step: 1, label: "addChannel", to: FACTORY, abi: factoryAbi, functionName: "addChannel", args: [CHANNEL_NAME] });
  }

  if (!exists || !(await read("apiEnabled", [channel]))) {
    policyCall(2, "setApiEnabled", "setApiEnabled", [channel, true]);
  }
  if (!exists || !(await read("isFundingModeEnabled", [channel, SPONSORED]))) {
    policyCall(3, "setFundingMode SPONSORED", "setFundingMode", [channel, SPONSORED, true]);
  }
  if (!exists || !(await read("isAttributionModeAccepted", [channel, ASSERTED]))) {
    policyCall(4, "setAttributionMode ASSERTED", "setAttributionMode", [channel, ASSERTED, true]);
  }
  const now = BigInt(Math.floor(Date.now() / 1000));
  const signerUntil = exists ? await read("signerValidUntil", [channel, SIGNER]) : 0n;
  if (signerUntil < now + SIGNER_RENEW_WITHIN_SECONDS) {
    policyCall(5, "addSigner", "addSigner", [channel, SIGNER, now + SIGNER_VALIDITY_SECONDS]);
  }
  const limits = exists
    ? await Promise.all([
        read("maxRecordsPerRequest", [channel]),
        read("maxTagsPerRecord", [channel]),
        read("maxTagsPerRequest", [channel]),
      ])
    : [];
  if (
    !exists ||
    limits[0] !== LIMITS.maxRecords ||
    limits[1] !== LIMITS.maxTagsPerRecord ||
    limits[2] !== LIMITS.maxTagsPerRequest
  ) {
    policyCall(6, "setRequestSizeLimits", "setRequestSizeLimits", [
      channel,
      LIMITS.maxRecords,
      LIMITS.maxTagsPerRecord,
      LIMITS.maxTagsPerRequest,
    ]);
  }
  const [maxFee, [cap, windowSec]] = exists
    ? await Promise.all([read("maxFeePerRequestWei", [channel]), read("spendCapPerWindowWei", [channel])])
    : [0n, [0n, 0n]];
  if (maxFee !== RISK.maxFeePerRequestWei || cap !== RISK.spendCapWei || windowSec !== RISK.windowSec) {
    policyCall(7, "setRiskCaps", "setRiskCaps", [channel, RISK.maxFeePerRequestWei, RISK.spendCapWei, RISK.windowSec]);
  }

  const depositOverride = argValue("--deposit-eth");
  let depositWei;
  if (depositOverride !== undefined) {
    try {
      depositWei = parseEther(depositOverride);
    } catch {
      fail("--deposit-eth must be an ETH amount");
    }
    if (depositWei <= 0n) fail("--deposit-eth must be positive");
  } else {
    const oldBalance = await client.getBalance({ address: OLD_CHANNEL });
    if (oldBalance > 0n) {
      steps.push({
        step: 8,
        label: "withdraw old channel balance",
        to: OLD_CHANNEL,
        abi: channelAbi,
        functionName: "withdrawETH",
        args: [OWNER, oldBalance],
        amountEth: formatEther(oldBalance),
      });
      depositWei = oldBalance;
    }
  }
  if (depositWei) {
    steps.push({
      step: 9,
      label: "deposit into the v2 channel",
      to: channel,
      abi: channelAbi,
      functionName: "deposit",
      args: [],
      value: depositWei,
      amountEth: formatEther(depositWei),
    });
  }
  return steps;
}

/** The channel's policy state and balances as the chain reports them; compare with the targets. */
async function readBack(client, channel) {
  const balances = {
    oldChannelBalanceEth: formatEther(await client.getBalance({ address: OLD_CHANNEL })),
  };
  if (channel === NEW_CHANNEL) return { channel, ...balances };
  const read = (functionName, args) => client.readContract({ address: POLICY, abi: policyAbi, functionName, args });
  const [api, sponsored, asserted, signerUntil, router, maxRecords, maxTagsPerRecord, maxTagsPerRequest, maxFee, cap, policy, balance] =
    await Promise.all([
      read("apiEnabled", [channel]),
      read("isFundingModeEnabled", [channel, SPONSORED]),
      read("isAttributionModeAccepted", [channel, ASSERTED]),
      read("signerValidUntil", [channel, SIGNER]),
      read("isRouterSubmitter", [channel, SIGNER]),
      read("maxRecordsPerRequest", [channel]),
      read("maxTagsPerRecord", [channel]),
      read("maxTagsPerRequest", [channel]),
      read("maxFeePerRequestWei", [channel]),
      read("spendCapPerWindowWei", [channel]),
      client.readContract({ address: channel, abi: channelAbi, functionName: "channelApiPolicy" }),
      client.getBalance({ address: channel }),
    ]);
  return {
    channel,
    channelApiPolicy: policy,
    apiEnabled: api,
    sponsoredEnabled: sponsored,
    assertedAccepted: asserted,
    signerValidUntil: new Date(Number(signerUntil) * 1000).toISOString(),
    signerIsRouterSubmitter: router,
    sizeLimits: [maxRecords, maxTagsPerRecord, maxTagsPerRequest],
    maxFeePerRequestEth: formatEther(maxFee),
    spendCap: { capEth: formatEther(cap[0]), windowSec: cap[1] },
    channelBalanceEth: formatEther(balance),
    ...balances,
  };
}

/** Checks that stop the run before anything is planned or sent. */
async function preflight(client) {
  const chainId = await client.getChainId();
  if (chainId !== baseSepolia.id) fail("RPC is not Base Sepolia", { chainId });

  const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args });
  const byName = getAddress(await read(ACCESS_CONTROLS, accessControlsAbi, "getChannelAddressFromName", [CHANNEL_NAME]));
  const byOwner = getAddress(await read(ACCESS_CONTROLS, accessControlsAbi, "getChannelAddressFromOwner", [OWNER]));

  let channel = NEW_CHANNEL;
  if (byName !== zeroAddress) {
    if (byName !== byOwner) fail(`v2 channel "${CHANNEL_NAME}" is not the owner's channel`, { byName, byOwner, owner: OWNER });
    if (getAddress(await read(byName, channelAbi, "channelApiPolicy")) !== POLICY) {
      fail("v2 channel uses another policy plugin", { channel: byName });
    }
    channel = byName;
  } else if (byOwner !== zeroAddress) {
    // One channel per owner: addChannel would revert SenderOwnsChannel.
    fail("the owner already owns another v2 channel", { owner: OWNER, channel: byOwner });
  }

  if (getAddress(await read(OLD_CHANNEL, channelAbi, "getOwner")) !== OWNER) {
    fail("the owner does not own the 2026-11-25 channel", { oldChannel: OLD_CHANNEL });
  }
  if (channel !== NEW_CHANNEL) {
    const policyRead = (functionName, args) => read(POLICY, policyAbi, functionName, args);
    // A router submitter resolves to ROUTER funding instead of SPONSORED.
    if (await policyRead("isRouterSubmitter", [channel, SIGNER])) fail("the signer is a router submitter on the channel");
  }

  const [pending, mined] = await Promise.all([
    client.getTransactionCount({ address: OWNER, blockTag: "pending" }),
    client.getTransactionCount({ address: OWNER, blockTag: "latest" }),
  ]);
  if (pending > mined) fail("the owner has a pending transaction; retry after it is mined");
  return channel;
}

/** Simulate, send, wait for success. Returns the receipt. */
async function send(client, wallet, account, step) {
  const { request } = await client.simulateContract({
    address: step.to,
    abi: step.abi,
    functionName: step.functionName,
    args: step.args,
    value: step.value,
    account,
  });
  const hash = await wallet.writeContract(request);
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") fail("transaction reverted", { step: step.step, label: step.label, txHash: hash });
  out({ result: "sent", step: step.step, label: step.label, txHash: hash, block: receipt.blockNumber });
  return receipt;
}

function riskTarget() {
  return {
    maxFeePerRequestEth: formatEther(RISK.maxFeePerRequestWei),
    spendCap: { capEth: formatEther(RISK.spendCapWei), windowSec: RISK.windowSec },
  };
}

function describe(step) {
  const { abi: _abi, value: _value, ...shown } = step;
  return shown;
}

async function main() {
  const account = ownerAccount();
  const rpcUrl = process.env.SETUP_RPC_URL ?? "https://sepolia.base.org";
  const transport = http(rpcUrl, { timeout: 30_000, retryCount: 2 });
  const client = createPublicClient({ chain: baseSepolia, transport });

  let channel = await preflight(client);
  const steps = await plan(client, channel);
  const ownerBalance = await client.getBalance({ address: OWNER });
  const status = {
    channel,
    owner: OWNER,
    ownerKeyChecked: Boolean(account),
    signer: SIGNER,
    oldChannel: OLD_CHANNEL,
    ownerBalanceEth: formatEther(ownerBalance),
  };

  out({
    result: "plan",
    ...status,
    target: { sizeLimits: [LIMITS.maxRecords, LIMITS.maxTagsPerRecord, LIMITS.maxTagsPerRequest], ...riskTarget() },
    readBack: await readBack(client, channel),
    steps: steps.map(describe),
  });
  if (steps.length === 0) {
    out({ result: "done", ...status });
    return;
  }

  // The deposit is paid from the owner balance after the withdraw; gas from what is left.
  const depositStep = steps.find((s) => s.step === 9);
  const withdrawStep = steps.find((s) => s.step === 8);
  const needed = (depositStep?.value ?? 0n) - (withdrawStep ? withdrawStep.args[1] : 0n) + GAS_RESERVE_WEI;
  if (ownerBalance < needed) fail("owner balance too low for the plan", { ...status, neededEth: formatEther(needed) });

  if (!EXECUTE) return;

  const wallet = createWalletClient({ account, chain: baseSepolia, transport });
  for (const step of steps) {
    if (step.step === 1) {
      await send(client, wallet, account, step);
      channel = getAddress(
        await client.readContract({
          address: ACCESS_CONTROLS,
          abi: accessControlsAbi,
          functionName: "getChannelAddressFromName",
          args: [CHANNEL_NAME],
        }),
      );
      if (channel === zeroAddress) fail("addChannel confirmed but the name does not resolve");
      out({ result: "channel", channel });
      continue;
    }
    if (step.step === 8) {
      // The old channel pays fees until its submitter stops: withdraw what it
      // holds now, and deposit exactly that.
      const balanceNow = await client.getBalance({ address: OLD_CHANNEL });
      if (balanceNow === 0n) fail("the old channel balance is now 0; nothing to withdraw");
      step.args = [OWNER, balanceNow];
      const deposit = steps.find((s) => s.step === 9);
      if (deposit) deposit.value = balanceNow;
    }
    // Steps planned before the channel existed name it as NEW_CHANNEL.
    const resolved = {
      ...step,
      to: step.to === NEW_CHANNEL ? channel : step.to,
      args: step.args.map((a) => (a === NEW_CHANNEL ? channel : a)),
    };
    const receipt = await send(client, wallet, account, resolved);
    if (step.step === 8 || step.step === 9) {
      out({ result: "amount", step: step.step, amountEth: formatEther(step.step === 8 ? step.args[1] : step.value), block: receipt.blockNumber });
    }
  }

  const after = await plan(client, channel);
  const pendingPolicy = after.filter((s) => s.step <= 7);
  out({
    result: pendingPolicy.length === 0 ? "done" : "incomplete",
    readBack: await readBack(client, channel),
    remaining: pendingPolicy.map(describe),
  });
  if (pendingPolicy.length > 0) process.exit(1);
}

main().catch((error) => {
  // Name and message only: error objects can carry the RPC URL.
  const message = String(error?.shortMessage ?? error?.message ?? error).replace(/\/v2\/[A-Za-z0-9_-]+/g, "/v2/<redacted>");
  fail("unexpected error", { name: error?.name, message });
});
