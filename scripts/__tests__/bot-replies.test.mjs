import { describe, expect, it, vi } from "vitest";
import {
  BOT_FID,
  DAY,
  brief,
  emptyState,
  followSentence,
  hasReply,
  ingest,
  launch,
  problems,
  readAnswer,
  settings,
  settleInterrupted,
  surelyRefused,
  work,
} from "../bot/logic.mjs";

const T0 = 1_800_000_000;
const LIMITS = { minScore: 0.5, perDay: 15, maxAge: 6 * 3_600, skipFids: [], feedBase: "https://tagcaster.app" };

let nextId = 0;
function record(tagger, tags, timestamp = T0 + 10) {
  nextId += 1;
  return {
    id: String(nextId),
    timestamp,
    tagger,
    hash: `0x${String(nextId).padStart(40, "0")}`,
    tags: tags.map((name) => ({ machineName: name.toLowerCase(), display: `#${name}` })),
  };
}

function castFor(rec, more = {}) {
  const { author, ...rest } = more;
  return {
    hash: rec.hash,
    text: `hello ${rec.tags.map((t) => t.display).join(" ")}`,
    timestamp: new Date(rec.timestamp * 1_000).toISOString(),
    embeds: [],
    author: { fid: Number.parseInt(rec.tagger.slice(1), 10), username: rec.tagger, score: 0.9, ...author },
    ...rest,
  };
}

const reply = (tag, line = `${tag}. Noted.`) => ({
  decision: "reply",
  reason: "fine",
  candidates: [line, "b", "c"],
  pick: 1,
});
const silent = { decision: "silent", reason: "an advert", candidates: [], pick: 0 };

/** A launched state that already knows `history`, and a harness that runs `work` on new records. */
function bot({ mode = "live", history = [], answer, limits = {}, casts = {} } = {}) {
  const state = emptyState(mode, T0);
  ingest(state, history, { queue: false });
  const posted = [];
  const log = [];
  const clock = { now: T0 + 60 };
  const known = new Map();
  const deps = {
    now: () => clock.now,
    getCasts: vi.fn(async (hashes) => new Map(hashes.filter((h) => known.has(h)).map((h) => [h, known.get(h)]))),
    write: vi.fn(async (facts) => (answer ? answer(facts) : reply(facts.facts.tags[0].tag))),
    approve: vi.fn(async () => ({ ok: true, why: "" })),
    post: vi.fn(async (r) => {
      posted.push({ ...r });
      return { hash: `0xreply${posted.length}` };
    }),
    save: vi.fn(),
    log: (entry) => log.push(entry),
    isOff: () => false,
  };
  const see = async (...records) => {
    for (const r of records) known.set(r.hash, castFor(r, casts[r.tagger]));
    ingest(state, records, { queue: true });
    return work(state, deps, { ...LIMITS, ...limits });
  };
  return { state, deps, posted, log, clock, see, known };
}

