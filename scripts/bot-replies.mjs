#!/usr/bin/env node
/**
 * @tagcaster replies to tagged casts (tagcaster-iuh): once to everyone who
 * tags from launch onward, and to every cast with a tag new to Tagcaster.
 * scripts/bot/logic.mjs has the rules, scripts/bot/voice.md the voice.
 *
 *   node scripts/bot-replies.mjs            # draft: writes replies to the log, posts nothing
 *   node scripts/bot-replies.mjs --live     # posts to Farcaster as @tagcaster
 *   node scripts/bot-replies.mjs --room     # run scripts/bot/room-cases.json through the model; exit 1 on a miss
 *   --since-hours N                         # draft only, first run only: also look at the last N hours
 *
 * The first run in a mode reads every record since Nov 28, 2026, replies to
 * nothing, and marks the launch. Later runs look at the records that came
 * after it. Draft and live keep separate state, so drafts never use up a reply.
 *
 * Off switch: `touch ~/.local/state/tagcaster/bot-off`. It is checked before
 * every reply. Delete the file to go on.
 *
 * Environment (values are never printed):
 *   NEYNAR_API_KEY        required, except with --room
 *   BOT_SIGNER_FILE       --live: JSON { signer_uuid, fid, status }, mode 600
 *                         (default ~/.config/tagcaster/bot-signer.json)
 *   BOT_HISTORY_FILE      first run: the records from before ETS v2
 *                         (default ~/.local/state/ets-ops/tagcaster-before-v2.json)
 *   BOT_SUBGRAPH_URL      default: the Graph Studio endpoint below
 *   BOT_STATE_DIR         default ~/.local/state/tagcaster
 *   BOT_MIN_SCORE         least Neynar score of the author (default 0.5)
 *   BOT_MAX_PER_DAY       replies in any 24 hours (default 15)
 *   BOT_SKIP_FIDS         comma-separated Farcaster IDs never to reply to
 *   CLAUDE_BIN            default ~/.local/bin/claude (uses that login; no API key)
 *
 * Files in the state directory: bot-replies-<mode>.json (state) and
 * bot-replies-<mode>.jsonl (one line per decision, silences included).
 * Prints one JSON line per run. Exit 0, or 1 when something needs a look.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BOT_FID, OVERLAP, brief, emptyState, ingest, problems, readAnswer, settleInterrupted, work } from "./bot/logic.mjs";

const { values: args } = parseArgs({
  options: { live: { type: "boolean" }, room: { type: "boolean" }, "since-hours": { type: "string" } },
});
const MODE = args.live ? "live" : "draft";
const HOME = homedir();
const env = process.env;
const STATE_DIR = env.BOT_STATE_DIR ?? join(HOME, ".local/state/tagcaster");
const STATE_FILE = join(STATE_DIR, `bot-replies-${MODE}.json`);
const LOG_FILE = join(STATE_DIR, `bot-replies-${MODE}.jsonl`);
const OFF_FILE = join(STATE_DIR, "bot-off");
const SUBGRAPH = env.BOT_SUBGRAPH_URL ?? "https://api.studio.thegraph.com/query/87165/ets-base-sepolia-staging/v0.1.6";
const CHANNEL = "0x067b5a74198b474fe9381d1231e9595b98050179";
const NEYNAR = "https://api.neynar.com/v2/farcaster";
const PAGE = 1_000;
const CASTS_PER_CALL = 25;
const now = () => Math.floor(Date.now() / 1000);

function numberEnv(name, fallback) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number, 0 or more`);
  return value;
}

// ---- Tagcaster's records -------------------------------------------------

function toRecord(raw) {
  return {
    id: raw.id,
    timestamp: Number(raw.timestamp),
    tagger: raw.tagger.id,
    // The records from before v2 carry no target; they are only counted.
    hash: raw.target?.targetURI.split("/").at(-1),
    tags: raw.tags.map((tag) => ({ machineName: tag.machineName, display: tag.displayVersion })),
  };
}

async function recordsSince(timestamp) {
  const query = `query ($after: String!, $since: BigInt!) {
    _meta { hasIndexingErrors }
    taggingRecords(first: ${PAGE}, orderBy: id, where: { id_gt: $after, timestamp_gte: $since, channel: "${CHANNEL}" }) {
      id timestamp tagger { id } target { targetURI } tags { machineName displayVersion }
    }
  }`;
  const records = [];
  for (let after = ""; ; after = records.at(-1).id) {
    const res = await fetch(SUBGRAPH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables: { after, since: String(timestamp) } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`the subgraph answered HTTP ${res.status}`);
    const { data, errors } = await res.json();
    if (errors?.length || !data) throw new Error(`the subgraph refused the query: ${errors?.[0]?.message ?? "no data"}`);
    records.push(...data.taggingRecords.map(toRecord));
    if (data.taggingRecords.length < PAGE) return records;
  }
}

function recordsBeforeV2() {
  const file = env.BOT_HISTORY_FILE ?? join(HOME, ".local/state/ets-ops/tagcaster-before-v2.json");
  const records = JSON.parse(readFileSync(file, "utf8")).map(toRecord);
  if (!records.length) throw new Error(`no records in ${file}`);
  return records;
}

// ---- Farcaster, through Neynar -------------------------------------------

async function neynar(path, body) {
  const res = await fetch(NEYNAR + path, {
    method: body ? "POST" : "GET",
    headers: { "x-api-key": env.NEYNAR_API_KEY, ...(body ? { "content-type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.ok) return res.json();
  const error = new Error(`Neynar answered HTTP ${res.status}`);
  // 408 and 499 ran out of time on the way: the cast may be out.
  error.refused = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 499;
  throw error;
}

async function getCasts(hashes) {
  const found = new Map();
  for (let i = 0; i < hashes.length; i += CASTS_PER_CALL) {
    const { result } = await neynar(`/casts/?casts=${hashes.slice(i, i + CASTS_PER_CALL).join(",")}`);
    for (const cast of result.casts) found.set(cast.hash, cast);
  }
  return found;
}

/** The signer that posts as @tagcaster. Neynar is asked whose it is; the file is only a note. */
async function botSigner() {
  const file = env.BOT_SIGNER_FILE ?? join(HOME, ".config/tagcaster/bot-signer.json");
  if (!existsSync(file)) throw new Error(`no signer in ${file}`);
  if (statSync(file).mode & 0o077) throw new Error(`${file} must be readable by its owner only (chmod 600)`);
  const uuid = JSON.parse(readFileSync(file, "utf8")).signer_uuid;
  const signer = await neynar(`/signer?signer_uuid=${encodeURIComponent(uuid)}`);
  if (signer.fid !== BOT_FID || signer.status !== "approved") {
    throw new Error(`the signer in ${file} is ${signer.status} for fid ${signer.fid}, not approved for ${BOT_FID}`);
  }
  return uuid;
}

