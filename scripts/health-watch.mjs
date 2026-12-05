#!/usr/bin/env node
/**
 * Health watch: runs the daily check and tells a Discord channel when
 * Tagcaster's health status changes. Meant for a timer (every 10 minutes).
 * Read-only towards Tagcaster: sends no transaction and changes nothing there.
 *
 *   node scripts/health-watch.mjs             # check, notify on a change, save state
 *   node scripts/health-watch.mjs --dry-run   # check and decide; no message, no state change
 *   node scripts/health-watch.mjs --input f   # read a daily-check --json result from file f instead of running the check
 *
 * Rules:
 *   - A status other than `ok` is announced once it has been seen on
 *     HEALTH_WATCH_CONFIRM_RUNS runs in a row (default 2), so one slow check
 *     or a short blip sends nothing.
 *   - A move between `degraded` and `down` is announced the same way.
 *   - Recovery to `ok` is announced on the first `ok` run.
 *   - While not `ok`, a reminder goes out every HEALTH_WATCH_REMIND_HOURS (default 6).
 *
 * Each run prints one JSON line. Exit 1 only when the run itself failed (state
 * file unreadable, Discord refused the message); an unhealthy Tagcaster is exit 0.
 *
 * Environment:
 *   HEALTH_DISCORD_WEBHOOK_URL   Discord webhook. A secret: never printed. Without it the
 *                                message is printed in the JSON line and not sent.
 *   HEALTH_WATCH_STATE_FILE      default ~/.local/state/tagcaster/health-watch.json
 *   HEALTH_WATCH_CONFIRM_RUNS    default 2
 *   HEALTH_WATCH_REMIND_HOURS    default 6
 *   CHECK_*                      passed through to scripts/daily-check.mjs
 */

import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const DRY_RUN = args.includes("--dry-run");
const INPUT = args.includes("--input") ? args[args.indexOf("--input") + 1] : null;
const STATE_FILE = process.env.HEALTH_WATCH_STATE_FILE ?? join(homedir(), ".local/state/tagcaster/health-watch.json");
const CONFIRM_RUNS = Math.max(1, Number(process.env.HEALTH_WATCH_CONFIRM_RUNS ?? 2));
const REMIND_MS = Number(process.env.HEALTH_WATCH_REMIND_HOURS ?? 6) * 3600_000;
const WEBHOOK = process.env.HEALTH_DISCORD_WEBHOOK_URL;
const STATUSES = ["ok", "degraded", "down"];

function runDailyCheck() {
  const script = fileURLToPath(new URL("./daily-check.mjs", import.meta.url));
  return new Promise((resolve) => {
    // Exit 1 from the check means "needs attention"; the JSON is on stdout either way.
    execFile(process.execPath, [script, "--json"], { timeout: 150_000, maxBuffer: 4 * 1024 * 1024 }, (_err, stdout) => {
      resolve(stdout ?? "");
    });
  });
}

/** The `health` object of a daily-check result, or a `down` answer when there is no usable result. */
function healthFrom(text) {
  const line = text.split("\n").find((l) => l.trim().startsWith("{"));
  try {
    const health = JSON.parse(line).health;
    if (health && STATUSES.includes(health.status)) return health;
  } catch {}
  return { component: "tagcaster", status: "down", reason: "the daily check returned no result", checkedAt: new Date().toISOString() };
}

function loadState() {
  let text;
  try {
    text = readFileSync(STATE_FILE, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return { announced: "ok", candidate: null, candidateRuns: 0, since: null, lastMessageAt: null };
    throw err;
  }
  return JSON.parse(text);
}

function duration(fromIso, toIso) {
  const minutes = Math.max(0, Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  return minutes < 90 ? `${minutes} min` : `${(minutes / 60).toFixed(1)} h`;
}

/** Returns the next state and the message to send, if any. */
function decide(state, health, nowIso) {
  const next = { ...state };
  let message = null;

  if (health.status === state.announced) {
    next.candidate = null;
    next.candidateRuns = 0;
    const due = state.announced !== "ok" && state.lastMessageAt && Date.parse(nowIso) - Date.parse(state.lastMessageAt) >= REMIND_MS;
    if (due) message = `[tagcaster] still ${health.status.toUpperCase()} after ${duration(state.since, nowIso)}: ${health.reason}`;
  } else if (health.status === "ok") {
    message = `[tagcaster] RECOVERED: ok again after ${duration(state.since ?? nowIso, nowIso)} ${state.announced}.`;
    Object.assign(next, { announced: "ok", candidate: null, candidateRuns: 0, since: null });
  } else {
    const runs = state.candidate === health.status ? state.candidateRuns + 1 : 1;
    if (runs >= CONFIRM_RUNS) {
      message = `[tagcaster] ${health.status.toUpperCase()}: ${health.reason}`;
      Object.assign(next, { announced: health.status, candidate: null, candidateRuns: 0, since: state.since ?? state.candidateSince ?? nowIso });
    } else {
      Object.assign(next, { candidate: health.status, candidateRuns: runs, candidateSince: state.candidateSince ?? nowIso });
    }
  }
  if (next.candidate === null) next.candidateSince = null;
  if (message) next.lastMessageAt = nowIso;
  return { next, message };
}

async function send(message) {
  const res = await fetch(WEBHOOK, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: message.slice(0, 1900), allowed_mentions: { parse: [] } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Discord answered HTTP ${res.status}`);
}

const out = { time: new Date().toISOString() };
try {
  const health = healthFrom(INPUT ? readFileSync(INPUT, "utf8") : await runDailyCheck());
  const state = loadState();
  const { next, message } = decide(state, health, out.time);
  Object.assign(out, { status: health.status, reason: health.reason, announced: next.announced, message, sent: false });
  if (message && !DRY_RUN && WEBHOOK) {
    await send(message);
    out.sent = true;
  }
  if (!DRY_RUN) {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, `${JSON.stringify(next)}\n`);
  }
  console.log(JSON.stringify(out));
} catch (err) {
  // The webhook URL is a secret and fetch errors can quote it: report the message only when it does not.
  const text = String(err?.message ?? err);
  out.error = WEBHOOK && text.includes(WEBHOOK) ? "request to the Discord webhook failed" : text;
  console.log(JSON.stringify(out));
  process.exit(1);
}