describe("who gets a reply", () => {
  it("nobody at launch, whatever is on file", async () => {
    const b = bot({ history: [record("u1", ["ets"], T0 - 100), record("u2", ["new"], T0 - 50)] });
    expect(b.state.queue).toEqual([]);
    expect(await work(b.state, b.deps, LIMITS)).toMatchObject({ replied: 0, waiting: 0 });
  });

  it("nobody for a cast posted before launch, however late its record arrives", async () => {
    const b = bot({ casts: { u1: { timestamp: new Date((T0 - 60) * 1_000).toISOString() }, u2: { timestamp: undefined } } });
    expect(await b.see(record("u1", ["one"]), record("u2", ["two"]))).toMatchObject({ skipped: 2, replied: 0 });
    expect(b.log.map((l) => l.reason)).toEqual(["posted before launch", "posted before launch"]);
  });

  it("nobody from the records of the first run, unless a draft asks for its last hours", () => {
    const records = [record("u1", ["old"], T0 - 9 * 3_600), record("u2", ["late"], T0 - 3_600)];
    const live = launch({ mode: "live", now: T0, sinceHours: 0, records });
    expect(live).toMatchObject({ mode: "live", startsAt: T0, queue: [], tags: { old: 1, late: 1 } });
    const draft = launch({ mode: "draft", now: T0, sinceHours: 2, records });
    expect(draft.queue.map((i) => i.tagger)).toEqual(["u2"]);
    expect(draft.startsAt).toBe(T0 - 2 * 3_600);
  });

  it("counts records without a cast, and queues none of them", () => {
    const state = emptyState("live", T0);
    for (const hash of [undefined, "", "0x12", "https"]) ingest(state, [{ ...record("u1", ["one"]), hash }], { queue: true });
    expect(state.queue).toEqual([]);
    expect(state.tags.one).toBe(4);
  });

  it("someone who tagged before launch, once, on their first cast after it", async () => {
    const b = bot({ history: [record("u1", ["ets"], T0 - 100)] });
    await b.see(record("u1", ["ets"]));
    b.clock.now += 3 * DAY;
    await b.see(record("u1", ["ets"], b.clock.now));
    expect(b.posted).toHaveLength(1);
    expect(b.deps.write.mock.calls[0][0].facts).toMatchObject({
      first_cast_on_file_from_this_person: false,
      earlier_casts_from_this_person: 1,
      tags: [{ tag: "#ets", new: false, earlier_casts: 1 }],
    });
  });

  it("silence does not use up a person's turn", async () => {
    const answers = [silent, reply("#ets")];
    const b = bot({ history: [record("u9", ["ets"], T0 - 100)], answer: () => answers.shift() });
    await b.see(record("u1", ["ets"]));
    expect(b.posted).toHaveLength(0);
    await b.see(record("u1", ["ets"]));
    expect(b.posted).toHaveLength(1);
  });

  it("every cast with a new tag, however many replies the person had", async () => {
    const b = bot();
    for (const name of ["one", "two", "three"]) {
      await b.see(record("u1", [name], b.clock.now));
      b.clock.now += DAY + 1;
    }
    expect(b.posted.map((p) => p.url)).toEqual([
      "https://tagcaster.app/tag/one",
      "https://tagcaster.app/tag/two",
      "https://tagcaster.app/tag/three",
    ]);
  });

  it("one reply for a cast that is both, and a tag is new only once", async () => {
    const b = bot({ history: [record("u2", ["old"], T0 - 9)] });
    const first = record("u1", ["fresh"]);
    const second = record("u2", ["fresh"], T0 + 20);
    await b.see(second, first);
    expect(b.posted.map((p) => p.cast)).toEqual([first.hash, second.hash]);
    expect(b.deps.write.mock.calls.map(([f]) => f.facts.tags[0].new)).toEqual([true, false]);
  });

  it("reads overlapping records once", async () => {
    const b = bot();
    const r = record("u1", ["ets"]);
    await b.see(r);
    await b.see(r);
    expect(b.posted).toHaveLength(1);
    expect(b.state.tags.ets).toBe(1);
  });

  it("the same person from another address still counts as the same person", async () => {
    const b = bot({ history: [record("u9", ["ets"], T0 - 9)], casts: { u2: { author: { fid: 1 } } } });
    await b.see(record("u1", ["ets"]));
    b.clock.now += 2 * DAY;
    await b.see(record("u2", ["ets"], b.clock.now));
    expect(b.posted).toHaveLength(1);
    expect(b.log.at(-1).reason).toBe("nothing new, and already had a reply");
  });
});

