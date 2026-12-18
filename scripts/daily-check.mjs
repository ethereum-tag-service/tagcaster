#!/usr/bin/env node
/**
 * Daily check for the live Tagcaster processor. Read-only: sends no transaction
 * and changes nothing.
 *
 *   node scripts/daily-check.mjs          # report; exit 1 if anything needs attention
 *   node scripts/daily-check.mjs --json   # one JSON object instead of text
 *
 * The JSON object carries `health`: { component, status, reason, checkedAt },
 * with status `ok`, `degraded` (something needs attention) or `down` (casts are
 * not being written: /health not ok, a PENDING job over the limit, or no
 * confirmed transaction within the idle limit).
 *
 * Reports:
 *   - ETH balances of the channel (fees), the submitter wallet (gas) and the
 *     top-up funder wallet, read from Base Sepolia;
 *   - /health, queue depth, the last 24 hours, and the last confirmed
 *     transaction, read inside the Fly machine through `flyctl ssh console`
 *     (scripts/monitoring/tc-remote-status.cjs). Needs a logged-in flyctl.
 *
 * Environment (all optional; no secrets are needed or printed):
 *   CHECK_FLY_APP              default tagcaster-processor-staging
 *   CHECK_RPC_URL              default https://sepolia.base.org
 *   CHECK_CHANNEL_ADDRESS      default TAGCASTER_CHANNEL_ADDRESS, then the staging channel
 *   CHECK_SUBMITTER_ADDRESS    default the staging signer/submitter wallet
 *   CHECK_FUNDER_ADDRESS       default the top-up funder wallet
 *   CHECK_CHANNEL_MIN_ETH      default 0.01  (the top-up timer refills below 0.03)
 *   CHECK_SUBMITTER_MIN_ETH    default 0.005 (gas; nothing refills this wallet)
 *   CHECK_FUNDER_MIN_ETH       default 0.25  (one 0.2 ETH top-up plus gas)
 *   CHECK_MAX_PENDING_SECONDS  default 900   (hidden casts wait up to 600)
 *   CHECK_MAX_IDLE_HOURS       default 6     (hours since the last confirmed tx)
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPublicClient, formatEther, http, isAddress, parseEther } from "viem";
import { baseSepolia } from "viem/chains";

const JSON_OUT = process.argv.includes("--json");
const APP = process.env.CHECK_FLY_APP ?? "tagcaster-processor-staging";
const RPC_URL = process.env.CHECK_RPC_URL ?? "https://sepolia.base.org";
const WALLETS = [
  {
    name: "channel",
    role: "fees",
    address:
      process.env.CHECK_CHANNEL_ADDRESS ??
      process.env.TAGCASTER_CHANNEL_ADDRESS ??
      "0x067B5A74198B474Fe9381d1231E9595B98050179", // "Tagcaster" on ETS Base Sepolia v2
    min: process.env.CHECK_CHANNEL_MIN_ETH ?? "0.01",
  },
  {
    name: "submitter",
    role: "gas",
    address: process.env.CHECK_SUBMITTER_ADDRESS ?? "0xf40fCF53FB64A44315AaF763A0E9cC8361fe73e8",
    min: process.env.CHECK_SUBMITTER_MIN_ETH ?? "0.005",
  },
  {
    name: "funder",
    role: "top-ups",
    address: process.env.CHECK_FUNDER_ADDRESS ?? "0xd0883EC0d40106dbf99bB457A2a97e81444df026",
    min: process.env.CHECK_FUNDER_MIN_ETH ?? "0.25",
  },
];
const MAX_PENDING_SECONDS = Number(process.env.CHECK_MAX_PENDING_SECONDS ?? 900);
const MAX_IDLE_HOURS = Number(process.env.CHECK_MAX_IDLE_HOURS ?? 6);

const problems = [];
/** The subset of `problems` that means casts are not being written: the app is down, not just in need of attention. */
const stalled = [];

async function balances() {
  const client = createPublicClient({ chain: baseSepolia, transport: http(RPC_URL, { timeout: 20_000, retryCount: 2 }) });
  const rows = [];
  for (const wallet of WALLETS) {
    if (!isAddress(wallet.address)) {
      problems.push(`${wallet.name}: not an address`);
      continue;
    }
    try {
      const wei = await client.getBalance({ address: wallet.address });
      const low = wei < parseEther(wallet.min);
      if (low) problems.push(`${wallet.name} balance ${formatEther(wei)} ETH is below ${wallet.min} ETH`);
      rows.push({ name: wallet.name, role: wallet.role, address: wallet.address, eth: formatEther(wei), minEth: wallet.min, low });
    } catch (err) {
      problems.push(`${wallet.name}: balance read failed (${err?.shortMessage ?? err?.message ?? err})`);
    }
  }
  return rows;
}