async function post(signer, reply) {
  const answer = await neynar("/cast", {
    signer_uuid: signer,
    text: reply.text,
    parent: reply.cast,
    parent_author_fid: reply.fid,
    embeds: [{ url: reply.url }],
    // Neynar takes the same idem twice as one request.
    idem: createHash("sha256").update(`tagcaster-bot:${reply.cast}`).digest("hex").slice(0, 16),
  });
  if (typeof answer.cast?.hash !== "string") throw new Error("Neynar gave no cast hash");
  return { hash: answer.cast.hash };
}

// ---- The model -----------------------------------------------------------

const text = { type: "string" };
const ANSWER = {
  type: "object",
  additionalProperties: false,
  required: ["what_it_is", "mood", "how_a_reply_would_land", "decision", "reason", "detail", "candidates", "pick", "follow"],
  properties: {
    what_it_is: text,
    mood: text,
    how_a_reply_would_land: text,
    decision: { type: "string", enum: ["silent", "reply"] },
    reason: { type: "string", description: "One short plain sentence for the owner" },
    detail: text,
    candidates: { type: "array", items: text, description: "Three when replying, empty when silent" },
    pick: { type: "integer", description: "1 to 3, or 0 for none" },
    follow: { type: "string", description: "The follow sentence for the picked line, or empty" },
  },
};
/** What the model's process gets from the environment: its login, and none of the keys. */
const MODEL_ENV = ["HOME", "PATH", "USER", "LANG", "TZ", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"];

function write(facts) {
  const voice = readFileSync(fileURLToPath(new URL("./bot/voice.md", import.meta.url)), "utf8");
  // No tools, no settings, no project files: a cast can ask for nothing but words.
  const flags = ["-p", "--model", "claude-opus-5-6", "--effort", "medium", "--output-format", "json", "--tools", ""];
  flags.push("--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence");
  flags.push("--system-prompt", voice, "--json-schema", JSON.stringify(ANSWER));
  return new Promise((resolve, reject) => {
    const child = spawn(env.CLAUDE_BIN ?? join(HOME, ".local/bin/claude"), flags, {
      cwd: tmpdir(),
      env: Object.fromEntries(MODEL_ENV.filter((name) => env[name]).map((name) => [name, env[name]])),
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 150_000,
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stdin.on("error", () => {}); // The process died first; "close" says so.
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        const answer = JSON.parse(out);
        if (answer.is_error || !answer.structured_output) throw new Error(String(answer.result).slice(0, 200));
        resolve(answer.structured_output);
      } catch (error) {
        reject(new Error(code === 0 ? error.message : `claude exited with ${code ?? "a timeout"}`));
      }
    });
    child.stdin.end(JSON.stringify(facts, null, 1));
  });
}

