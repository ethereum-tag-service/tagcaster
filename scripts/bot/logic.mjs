/**
 * The bot's rules, without any network or file access (tagcaster-iuh). The
 * runner is scripts/bot-replies.mjs; tests are scripts/__tests__/bot-replies.test.mjs.
 *
 * Who gets a reply (owner, 2027-01-01):
 *   1. Everyone who tags from launch onward, once: on their first cast the bot
 *      finds fit to answer. Silence does not use up their turn.
 *   2. Every cast that uses a tag new to Tagcaster, however often.
 * A cast that is both gets one reply.
 */

import { parseArgs } from "node:util";

export const BOT_FID = 3359686;
export const DAY = 86_400;
/** Records are read again this far back; the ones already counted are in `seen`. */
export const OVERLAP = 3_600;
const MAX_ATTEMPTS = 3;
/** After this many silences in a day, a person's casts are only read when they bring a new tag. */
const SILENCES_PER_DAY = 3;
/** This many casts in a row without an answer end the run: the model is probably down. */
const MODEL_DOWN = 2;
/** No sending for this long after an unclear answer; twice as long after each further one, up to the longest. */
const SEND_PAUSE = 3_600;
const LONGEST_PAUSE = 6 * 3_600;
const MAX_LINE = 120;
/** A normal Farcaster cast holds 320 bytes; longer ones are cut in the feed. */
const MAX_BYTES = 320;
const KEEP_REPLIES_RECENT = 15;

/** Statuses that may have reached Farcaster (or stand for a reply, in draft mode). */
const COUNTS = new Set(["sending", "sent", "unknown", "draft"]);

/** What the command line and the environment ask for. Nothing is posted without --live. */
export function settings(argv, env) {
  const { values } = parseArgs({
    args: argv,
    options: { live: { type: "boolean" }, room: { type: "boolean" }, "since-hours": { type: "string" } },
  });
  const sinceHours = count("--since-hours", values["since-hours"] ?? 0);
  if (sinceHours && values.live) throw new Error("--since-hours is for drafts: live replies start at launch");
  return {
    mode: values.live === true ? "live" : "draft",
    room: values.room === true,
    sinceHours,
    limits: {
      minScore: count("BOT_MIN_SCORE", env.BOT_MIN_SCORE ?? 0.5),
      perDay: count("BOT_MAX_PER_DAY", env.BOT_MAX_PER_DAY ?? 15),
      maxAge: Math.max(6, sinceHours + 1) * 3_600,
      skipFids: (env.BOT_SKIP_FIDS ?? "").split(",").filter((fid) => fid.trim()).map((fid) => count("BOT_SKIP_FIDS", fid)),
      feedBase: "https://tagcaster.app",
    },
  };
}

