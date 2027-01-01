import { describe, expect, it, vi } from "vitest";
import {
  BOT_FID,
  DAY,
  brief,
  emptyState,
  hasReply,
  ingest,
  namedTag,
  problems,
  readAnswer,
  settleInterrupted,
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
  follow: `You can follow ${tag} here:`,
});
const silent = { decision: "silent", reason: "an advert", candidates: [], pick: 0, follow: "" };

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
    ["an old cast", {}, { maxAge: 10 }, "too old"],
  ];
  it.each(cases)("%s: the model is not even asked", async (_name, cast, limits, reason) => {
    const b = bot({ casts: { u1: cast }, limits });
    expect(await b.see(record("u1", ["ets"]))).toMatchObject({ skipped: 1, waiting: 0 });
    expect(b.deps.write).not.toHaveBeenCalled();
    expect(b.log[0].reason).toBe(reason);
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
    expect((await b.see(r)).failed).toMatch(/unclear/);
    expect(b.state.replies[0].status).toBe("unknown");

    const died = bot();
    ingest(died.state, [r], { queue: true });
    died.known.set(r.hash, castFor(r));
    died.state.replies.push({ cast: r.hash, fid: 1, tagger: "u1", at: T0, text: "x", status: "sending" });
    settleInterrupted(died.state);
    await work(died.state, died.deps, LIMITS);
    expect(died.posted).toHaveLength(0);
    expect(died.log[0].reason).toBe("already replied to this cast");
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

  it("a model failure keeps the cast for the next run; a missing cast too, three times at most", async () => {
    let fail = true;
    const b = bot({
      answer: (f) => {
        if (fail) throw new Error("down");
        return reply(f.facts.tags[0].tag);
      },
    });
    expect(await b.see(record("u1", ["one"]))).toMatchObject({ waiting: 1, failed: expect.stringMatching(/down/) });
    fail = false;
    expect(await work(b.state, b.deps, LIMITS)).toMatchObject({ replied: 1, waiting: 0 });

    const gone = bot();
    ingest(gone.state, [record("u1", ["one"])], { queue: true });
    for (let i = 0; i < 3; i += 1) await work(gone.state, gone.deps, LIMITS);
    expect(gone.state.queue).toEqual([]);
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

  it("links to the feed of the tag the follow sentence names", async () => {
    const b = bot({ answer: () => ({ ...reply("#ñam", "#one. Noted."), follow: "#ñam can be followed here." }) });
    await b.see(record("u1", ["one", "ñam"]));
    expect(b.posted[0].url).toBe("https://tagcaster.app/tag/%C3%B1am");
    expect(b.posted[0].text).toBe("#one. Noted.\n\n#ñam can be followed here.");
  });
});

describe("the checks", () => {
  function facts({ tags = [["#scarf", 0]], first = true, handle = "sam.eth", text: cast = "4 metres #scarf" } = {}) {
    const state = emptyState("live", T0);
    const item = {
      at: T0,
      tagsOnFile: 1_234,
      earlierCasts: first ? 0 : 7,
      tags: tags.map(([display, earlier]) => ({ display, machineName: display.slice(1).toLowerCase(), earlier })),
    };
    return brief(state, item, { text: cast, author: { username: handle } });
  }
  const FOLLOW = "#scarf can now be followed:";

  it("pass the lines the owner approved", () => {
    const ok = [
      ["First #snowpushup on file. Filed by @sam, shirtless, at -25°C.", "#snowpushup", "sam", "-25°C #snowpushup"],
      ["#GrapheneOS, a privacy tool. First mentioned by @alex, who has now been written down. Sorry.", "#GrapheneOS", "alex", "#GrapheneOS"],
      ["First post, four hashtags. I was told nobody did this anymore. #goldenhour was filed by @kim.", "#goldenhour", "kim", "#goldenhour"],
    ];
    for (const [line, tag, handle, cast] of ok) {
      expect(problems(line, `${tag} can now be followed:`, facts({ tags: [[tag, 0]], handle, text: cast }))).toEqual([]);
    }
  });

  it("pass a known person with a known tag when nothing is called a first", () => {
    const known = facts({ tags: [["#scarf", 12]], first: false });
    expect(problems("#scarf. Filed by @sam.eth. Contents: 4 metres of it.", FOLLOW, known)).toEqual([]);
    for (const line of ["First #scarf on file.", "#scarf. Opened by @sam.eth.", "The first scarf, 4 metres. #scarf", "First hashtag on file from @sam.eth. #scarf"]) {
      expect(problems(line, FOLLOW, known)).not.toEqual([]);
    }
  });

  it.each([
    ["a tag that is not in the cast", "#scarf and #hat.", FOLLOW],
    ["another person", "#scarf, filed by @vitalik.", FOLLOW],
    ["a greeting", "@sam.eth filed #scarf.", FOLLOW],
    ["a link", "#scarf. See tagdrop.xyz", FOLLOW],
    ["a made-up number", "#scarf. 5 metres.", FOLLOW],
    ["a claim past the record", "#scarf, the first on Farcaster.", FOLLOW],
    ["excitement", "#scarf!", FOLLOW],
    ["emoji", "#scarf 🧣", FOLLOW],
    ["we", "#scarf. We noted it.", FOLLOW],
    ["the bot doing the tagging", "I have filed #scarf.", FOLLOW],
    ["a second line", "#scarf.\n@sam.eth did it.", FOLLOW],
    ["a page", "#scarf.", "#scarf has a page you can follow:"],
    ["an alert", "#scarf.", "Follow #scarf and I'll let you know."],
    ["no tag to follow", "#scarf.", "You can follow it here:"],
    ["no invitation", "#scarf.", "#scarf is here:"],
    ["nothing", " ", FOLLOW],
    ["length", `#scarf ${"a".repeat(130)}`, FOLLOW],
  ])("refuse %s", (_name, line, follow) => {
    expect(problems(line, follow, facts())).not.toEqual([]);
  });

  it("name no handle when the person has none", () => {
    const anonymous = facts({ handle: "!bad name" });
    expect(anonymous.cast.handle).toBeNull();
    expect(problems("#scarf, filed by @bad.", FOLLOW, anonymous)).not.toEqual([]);
  });

  it("find the tag whatever its case, and read answers strictly", () => {
    expect(namedTag("Follow #SCARF:", [{ display: "#scarf", machineName: "scarf" }])?.machineName).toBe("scarf");
    expect(namedTag("Follow it", [{ display: "#scarf" }])).toBeUndefined();
    expect(readAnswer({ decision: "reply", reason: "x", candidates: ["a"], pick: 0, follow: "f" }).silent).toBe(true);
    expect(readAnswer({ decision: "reply", reason: "x", candidates: ["a"], pick: 4, follow: "f" }).silent).toBe(true);
    expect(() => readAnswer({})).toThrow();
    expect(() => readAnswer(null)).toThrow();
  });
});