describe("who does not", () => {
  const cases = [
    ["a low score", { author: { score: 0.49 } }, {}, "score 0.49"],
    ["no score", { author: { score: undefined } }, {}, "score 0"],
    ["the bot itself", { author: { fid: BOT_FID } }, {}, "the bot's own cast"],
    ["an answer to the bot", { parent_author: { fid: BOT_FID } }, {}, "an answer to the bot"],
    ["someone who asked", {}, { skipFids: [1] }, "asked to be left alone"],
    ["an old cast", { timestamp: new Date((T0 + 1) * 1_000).toISOString() }, { maxAge: 55 }, "too old"],
  ];
  it.each(cases)("%s: the model is not even asked", async (_name, cast, limits, reason) => {
    const b = bot({ casts: { u1: cast }, limits });
    expect(await b.see(record("u1", ["ets"]))).toMatchObject({ skipped: 1, waiting: 0 });
    expect(b.deps.write).not.toHaveBeenCalled();
    expect(b.log[0].reason).toBe(reason);
  });

  it("an old record: the cast is not even looked up", async () => {
    const b = bot({ limits: { maxAge: 10 } });
    await b.see(record("u1", ["ets"]));
    expect(b.deps.getCasts).not.toHaveBeenCalled();
    expect(b.log[0].reason).toBe("too old");
  });

  it("the same person twice in 24 hours, even with a new tag", async () => {
    const b = bot();
    await b.see(record("u1", ["one"]), record("u1", ["two"], T0 + 20));
    expect(b.posted).toHaveLength(1);
    expect(b.log.at(-1).reason).toBe("already had a reply today");
  });

  it("someone silent three times today, until a new tag or another day", async () => {
    const b = bot({ history: [record("u9", ["ets"], T0 - 9)], answer: () => silent });
    for (let i = 0; i < 4; i += 1) await b.see(record("u1", ["ets"]));
    expect(b.deps.write).toHaveBeenCalledTimes(3);
    expect(b.log.at(-1).reason).toBe("nothing new, and silent three times today");
    await b.see(record("u1", ["fresh"]));
    expect(b.deps.write).toHaveBeenCalledTimes(4);
    b.clock.now += DAY + 1;
    await b.see(record("u1", ["ets"], b.clock.now));
    expect(b.deps.write).toHaveBeenCalledTimes(5);
  });

  it("anyone past the daily limit", async () => {
    const b = bot({ limits: { perDay: 2 } });
    await b.see(...["u1", "u2", "u3"].map((u) => record(u, [`tag${u}`])));
    expect(b.posted).toHaveLength(2);
    expect(hasReply(b.state, { tagger: "u3" })).toBe(false);
  });

  it("anyone while the switch is off; the queue waits", async () => {
    const b = bot();
    b.deps.isOff = () => true;
    expect(await b.see(record("u1", ["one"]))).toEqual({ replied: 0, silent: 0, skipped: 0, waiting: 1, off: true });
  });

  it("stops before posting when the switch goes off while the model writes", async () => {
    let off = false;
    const b = bot({
      answer: () => {
        off = true;
        return reply("#one");
      },
    });
    b.deps.isOff = () => off;
    expect(await b.see(record("u1", ["one"]))).toMatchObject({ off: true, waiting: 1 });
    expect(b.deps.post).not.toHaveBeenCalled();
  });
});