function count(name, raw) {
  const value = Number(raw);
  if (raw === "" || !Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number, 0 or more`);
  return value;
}

/** Whether an HTTP status means Farcaster surely did not take a cast. 408 and 499 ran out of time on the way. */
export function surelyRefused(status) {
  return status >= 400 && status < 500 && status !== 408 && status !== 499;
}

/** `startsAt`: casts posted before it are never answered. */
export function emptyState(mode, now, startsAt = now) {
  return {
    version: 1,
    mode,
    launchedAt: now,
    startsAt,
    cursor: 0,
    tags: {},
    taggers: {},
    seen: {},
    queue: [],
    replies: [],
    silences: [],
  };
}

/** The first run: everything on file is counted and nothing queued, but for a draft's last hours. */
export function launch({ mode, now, sinceHours, records }) {
  const state = emptyState(mode, now, now - sinceHours * 3_600);
  const isBefore = (record) => sinceHours === 0 || record.timestamp < state.startsAt;
  ingest(state, records.filter(isBefore), { queue: false });
  ingest(state, records.filter((record) => !isBefore(record)), { queue: true });
  return state;
}

const CAST_HASH = /^0x[0-9a-f]{40}$/;

/**
 * Count records into the state, oldest first. With `queue`, a record that uses
 * a new tag, or comes from someone not yet replied to, is queued for a look.
 */
export function ingest(state, records, { queue }) {
  const sorted = [...records].sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : 1));
  for (const record of sorted) {
    if (state.seen[record.id]) continue;
    state.seen[record.id] = record.timestamp;
    state.cursor = Math.max(state.cursor, record.timestamp);
    const tagsOnFile = Object.keys(state.tags).length;
    const earlierCasts = state.taggers[record.tagger] ?? 0;
    const tags = record.tags.map((tag) => ({ ...tag, earlier: state.tags[tag.machineName] ?? 0 }));
    state.taggers[record.tagger] = earlierCasts + 1;
    for (const tag of tags) state.tags[tag.machineName] = tag.earlier + 1;
    if (!queue || !CAST_HASH.test(record.hash ?? "")) continue;
    const isNew = tags.some((tag) => tag.earlier === 0);
    if (!isNew && hasReply(state, { tagger: record.tagger })) continue;
    state.queue.push({
      id: record.id,
      hash: record.hash,
      tagger: record.tagger,
      at: record.timestamp,
      tags,
      tagsOnFile,
      earlierCasts,
      attempts: 0,
    });
  }
  for (const [id, at] of Object.entries(state.seen)) if (at < state.cursor - 2 * OVERLAP) delete state.seen[id];
}

/** Whether this person already had a reply since launch. The address and the Farcaster ID both count. */
export function hasReply(state, { tagger, fid }) {
  return state.replies.some(
    (r) => COUNTS.has(r.status) && ((tagger && r.tagger === tagger) || (fid !== undefined && r.fid === fid)),
  );
}

function repliesSince(state, since) {
  return state.replies.filter((r) => COUNTS.has(r.status) && r.at > since);
}

/** A reply that was being sent when a run died may be out: never send it again. */
export function settleInterrupted(state) {
  for (const reply of state.replies) if (reply.status === "sending") reply.status = "unknown";
}

const HANDLE = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*$/i;

function attachment(embed) {
  if (!embed.url) return embed.cast ? `a quoted cast: ${(embed.cast.text ?? "").slice(0, 200)}` : "something you can't see";
  const type = embed.metadata?.content_type ?? "";
  if (type.startsWith("image") || embed.url.includes("imagedelivery.net")) return "a picture you can't see";
  if (type.includes("video") || embed.url.includes(".m3u8")) return "a video you can't see";
  return `a link: ${embed.metadata?.html?.ogTitle ?? embed.url}`.slice(0, 200);
}

const postedAt = (cast) => Date.parse(cast.timestamp) / 1_000;

/** What the model gets for one cast. */
export function brief(state, item, cast) {
  const username = cast.author.username;
  // Someone answered before may tag from another address: not a first then.
  const isFirst = item.earlierCasts === 0 && !hasReply(state, { fid: cast.author.fid });
  return {
    facts: {
      date: new Date(postedAt(cast) * 1_000).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" }),
      tags: item.tags.map((tag) => ({ tag: tag.display, new: tag.earlier === 0, earlier_casts: tag.earlier })),
      tags_on_file_before_this_cast: item.tagsOnFile,
      first_cast_on_file_from_this_person: isFirst,
      earlier_casts_from_this_person: item.earlierCasts,
    },
    recent_replies: state.replies
      .filter((r) => COUNTS.has(r.status))
      .slice(-KEEP_REPLIES_RECENT)
      .map((r) => r.text.split("\n")[0]),
    cast: {
      handle: username && HANDLE.test(username) ? `@${username}` : null,
      display_name: cast.author.display_name ?? null,
      bio: cast.author.profile?.bio?.text ?? null,
      is_a_reply: Boolean(cast.parent_hash),
      channel: cast.channel?.id ?? null,
      text: cast.text,
      attached: (cast.embeds ?? []).map(attachment),
    },
  };
}

const TAG = /#[^\s#.,:;!?"'“”‘’()]+/gu;
const HANDLES = /@[\w.-]+/g;
const fold = (text) => text.toLowerCase();

const WORDINGS = [
  (tag) => `You can follow the ${tag} feed on Tagcaster:`,
  (tag) => `${tag} has a feed you can follow on Tagcaster:`,
  (tag) => `The ${tag} feed is on Tagcaster, and can be followed:`,
  (tag) => `New ${tag} casts can be followed as a feed on Tagcaster:`,
  (tag) => `Follow ${tag} on Tagcaster and new casts with it go in your Following feed:`,
  // For a new tag only.
  (tag) => `${tag} now has a feed on Tagcaster, which you can follow here:`,
  (tag) => `${tag} now has a feed of its own, which you can follow on Tagcaster:`,
];
const FOR_ANY_TAG = 5;

/**
 * The second sentence: an invitation to follow the tag the line names. Written
 * here and not by the model, so a cast has no say in it. The wording used
 * longest ago comes next.
 */
export function followSentence(state, line, tags) {
  const named = (line.match(TAG) ?? []).map((found) => tags.find((t) => fold(t.display) === fold(found)));
  const tag = named.find(Boolean) ?? tags.find((t) => t.earlier === 0) ?? tags[0];
  const choices = [...WORDINGS.keys()].slice(0, tag.earlier === 0 ? WORDINGS.length : FOR_ANY_TAG);
  const lastUse = (wording) => state.replies.findLastIndex((r) => r.wording === wording);
  const wording = choices.reduce((best, next) => (lastUse(next) < lastUse(best) ? next : best));
  return { tag, wording, follow: WORDINGS[wording](tag.display) };
}

const SELLING =
  /\b(airdrop|claim|free|win|winner|winning|won(?!['’]t)|buy|buyer|sell|token|coin|mint|reward|bonus|bonuse|referral|invest|investment|profit|giveaway|prize|gift|presale|discount|earn|crypto|wallet|cash|money|eth|btc|sol|usdc|usdt)(s|ed|ing)?\b/i;
/** The line is an entry. It asks nothing of anyone; the invitation to follow is the code's. */
const ASKING = /\b(follow|send|dm|visit|join|click|tap|subscribe|donate|tip|vote|share|recast|contact|message)(s|ed|ing|er|ers)?\b/i;
const CLAIM =
  /\b(first|1st|opened|opening|opens|started|starts|new|newly|debut|debuts|debuted|begun|began|begins|inaugural|earliest|original|originated|founded|coined|invented|pioneered|introduced|launched|only|sole|never before)\b/gi;
/** What may follow "first" when it is about a new tag. */
const TAGS_FIRST = /^(#.*|on|by|use|used|mention|mentioned|filed|seen|recorded|noted|opened|time)$/i;
/** Words of the record itself: a cast that says "first on" or "new tag" proves nothing about the record. */
const RECORD = /^(hashtags?|tags?|entry|entries|cast|casts|record|records|filing|file)$/i;

/** Words that say something is a first when the facts (or the cast itself) don't. */
function untrueFirsts(line, facts) {
  const tags = facts.facts.tags;
  const named = (line.match(TAG) ?? []).map((found) => tags.find((t) => fold(t.tag) === fold(found)));
  const allNew = named.length > 0 && named.every((t) => t?.new);
  const words = (text) => ` ${(fold(text).match(/[\p{L}\p{N}'’-]+/gu) ?? []).join(" ")} `;
  const said = words(facts.cast.text);
  const bad = [];
  for (const found of line.matchAll(CLAIM)) {
    const next = line.slice(found.index + found[0].length).match(/^\s+(#?[\p{L}\p{N}'’-]+)/u)?.[1] ?? "";
    const isFirst = /^(first|1st)$/i.test(found[0]);
    const rest = line.slice(found.index + found[0].length);
    let ok;
    if (isFirst && /^ hashtag( on file)? from @/i.test(rest)) ok = facts.facts.first_cast_on_file_from_this_person;
    else if (next && !TAGS_FIRST.test(next) && !RECORD.test(next) && said.includes(words(`${found[0]} ${next}`))) ok = true; // "my first post"
    else ok = allNew && (!isFirst || TAGS_FIRST.test(next));
    if (!ok) bad.push(`not true: ${found[0]} ${next}`.trim());
  }
  if (/\b(second|third|fourth|fifth|\d+(st|nd|rd|th))\b[^.]*\bon file\b/i.test(line)) bad.push("counts the record in words");
  if (/\bon farcaster\b|\bever\b/i.test(line)) bad.push("claims more than the record");
  return bad;
}

/**
 * Everything wrong with a line, as short words; empty when it may go out. The
 * model read a stranger's text, so nothing it wrote is taken on trust. When in
 * doubt a line is refused: silence costs nothing.
 */
export function problems(line, facts) {
  if (!line.trim()) return ["empty"];
  const bad = untrueFirsts(line, facts);
  const handle = facts.cast.handle;
  if (/[\r\n]/.test(line)) bad.push("line break");
  if (line.length > MAX_LINE) bad.push("too long");
  if (line.startsWith("@")) bad.push("opens with the handle");

  for (const found of line.match(TAG) ?? []) {
    if (!facts.facts.tags.some((t) => fold(t.tag) === fold(found))) bad.push(`tag not in the cast: ${found}`);
  }
  for (const found of line.match(HANDLES) ?? []) {
    if (!handle || fold(found.replace(/[.-]+$/, "")) !== fold(handle)) bad.push(`other handle: ${found}`);
  }

  // "x" stands for the tags and the handle, which may hold anything.
  const plain = line.replace(TAG, "x").replace(HANDLES, (found) => `x${found.match(/[.-]*$/)[0]}`);
  if (/[@#]/.test(plain)) bad.push("stray @ or #");
  if (/[^\P{L}\p{Script=Latin}]|[^\P{C}\r\n]|\p{Extended_Pictographic}/u.test(plain)) bad.push("emoji, hidden or foreign characters");
  if (/[!?！？]/.test(plain)) bad.push("exclamation or question");
  if (/\S\.\p{L}{2,}|\s\.\s*\p{L}|\bdot\b|[．。｡․]|:\/|\/\p{L}|\bwww\b/iu.test(plain)) bad.push("link");
  if (/\$|\b0x|\S{30,}|\d{6,}/i.test(plain)) bad.push("ticker, address or code");
  if (SELLING.test(plain)) bad.push("selling");
  if (ASKING.test(plain)) bad.push("asks for something");
  if (/\bwill\b|['’]ll\b|\bpromise|\bguarantee|\bnotif|\balert|\blet you know\b/i.test(plain)) bad.push("promise");
  if (/\b(we|our|us)\b/i.test(plain)) bad.push("says we");
  if (/\bon-?chain\b|\bblockchain\b/i.test(plain)) bad.push("onchain");
  if (/\bfiled under\b|\bI(['’]ve| have)? (now )?(filed|added|opened|started|tagged)\b/i.test(plain)) {
    bad.push("says the bot did the tagging");
  }

  const source = JSON.stringify([facts.facts, facts.cast.text, facts.cast.bio]).replace(/(\d),(?=\d{3})/g, "$1");
  const known = new Set(source.match(/\d+/g) ?? []);
  for (const found of plain.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? []) {
    if (!known.has(found)) bad.push(`number not in the facts: ${found}`);
  }
  return bad;
}

/** The model's answer in the shape the code needs, or an error. */
export function readAnswer(answer) {
  const { decision, reason, candidates, pick } = answer ?? {};
  if (decision !== "silent" && decision !== "reply") throw new Error("the answer has no decision");
  const why = typeof reason === "string" ? reason : "";
  const line = decision === "reply" && Number.isInteger(pick) && pick >= 1 ? candidates?.[pick - 1] : undefined;
  if (typeof line !== "string") return { silent: true, reason: why || "no candidate was good enough" };
  return { silent: false, reason: why, line: line.trim() };
}

/**
 * Work through the queue, oldest first. `deps`:
 *   now()            unix seconds
 *   getCasts(hashes) Map hash → Neynar cast; a cast that is gone is left out. Throws on an outage.
 *   write(brief)     the model's answer. Throws when there is none.
 *   approve(line)    → { ok, why }: a second model call that sees the line and not the cast. Throws when there is none.
 *   post(reply)      → { hash }; throws an error with `.refused` when Farcaster surely did not take it
 *   save()           persist the state
 *   log(entry)       one decision
 *   isOff()          the off switch
 * `limits`: minScore, perDay, maxAge (seconds), skipFids, feedBase.
 * Returns the counts of this run; `off` is set when the switch stopped it, and
 * `failed` when something needs a look.
 */
export async function work(state, deps, limits) {
  const counts = { replied: 0, silent: 0, skipped: 0, waiting: 0 };
  let failed;
  let off = false;

  const close = (item, cast, result, reason, more = {}) => {
    const person = { fid: cast?.author?.fid, user: cast?.author?.username };
    state.queue = state.queue.filter((other) => other !== item);
    counts[result] += 1;
    if (result === "silent") {
      state.silences = state.silences.filter((s) => s.at > deps.now() - DAY);
      state.silences.push({ fid: person.fid, at: deps.now() });
    }
    deps.save();
    deps.log({ result, reason, cast: item.hash, ...person, tags: item.tags.map((t) => t.display), ...more });
  };
  const retry = (item, cast, reason) => {
    item.attempts += 1;
    if (item.attempts >= MAX_ATTEMPTS) close(item, cast, "skipped", reason);
    else deps.save();
  };

  for (const item of [...state.queue]) if (deps.now() - item.at > limits.maxAge) close(item, undefined, "skipped", "too old");
  if (state.mode === "live" && deps.now() < sendingResumes(state)) return { ...counts, waiting: state.queue.length, paused: true };
  const casts = state.queue.length ? await deps.getCasts(state.queue.map((item) => item.hash)) : new Map();

  let unanswered = [];
  let inARow = 0;
  let answered = false;
  for (const item of [...state.queue]) {
    if (deps.isOff()) {
      off = true;
      break;
    }
    const cast = casts.get(item.hash);
    if (!cast) {
      retry(item, cast, "the cast is gone");
      continue;
    }
    const isNew = item.tags.some((tag) => tag.earlier === 0);
    const reason = skipReason(state, item, cast, isNew, deps.now(), limits);
    if (reason) {
      close(item, cast, "skipped", reason);
      continue;
    }

    const facts = brief(state, item, cast);
    let answer;
    let bad;
    try {
      answer = readAnswer(await deps.write(facts));
      bad = answer.silent ? [] : problems(answer.line, facts);
      if (!answer.silent && !bad.length) {
        const second = await deps.approve(answer.line);
        if (second?.ok !== true) bad.push(`the second reader: ${second?.why || "no clear yes"}`);
      }
    } catch (error) {
      failed = `the model gave no answer: ${error.message}`;
      unanswered.push([item, cast]);
      inARow += 1;
      if (inARow >= MODEL_DOWN) break;
      continue;
    }
    answered = true;
    inARow = 0;
    if (answer.silent) {
      close(item, cast, "silent", answer.reason);
      continue;
    }
    const { tag, wording, follow } = followSentence(state, answer.line, item.tags);
    const text = `${answer.line}\n\n${follow}`;
    if (new TextEncoder().encode(text).length > MAX_BYTES) bad.push("over 320 bytes");
    if (bad.length) {
      close(item, cast, "silent", `failed the checks: ${bad.join("; ")}`, { text });
      continue;
    }

    if (deps.isOff()) {
      off = true;
      break;
    }
    const reply = {
      cast: item.hash,
      fid: cast.author.fid,
      user: cast.author.username,
      tagger: item.tagger,
      at: deps.now(),
      text,
      wording,
      url: `${limits.feedBase}/tag/${encodeURIComponent(tag.machineName)}`,
      status: state.mode === "live" ? "sending" : "draft",
    };
    // Written down before it is sent: a run that dies here must not send it twice.
    state.replies.push(reply);
    if (state.mode === "live") {
      deps.save();
      try {
        reply.hash = (await deps.post(reply)).hash;
        reply.status = "sent";
      } catch (error) {
        reply.status = error.refused ? "refused" : "unknown";
        failed = `${error.refused ? "Farcaster refused the reply" : "unclear whether the reply went out"}: ${error.message}`;
      }
    }
    if (reply.status === "refused") retry(item, cast, "refused");
    else close(item, cast, "replied", answer.reason, { status: reply.status, text, url: reply.url, reply: reply.hash });
    // Whatever stopped this one would use up the next person's turn too.
    if (reply.status === "refused" || reply.status === "unknown") break;
  }
  for (const [item, cast] of unanswered) {
    // The model answered others in this run, so it is the cast: that counts. An outage does not.
    if (answered) retry(item, cast, "the model gave no answer");
  }
  // Next time the others go first: two casts the model chokes on must not hold up the rest.
  const stuck = new Set(unanswered.map(([item]) => item));
  state.queue = [...state.queue.filter((item) => !stuck.has(item)), ...state.queue.filter((item) => stuck.has(item))];
  if (stuck.size) deps.save();
  counts.waiting = state.queue.length;
  return { ...counts, ...(off ? { off } : {}), ...(failed ? { failed } : {}) };
}

/** When sending may go on after answers that left it open whether a reply went out. */
function sendingResumes(state) {
  const tried = state.replies.filter((r) => r.status !== "refused");
  const unclear = tried.length - 1 - tried.findLastIndex((r) => r.status !== "unknown");
  return unclear > 0 ? tried.at(-1).at + Math.min(LONGEST_PAUSE, SEND_PAUSE * 2 ** (unclear - 1)) : 0;
}

function skipReason(state, item, cast, isNew, now, limits) {
  const fid = cast.author.fid;
  // The record's time is when it went onchain, which can be long after the cast.
  const posted = postedAt(cast);
  if (!(posted >= state.startsAt)) return "posted before launch";
  if (now - posted > limits.maxAge) return "too old";
  if (fid === BOT_FID) return "the bot's own cast";
  if (limits.skipFids.includes(fid)) return "asked to be left alone";
  if (cast.parent_author?.fid === BOT_FID) return "an answer to the bot";
  if (state.replies.some((r) => COUNTS.has(r.status) && r.cast === item.hash)) return "already replied to this cast";
  if (!isNew && hasReply(state, { tagger: item.tagger, fid })) return "nothing new, and already had a reply";
  const score = cast.author.score ?? cast.author.experimental?.neynar_user_score ?? 0;
  if (score < limits.minScore) return `score ${score}`;
  const silences = state.silences.filter((s) => s.fid === fid && s.at > now - DAY).length;
  if (!isNew && silences >= SILENCES_PER_DAY) return "nothing new, and silent three times today";
  const today = repliesSince(state, now - DAY);
  if (today.some((r) => r.fid === fid)) return "already had a reply today";
  if (today.length >= limits.perDay) return "the daily limit is reached";
  return undefined;
}