/** Runs tc-remote-status.cjs inside the machine and returns its parsed status. */
function remoteStatus() {
  if (!/^[a-z0-9-]+$/.test(APP)) {
    problems.push("CHECK_FLY_APP is not a valid app name");
    return null;
  }
  const source = readFileSync(fileURLToPath(new URL("./monitoring/tc-remote-status.cjs", import.meta.url)));
  const b64 = source.toString("base64");
  const remote =
    `sh -c 'cd /app && echo ${b64} | base64 -d > /tmp/tc-remote-status.cjs && ` +
    "NODE_PATH=/app/node_modules node /tmp/tc-remote-status.cjs'";
  let output;
  try {
    output = execFileSync("flyctl", ["ssh", "console", "-a", APP, "-C", remote], {
      encoding: "utf8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    output = `${err?.stdout ?? ""}`;
    if (!output.includes("TC_STATUS ")) {
      problems.push(`could not reach the machine through flyctl (${String(err?.message ?? err).split("\n")[0]})`);
      return null;
    }
  }
  const line = output.split("\n").find((l) => l.startsWith("TC_STATUS "));
  if (!line) {
    problems.push("the machine returned no status line");
    return null;
  }
  const status = JSON.parse(line.slice("TC_STATUS ".length));
  if (status.error) {
    problems.push(`status query failed: ${status.error}`);
    return null;
  }
  return status;
}

function judge(status) {
  const down = (text) => {
    problems.push(text);
    stalled.push(text);
  };
  if (status.health.status !== "ok") {
    const why = status.health.lastError ? `; last error: ${status.health.lastError}` : "";
    down(`/health is not ok (HTTP ${status.health.httpStatus ?? "none"}, status ${status.health.status ?? "none"}${why})`);
  }
  if (status.oldestPendingSeconds > MAX_PENDING_SECONDS) {
    down(`oldest PENDING job is ${status.oldestPendingSeconds} s old (limit ${MAX_PENDING_SECONDS} s)`);
  }
  const failed = status.last24h.FAILED_FINAL ?? 0;
  if (failed > 0) problems.push(`${failed} job(s) FAILED_FINAL in the last 24 hours`);
  if (!status.lastConfirmed) {
    down("no confirmed request on record");
  } else if (status.lastConfirmed.ageSeconds > MAX_IDLE_HOURS * 3600) {
    const hours = (status.lastConfirmed.ageSeconds / 3600).toFixed(1);
    down(`last confirmed transaction was ${hours} h ago (limit ${MAX_IDLE_HOURS} h)`);
  }
}

/**
 * The one-answer summary other tools read (scripts/health-watch.mjs, an
 * ETS-level roll-up): `ok`, `degraded` (needs attention, casts still written or
 * unknown) or `down` (casts are not being written).
 */
function summarize(time) {
  const status = stalled.length > 0 ? "down" : problems.length > 0 ? "degraded" : "ok";
  const first = stalled[0] ?? problems[0];
  const more = problems.length > 1 ? ` (+${problems.length - 1} more)` : "";
  return { component: "tagcaster", status, reason: first ? `${first}${more}` : "nothing needs attention", checkedAt: time };
}

function counts(map) {
  const entries = Object.entries(map);
  return entries.length ? entries.map(([k, v]) => `${k} ${v}`).join(", ") : "none";
}

function printText(report) {
  console.log(`Tagcaster daily check  ${report.time}  app ${APP}`);
  console.log("");
  console.log("Balances (Base Sepolia)");
  for (const b of report.balances) {
    console.log(`  ${b.name.padEnd(10)} ${b.eth.padStart(22)} ETH  (${b.role}, min ${b.minEth})${b.low ? "  LOW" : ""}`);
  }
  const s = report.status;
  if (s) {
    console.log("");
    console.log("Processor");
    console.log(`  health            ${s.health.status ?? "unreachable"}${s.health.lastError ? `  (${s.health.lastError})` : ""}`);
    console.log(`  jobs              ${counts(s.jobs)}`);
    console.log(`  requests          ${counts(s.requests)}`);
    console.log(`  oldest pending    ${s.oldestPendingSeconds} s`);
    console.log(`  last 24 h         ${counts(s.last24h)}`);
    if (s.lastConfirmed) {
      console.log(`  last confirmed    ${(s.lastConfirmed.ageSeconds / 60).toFixed(0)} min ago  ${s.lastConfirmed.txHash}`);
    }
    for (const f of s.recentFailures) console.log(`  failed            ${f.castHash}  ${f.error}`);
  }
  console.log("");
  if (report.problems.length === 0) {
    console.log("OK: nothing needs attention.");
  } else {
    console.log("NEEDS ATTENTION:");
    for (const p of report.problems) console.log(`  - ${p}`);
  }
}

const report = { time: new Date().toISOString(), app: APP, balances: await balances(), status: remoteStatus(), problems };
if (report.status) judge(report.status);
report.health = summarize(report.time);
if (JSON_OUT) console.log(JSON.stringify(report));
else printText(report);
process.exit(problems.length === 0 ? 0 : 1);