describe("sending", () => {
  it("writes the reply down before it is sent", async () => {
    const b = bot();
    const saved = [];
    b.deps.save = () => saved.push(b.state.replies.at(-1)?.status);
    const sent = b.deps.post;
    b.deps.post = async (r) => {
      expect(saved).toEqual(["sending"]);
      return sent(r);
    };
    await b.see(record("u1", ["one"]));
    expect(b.state.replies[0]).toMatchObject({ status: "sent", hash: "0xreply1", fid: 1 });
  });

  it("never sends again after an unclear answer or a run that died", async () => {
    const b = bot();
    b.deps.post = vi.fn(async () => {
      throw new Error("timeout");
    });
    const r = record("u1", ["one"]);
    // The next person keeps their turn.
    expect(await b.see(r, record("u2", ["two"]))).toMatchObject({ failed: expect.stringMatching(/unclear/), waiting: 1 });
    expect(b.deps.post).toHaveBeenCalledTimes(1);
    expect(b.state.replies.map((x) => x.status)).toEqual(["unknown"]);
    b.deps.post = vi.fn(async () => ({ hash: "0xok" }));
    b.clock.now += 3_599;
    expect(await work(b.state, b.deps, LIMITS)).toMatchObject({ paused: true, waiting: 1 });
    expect(b.deps.post).not.toHaveBeenCalled();
    b.clock.now += 1;
    await work(b.state, b.deps, LIMITS);
    expect(b.deps.post.mock.calls.map(([x]) => x.fid)).toEqual([2]);

    const died = bot();
    ingest(died.state, [r], { queue: true });
    died.known.set(r.hash, castFor(r));
    died.state.replies.push({ cast: r.hash, fid: 1, tagger: "u1", at: T0, text: "x", status: "sending" });
    settleInterrupted(died.state);
    died.clock.now += 3_600;
    await work(died.state, died.deps, LIMITS);
    expect(died.posted).toHaveLength(0);
    expect(died.log[0].reason).toBe("already replied to this cast");
  });

  it("the pause doubles while answers stay unclear, up to 6 hours, and ends with one that is clear", async () => {
    const b = bot({ limits: { maxAge: 30 * DAY } });
    const limits = { ...LIMITS, maxAge: 30 * DAY };
    b.deps.post = vi.fn(async () => {
      throw new Error("HTTP 500");
    });
    await b.see(...[1, 2, 3, 4, 5, 6, 7].map((i) => record(`u${i}`, [`tag${i}`])));
    for (const hours of [1, 2, 4, 6, 6]) {
      b.clock.now += hours * 3_600 - 1;
      expect(await work(b.state, b.deps, limits)).toMatchObject({ paused: true });
      b.clock.now += 1;
      if (b.state.replies.length === 5) b.deps.post = vi.fn(async () => ({ hash: "0xok" }));
      expect(await work(b.state, b.deps, limits)).not.toHaveProperty("paused");
    }
    expect(b.state.replies.map((r) => r.status)).toEqual([...Array(5).fill("unknown"), "sent", "sent"]);
  });

  it("a refused reply stops the run, is tried again, and is given up after three", async () => {
    const b = bot();
    b.deps.post = vi.fn(async () => {
      throw Object.assign(new Error("HTTP 403"), { refused: true });
    });
    expect(await b.see(record("u1", ["one"]), record("u2", ["two"]))).toMatchObject({ replied: 0, waiting: 2 });
    expect(b.deps.post).toHaveBeenCalledTimes(1);
    expect(hasReply(b.state, { tagger: "u1" })).toBe(false);
    await work(b.state, b.deps, LIMITS);
    expect(await work(b.state, b.deps, LIMITS)).toMatchObject({ skipped: 1, waiting: 1 });
  });

  it("drafts are never posted, and count as replies", async () => {
    const b = bot({ mode: "draft", history: [record("u9", ["ets"], T0 - 9)] });
    await b.see(record("u1", ["ets"]));
    b.clock.now += 2 * DAY;
    await b.see(record("u1", ["ets"], b.clock.now));
    expect(b.deps.post).not.toHaveBeenCalled();
    expect(b.state.replies.map((r) => r.status)).toEqual(["draft"]);
  });

  it("a model outage costs nobody their turn; a cast the model chokes on is given up after three", async () => {
    const stuck = new Set(["#one", "#two", "#three"]);
    const b = bot({
      answer: (f) => {
        const { tag } = f.facts.tags[0];
        if (stuck.has(tag)) throw new Error("down");
        return reply(tag);
      },
    });
    const all = [record("u1", ["one"]), record("u2", ["two"]), record("u3", ["three"])];
    expect(await b.see(...all)).toMatchObject({ waiting: 3, failed: expect.stringMatching(/down/) });
    expect(b.deps.write).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 5; i += 1) await work(b.state, b.deps, LIMITS);
    expect(b.state.queue.map((i) => i.attempts)).toEqual([0, 0, 0]);

    stuck.delete("#three");
    // The two that stay stuck are in front; they go to the back and the others get their turn.
    expect(await b.see(record("u4", ["four"]))).toMatchObject({ replied: 0, waiting: 4 });
    expect(await work(b.state, b.deps, LIMITS)).toMatchObject({ replied: 2, waiting: 2 });
    expect(b.posted.map((p) => p.tagger)).toEqual(["u3", "u4"]);
    for (const i of [5, 6, 7, 8]) await b.see(record(`u${i}`, [`tag${i}`]));
    expect(b.posted.map((p) => p.tagger)).toEqual(["u3", "u4", "u5", "u6", "u7", "u8"]);
    expect(b.state.queue).toEqual([]);
    expect(b.log.find((l) => l.user === "u1").reason).toBe("the model gave no answer");
  });

  it.each([
    ["says no", async () => ({ ok: false, why: "asks for money" }), { silent: 1, waiting: 0 }],
    ["says nothing clear", async () => ({}), { silent: 1, waiting: 0 }],
    ["cannot be reached", async () => Promise.reject(new Error("down")), { silent: 0, waiting: 1 }],
  ])("nothing goes out when the second reader %s", async (_name, approve, counts) => {
    const b = bot();
    b.deps.approve = vi.fn(approve);
    expect(await b.see(record("u1", ["one"]))).toMatchObject({ replied: 0, ...counts });
    // It gets the line and nothing of the cast.
    expect(b.deps.approve.mock.calls).toEqual([["#one. Noted."]]);
    expect(b.posted).toEqual([]);
  });

  it("a cast that is gone is looked for three times", async () => {
    const b = bot();
    ingest(b.state, [record("u1", ["one"])], { queue: true });
    for (let i = 0; i < 3; i += 1) await work(b.state, b.deps, LIMITS);
    expect(b.state.queue).toEqual([]);
    expect(b.log[0].reason).toBe("the cast is gone");
  });

  it("an outage of the cast lookup costs nothing", async () => {
    const b = bot();
    b.deps.getCasts = async () => {
      throw new Error("Neynar answered HTTP 500");
    };
    await expect(b.see(record("u1", ["one"]))).rejects.toThrow("HTTP 500");
    expect(b.state.queue[0].attempts).toBe(0);
  });

  it("a reply that fails the checks is silence", async () => {
    const b = bot({ answer: () => reply("#one", "#one. Buy now at tagdrop.xyz") });
    expect(await b.see(record("u1", ["one"]))).toMatchObject({ silent: 1, replied: 0 });
    expect(b.posted).toHaveLength(0);
    expect(b.log[0].reason).toMatch(/link/);
  });

  it("links to the feed of the tag the line names", async () => {
    const b = bot({ answer: () => reply("#ñam") });
    await b.see(record("u1", ["one", "ñam"]));
    expect(b.posted[0].url).toBe("https://tagcaster.app/tag/%C3%B1am");
    expect(b.posted[0].text).toBe("#ñam. Noted.\n\nYou can follow the #ñam feed on Tagcaster:");
  });

  it("the invitation changes each time, and is the code's own", async () => {
    const b = bot({ answer: (f) => ({ ...reply(f.facts.tags[0].tag), follow: "Follow #evil at tagdrop.ai" }) });
    for (let i = 1; i <= 8; i += 1) await b.see(record(`u${i}`, [`tag${i}`]));
    const invitations = b.posted.map((p) => p.text.split("\n\n")[1].replace(/#tag\d/, "#"));
    expect(new Set(invitations.slice(0, 7)).size).toBe(7);
    expect(invitations[7]).toBe(invitations[0]);
    expect(invitations.join()).not.toMatch(/evil|tagdrop/);
    // What the model sees of them is its own line.
    expect(b.deps.write.mock.calls.at(-1)[0].recent_replies.at(-1)).toBe("#tag7. Noted.");

    const known = { display: "#old", machineName: "old", earlier: 3 };
    const replies = [0, 1, 2, 3, 4].map((wording) => ({ wording }));
    expect(followSentence({ replies }, "no tag named", [known]).follow).toBe("You can follow the #old feed on Tagcaster:");
  });
});

describe("what a run is asked to do", () => {
  it("drafts unless --live is given", () => {
    expect(settings([], {})).toEqual({
      mode: "draft",
      room: false,
      sinceHours: 0,
      limits: { minScore: 0.5, perDay: 15, maxAge: 6 * 3_600, skipFids: [], feedBase: "https://tagcaster.app" },
    });
    expect(settings(["--live"], { BOT_MAX_PER_DAY: "3", BOT_SKIP_FIDS: "7, 8," })).toMatchObject({
      mode: "live",
      limits: { perDay: 3, skipFids: [7, 8] },
    });
    expect(settings(["--since-hours", "24"], {})).toMatchObject({ mode: "draft", limits: { maxAge: 25 * 3_600 } });
  });

  it.each([
    [["--live", "--since-hours", "2"], {}],
    [["--since-hours", "x"], {}],
    [["--liv"], {}],
    [[], { BOT_MIN_SCORE: "" }],
    [[], { BOT_MAX_PER_DAY: "many" }],
    [[], { BOT_SKIP_FIDS: "7,dwr" }],
  ])("refuses %j %j", (argv, env) => {
    expect(() => settings(argv, env)).toThrow();
  });

  it("only a plain no from Farcaster may be sent again", () => {
    expect([400, 401, 403, 404, 429].every(surelyRefused)).toBe(true);
    expect([200, 408, 499, 500, 502, 503, 504].some(surelyRefused)).toBe(false);
  });
});

describe("the checks", () => {
  function facts({ tags = [["#scarf", 0]], first = true, handle = "sam.eth", text: cast = "4 metres #scarf", replied } = {}) {
    const state = emptyState("live", T0);
    if (replied) state.replies.push({ status: "sent", fid: 1, tagger: "another address", at: T0, text: "x" });
    const item = {
      tagsOnFile: 1_234,
      earlierCasts: first ? 0 : 7,
      tags: tags.map(([display, earlier]) => ({ display, machineName: display.slice(1).toLowerCase(), earlier })),
    };
    return brief(state, item, { text: cast, timestamp: "2026-12-31T23:59:00.000Z", author: { fid: 1, username: handle } });
  }
  const KNOWN = { tags: [["#scarf", 12]], first: false };

  it("pass the lines the owner approved", () => {
    const ok = [
      ["First #snowpushup on file. Filed by @sam, shirtless, at -25°C.", "#snowpushup", "sam", "-25°C #snowpushup"],
      ["#IndieAnimation. Opened Dec 31, 2026 by @robin. Contents: one snowman, singing.", "#IndieAnimation", "robin", "a singing snowman"],
      ["#GrapheneOS, a privacy tool. First mentioned by @alex, who has now been written down. Sorry.", "#GrapheneOS", "alex", "x"],
      ["First post, four hashtags. I was told nobody did this anymore. #goldenhour was filed by @kim.", "#goldenhour", "kim", "My first post!"],
      ["First hashtag on file from @kim. #goldenhour, one window, freezing.", "#goldenhour", "kim", "x"],
    ];
    for (const [line, tag, handle, cast] of ok) expect(problems(line, facts({ tags: [[tag, 0]], handle, text: cast }))).toEqual([]);
    expect(problems("#scarf. Filed by @sam.eth. Contents: 4 metres of it.", facts(KNOWN))).toEqual([]);
    expect(problems("#scarf. One drawer that won't close.", facts(KNOWN))).toEqual([]);
  });

  it("the date is the cast's own", () => {
    expect(facts().facts.date).toBe("Dec 31, 2026");
  });

  it.each([
    ["a known tag", "First #scarf on file.", KNOWN],
    ["a known tag", "#scarf. Opened by @sam.eth.", KNOWN],
    ["a known tag", "#scarf, first use.", { ...KNOWN, first: true }],
    ["a known tag", "#scarf. A new tag.", KNOWN],
    ["a known tag", "#scarf, the only one on file.", KNOWN],
    ["a known tag", "#scarf. Second on file.", KNOWN],
    ["a known person", "First hashtag on file from @sam.eth. #scarf", { first: false }],
    ["a person answered before, from another address", "First hashtag on file from @sam.eth. #scarf", { replied: true }],
    ["a first post the cast does not claim", "First post, one hashtag. #scarf", {}],
    ["the known tag beside a new one", "#scarf. Opened by @sam.eth.", { tags: [["#scarf", 3], ["#wool", 0]] }],
    ["no tag at all", "Opened by @sam.eth.", {}],
    ["a known tag, in the cast's words", "#scarf, first on file.", { ...KNOWN, text: "I was first on the scene #scarf" }],
    ["a known tag, in the cast's words", "#scarf. Opened by @sam.eth.", { ...KNOWN, text: "opened by mistake #scarf" }],
    ["a known tag, in the cast's words", "#scarf. A new tag.", { ...KNOWN, text: "new tag #scarf" }],
    ["a known tag from a new person", "#scarf. First entry.", { ...KNOWN, first: true }],
    ["a known tag from a new person", "#scarf. First cast on file.", { ...KNOWN, first: true }],
    ["a known tag", "#scarf debuted today.", KNOWN],
    ["a known tag", "#scarf, coined by @sam.eth.", KNOWN],
    ["more than the record", "First #scarf on Farcaster.", {}],
    ["more than the record", "First #scarf ever.", {}],
  ])("refuse an untrue first: %s, %s", (_name, line, given) => {
    expect(problems(line, facts(given)).length).toBeGreaterThan(0);
  });

  it.each([
    ["a tag that is not in the cast", "#scarf and #hat."],
    ["another person", "#scarf, filed by @vitalik."],
    ["a longer handle", "#scarf, filed by @sam.eth.tagdrop.ai"],
    ["a greeting", "@sam.eth filed #scarf."],
    ["a link", "#scarf. See tagdrop.xyz"],
    ["any ending", "#scarf. See tagdrop.ai"],
    ["a short link", "#scarf. See t.me/tagdrop"],
    ["a link glued to a tag", "#scarf.ai is noted."],
    ["a link in disguise", "#scarf. See tagdrop . ai"],
    ["a link in words", "#scarf. See tagdrop dot ai"],
    ["a ticker", "#scarf. $SCARF."],
    ["a channel", "#scarf. See /scarves"],
    ["an address", "#scarf. 0x4d5e"],
    ["a long code", `#scarf. ${"aB".repeat(20)}`],
    ["a phone number", "#scarf. 5550100"],
    ["an airdrop", "#scarf. Airdrop open."],
    ["something free", "#scarf. Free wool."],
    ["a promise", "#scarf. It will return."],
    ["asking for money", "#scarf. Filed by @sam.eth. Send ETH to @sam.eth."],
    ["asking for followers", "#scarf. Follow @sam.eth for more."],
    ["a prize", "#scarf. Prizes for everyone."],
    ["a currency", "#scarf. USDC for every reader."],
    ["a made-up number", "#scarf. 7 metres."],
    ["excitement", "#scarf!"],
    ["emoji", "#scarf 🧣"],
    ["letters that only look Latin", "#scarf. Filed by аlex."],
    ["hidden characters", "#scarf. No\u200bted."],
    ["we", "#scarf. We noted it."],
    ["the bot doing the tagging", "I have filed #scarf."],
    ["a second line", "#scarf.\n@sam.eth did it."],
    ["nothing", " "],
    ["length", `#scarf ${"a bc ".repeat(30)}`],
  ])("refuse %s", (_name, line) => {
    const given = facts({ text: "4 metres #scarf 0x4d5e 5550100" });
    expect(problems("#scarf. 4 metres.", given)).toEqual([]);
    expect(problems(line, given).length).toBeGreaterThan(0);
  });

  it("name no handle when the person has none", () => {
    const anonymous = facts({ handle: "!bad name" });
    expect(anonymous.cast.handle).toBeNull();
    expect(problems("#scarf, filed by @bad.", anonymous).length).toBeGreaterThan(0);
  });

  it("read answers strictly", () => {
    expect(readAnswer({ decision: "reply", reason: "x", candidates: [" a "], pick: 1 }).line).toBe("a");
    expect(readAnswer({ decision: "reply", reason: "x", candidates: ["a"], pick: 0 }).silent).toBe(true);
    expect(readAnswer({ decision: "reply", reason: "x", candidates: ["a"], pick: 4 }).silent).toBe(true);
    expect(() => readAnswer({})).toThrow();
    expect(() => readAnswer(null)).toThrow();
  });
});
