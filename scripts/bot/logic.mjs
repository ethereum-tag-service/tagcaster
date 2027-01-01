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

export const BOT_FID = 3359686;
export const DAY = 86_400;
/** Records are read again this far back; the ones already counted are in `seen`. */
export const OVERLAP = 3_600;
const MAX_ATTEMPTS = 3;
/** After this many silences in a day, a person's casts are only read when they bring a new tag. */
const SILENCES_PER_DAY = 3;
const MAX_LINE = 120;
const MAX_FOLLOW = 120;
/** A normal Farcaster cast holds 320 bytes; longer ones are cut in the feed. */
const MAX_BYTES = 320;
const KEEP_REPLIES_RECENT = 15;

/** Statuses that may have reached Farcaster (or stand for a reply, in draft mode). */
const COUNTS = new Set(["sending", "sent", "unknown", "draft"]);

export function emptyState(mode, now) {
  return { version: 1, mode, launchedAt: now, cursor: 0, tags: {}, taggers: {}, seen: {}, queue: [], replies: [], silences: [] };
}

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
    if (!queue) continue;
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

/** What the model gets for one cast. */
export function brief(state, item, cast) {
  const username = cast.author.username;
  return {
    facts: {
      date: new Date(item.at * 1000).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" }),
      tags: item.tags.map((tag) => ({ tag: tag.display, new: tag.earlier === 0, earlier_casts: tag.earlier })),
      tags_on_file_before_this_cast: item.tagsOnFile,
      first_cast_on_file_from_this_person: item.earlierCasts === 0,
      earlier_casts_from_this_person: item.earlierCasts,
    },
    recent_replies: state.replies
      .filter((r) => COUNTS.has(r.status))
      .slice(-KEEP_REPLIES_RECENT)
      .map((r) => r.text),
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
const fold = (text) => text.toLowerCase();

/** The cast's tag named first in `text`, or undefined. */
export function namedTag(text, tags) {
  for (const found of text.match(TAG) ?? []) {
    const tag = tags.find((t) => fold(t.display) === fold(found));
    if (tag) return tag;
  }
  return undefined;
}

/**
 * Everything wrong with a reply, as short words; empty when it may go out.
 * The model read a stranger's text, so nothing it wrote is taken on trust.
 */
export function problems(line, follow, facts) {
  const bad = [];
  const both = `${line} ${follow}`;
  const handle = facts.cast.handle;
  const tags = facts.facts.tags;

  if (!line.trim() || !follow.trim()) return ["empty"];
  if (/[\r\n]/.test(both)) bad.push("line break");
  if (line.length > MAX_LINE || follow.length > MAX_FOLLOW) bad.push("too long");
  if (new TextEncoder().encode(replyText(line, follow)).length > MAX_BYTES) bad.push("over 320 bytes");

  for (const found of both.match(TAG) ?? []) {
    if (!tags.some((t) => fold(t.tag) === fold(found))) bad.push(`tag not in the cast: ${found}`);
  }
  for (const found of both.match(/@[\w.-]+/g) ?? []) {
    if (!handle || fold(found.replace(/[.-]+$/, "")) !== fold(handle)) bad.push(`other handle: ${found}`);
  }
  if (line.startsWith("@")) bad.push("opens with the handle");

  // Without the tags and the handle, which may hold anything.
  const plain = both.replace(TAG, " ").replace(/@[\w.-]+/g, " ");
  if (/[!?！？]/.test(plain)) bad.push("exclamation or question");
  if (/\p{Extended_Pictographic}/u.test(plain)) bad.push("emoji");
  if (/https?:|www\.|\b[\w-]+\.(com|app|xyz|io|org|net|eth|ag|co|gg|link|fun)\b/i.test(plain)) bad.push("link");
  if (/\b(we|our|us)\b/i.test(plain)) bad.push("says we");
  if (/\bon-?chain\b|\bblockchain\b/i.test(plain)) bad.push("onchain");
  if (/\bpages?\b/i.test(follow)) bad.push("calls a feed a page");
  if (/\bfiled under\b|\bI(['’]ve| have)? (now )?(filed|added|opened|started|tagged)\b/i.test(plain)) {
    bad.push("says the bot did the tagging");
  }

  const source = JSON.stringify([facts.facts, facts.cast.text, facts.cast.bio]).replace(/(\d),(?=\d{3})/g, "$1");
  const known = new Set(source.match(/\d+/g) ?? []);
  for (const found of plain.replace(/(\d),(?=\d{3})/g, "$1").match(/\d+/g) ?? []) {
    if (!known.has(found)) bad.push(`number not in the facts: ${found}`);
  }

  const anyNew = tags.some((t) => t.new);
  for (const [, found] of both.matchAll(/\bfirst (#[^\s#.,:;!?"'“”‘’()]+)/giu)) {
    if (!tags.some((t) => t.new && fold(t.tag) === fold(found))) bad.push(`not the first ${found}`);
  }
  if (!anyNew && /\b(opened|started|first (used|mentioned|filed))\b/i.test(line)) bad.push("the tag is not new");
  if (!anyNew && !facts.facts.first_cast_on_file_from_this_person && /\bfirst\b/i.test(line)) bad.push("nothing is a first");
  if (!facts.facts.first_cast_on_file_from_this_person && /\bfirst (hashtag|cast|entry)\b/i.test(line)) {
    bad.push("not this person's first");
  }
  if (/first ever|first on farcaster/i.test(both)) bad.push("claims more than the record");

  if (!/\bfollow/i.test(follow)) bad.push("no invitation to follow");
  if (!(follow.match(TAG) ?? []).length) bad.push("the follow sentence names no tag");
  if (/let you know|tell you|notif|alert/i.test(follow)) bad.push("promises alerts");
  return bad;
}

export function replyText(line, follow) {
  return `${line.trim()}\n\n${follow.trim()}`;
}

/** The model's answer in the shape the code needs, or an error. */
export function readAnswer(answer) {
  const { decision, reason, candidates, pick, follow } = answer ?? {};
  if (decision !== "silent" && decision !== "reply") throw new Error("the answer has no decision");
  const why = typeof reason === "string" ? reason : "";
  const line = decision === "reply" && Number.isInteger(pick) && pick >= 1 ? candidates?.[pick - 1] : undefined;
  if (typeof line !== "string" || typeof follow !== "string") return { silent: true, reason: why || "no candidate was good enough" };
  return { silent: false, reason: why, line, follow };
}

/**
 * Work through the queue, oldest first. `deps`:
 *   now()            unix seconds
 *   getCasts(hashes) Map hash → Neynar cast; a cast that is gone is left out. Throws on an outage.
 *   write(brief)     the model's answer. Throws when there is none.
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
  const casts = state.queue.length ? await deps.getCasts(state.queue.map((item) => item.hash)) : new Map();

  for (const item of [...state.queue]) {
    if (deps.isOff()) {
      off = true;
      break;
    }
    const cast = casts.get(item.hash);
    const person = { fid: cast?.author?.fid, user: cast?.author?.username };
    const done = (result, reason, more = {}) => {
      state.queue = state.queue.filter((other) => other !== item);
      counts[result] += 1;
      if (result === "silent") {
        state.silences = state.silences.filter((s) => s.at > deps.now() - DAY);
        state.silences.push({ fid: person.fid, at: deps.now() });
      }
      deps.save();
      deps.log({ result, reason, cast: item.hash, ...person, tags: item.tags.map((t) => t.display), ...more });
    };
    const retry = (reason) => {
      item.attempts += 1;
      if (item.attempts >= MAX_ATTEMPTS) return done("skipped", reason);
      deps.save();
    };

    const now = deps.now();
    if (now - item.at > limits.maxAge) {
      done("skipped", "too old");
      continue;
    }
    if (!cast) {
      retry("the cast is gone");
      continue;
    }
    const isNew = item.tags.some((tag) => tag.earlier === 0);
    const reason = skipReason(state, item, cast, isNew, now, limits);
    if (reason) {
      done("skipped", reason);
      continue;
    }

    const facts = brief(state, item, cast);
    let answer;
    try {
      answer = readAnswer(await deps.write(facts));
    } catch (error) {
      failed = `the model gave no answer: ${error.message}`;
      retry("the model gave no answer");
      continue;
    }
    if (answer.silent) {
      done("silent", answer.reason);
      continue;
    }
    const bad = problems(answer.line, answer.follow, facts);
    if (bad.length) {
      done("silent", `failed the checks: ${bad.join("; ")}`, { text: replyText(answer.line, answer.follow) });
      continue;
    }

    if (deps.isOff()) {
      off = true;
      break;
    }
    const tag = namedTag(answer.follow, item.tags);
    const reply = {
      cast: item.hash,
      ...person,
      tagger: item.tagger,
      at: deps.now(),
      text: replyText(answer.line, answer.follow),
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
        if (error.refused) {
          retry("refused");
          break; // A bad signer or an empty account would refuse the next one too.
        }
      }
    }
    done("replied", answer.reason, { status: reply.status, text: reply.text, url: reply.url, reply: reply.hash });
  }
  counts.waiting = state.queue.length;
  return { ...counts, ...(off ? { off } : {}), ...(failed ? { failed } : {}) };
}

function skipReason(state, item, cast, isNew, now, limits) {
  const fid = cast.author.fid;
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