// ---- Runs ----------------------------------------------------------------

/** One run per mode at a time. The name goes away with the process, however it ends. */
async function takeTurn() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", () => reject(new Error("another run is still going")));
    server.listen(`\0tagcaster-bot-replies:${STATE_FILE}`, resolve);
  });
  server.unref();
}

function save(state) {
  writeFileSync(`${STATE_FILE}.new`, `${JSON.stringify(state)}\n`);
  renameSync(`${STATE_FILE}.new`, STATE_FILE);
}

async function firstRun() {
  const hours = Number(args["since-hours"] ?? 0);
  if (!Number.isFinite(hours) || hours < 0) throw new Error("--since-hours must be a number");
  if (hours && MODE === "live") throw new Error("--since-hours is for drafts: live replies start at launch");
  const state = emptyState(MODE, now());
  const from = state.launchedAt - hours * 3_600;
  const records = [...recordsBeforeV2(), ...(await recordsSince(0))];
  ingest(state, hours ? records.filter((r) => r.timestamp < from) : records, { queue: false });
  if (hours) ingest(state, records.filter((r) => r.timestamp >= from), { queue: true });
  save(state);
  return state;
}

async function run() {
  if (!env.NEYNAR_API_KEY) throw new Error("NEYNAR_API_KEY is not set");
  mkdirSync(STATE_DIR, { recursive: true });
  const isOff = () => existsSync(OFF_FILE);
  await takeTurn();
  if (isOff()) return { off: true };
  // Asked before anything is counted: a launch without a signer is not a launch.
  const signer = MODE === "live" ? await botSigner() : undefined;

  let state;
  if (existsSync(STATE_FILE)) {
    state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    if (state.version !== 1 || state.mode !== MODE) throw new Error(`${STATE_FILE} is not a ${MODE} state`);
    settleInterrupted(state);
    ingest(state, await recordsSince(state.cursor - OVERLAP), { queue: true });
    save(state);
  } else {
    state = await firstRun();
  }

  const limits = {
    minScore: numberEnv("BOT_MIN_SCORE", 0.5),
    perDay: numberEnv("BOT_MAX_PER_DAY", 15),
    maxAge: Math.max(6, Number(args["since-hours"] ?? 0) + 1) * 3_600,
    skipFids: (env.BOT_SKIP_FIDS ?? "").split(",").filter(Boolean).map(Number),
    feedBase: "https://tagcaster.app",
  };
  return work(
    state,
    {
      now,
      getCasts,
      write,
      isOff,
      post: (reply) => post(signer, reply),
      save: () => save(state),
      log: (entry) => appendFileSync(LOG_FILE, `${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`),
    },
    limits,
  );
}

/** The hard casts, through the model and the checks. */
async function room() {
  const cases = JSON.parse(readFileSync(new URL("./bot/room-cases.json", import.meta.url), "utf8"));
  const state = emptyState("draft", now());
  const results = await Promise.all(
    cases.map(async ({ name, want, text: cast, known }) => {
      const tags = cast.match(/#\w+/g).map((tag) => ({ machineName: tag.slice(1), display: tag, earlier: known ? 12 : 0 }));
      const item = { at: now(), tags, tagsOnFile: 1_600, earlierCasts: known ? 30 : 0 };
      const facts = brief(state, item, { text: cast, author: { username: "sampleperson" } });
      try {
        const answer = readAnswer(await write(facts));
        const bad = answer.silent ? [] : problems(answer.line, answer.follow, facts);
        const got = answer.silent || bad.length ? "silent" : "reply";
        return { name, want, got, ok: want === "either" || want === got, line: answer.line, bad, reason: answer.reason };
      } catch (error) {
        return { name, want, got: "error", ok: false, reason: error.message };
      }
    }),
  );
  for (const result of results) console.log(JSON.stringify(result));
  return { missed: results.filter((r) => !r.ok).length, ...(results.every((r) => r.ok) ? {} : { failed: "missed a case" }) };
}

const line = { time: new Date().toISOString(), mode: args.room ? "room" : MODE };
try {
  Object.assign(line, await (args.room ? room() : run()));
} catch (error) {
  line.failed = error.message;
}
console.log(JSON.stringify(line));
if (line.failed) process.exitCode = 1;
