import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  blankReferrer,
  farcasterOpen,
  isMiniAppOpen,
  MINIAPP_ENTRIES,
  MINIAPP_OPEN_EVENT,
  type MiniAppOpen,
  resetMiniAppOpenForTests,
  sendMiniAppOpen,
  WEB_OPEN,
  withoutQuery,
} from "@/lib/mini/analytics";

// Values that must never reach analytics, planted in every context shape below.
const FID = 977233;
const USERNAME = "alice-secret-name";
const CAST_HASH = "0x6a112e2d35e2d2008e25dd29811e8769d1edd9ca";
const NOTIFICATION_ID = "notif-7f3a";
const TOKEN = "notif-token-xyz";
const REFERRER = `https://farcaster.xyz/${USERNAME}/0xabc?fid=${FID}`;
const FORBIDDEN = [String(FID), USERNAME, CAST_HASH, NOTIFICATION_ID, TOKEN, "cursor=", "Alice Secret", "warpcast.com", "secret-channel"];

const cast = { author: { fid: FID, username: USERNAME, displayName: "Alice Secret" }, hash: CAST_HASH, text: "#farcaster hi", embeds: [] };
const LOCATIONS: unknown[] = [
  { type: "cast_embed", embed: `https://tagcaster.app/mini/tag/farcaster?cursor=${CAST_HASH}`, cast },
  { type: "cast_share", cast },
  { type: "notification", notification: { notificationId: NOTIFICATION_ID, title: `@${USERNAME}`, body: TOKEN } },
  { type: "launcher" },
  { type: "channel", channel: { key: "secret-channel", name: "secret-channel", imageUrl: "https://i.example/c.png" } },
  { type: "open_miniapp", referrerDomain: "warpcast.com" },
  { type: `fid:${FID}` },
  { type: { fid: FID } },
  { type: "__proto__" },
  { fid: FID, username: USERNAME },
  [USERNAME],
  USERNAME,
  FID,
  null,
  undefined,
];

/** A document stand-in whose referrer comes from a prototype getter, like the real Document. */
function fakeDoc(pathname = "/mini/tag/farcaster") {
  const proto = { get referrer() {
    return REFERRER;
  } };
  const doc = Object.create(proto) as { referrer: string; location: { pathname: string } };
  doc.location = { pathname };
  return { doc, proto };
}

/** What track() receives for one open, plus the referrer the Vercel script would read at that moment. */
function sent(open: MiniAppOpen): string[] {
  resetMiniAppOpenForTests();
  const { doc } = fakeDoc();
  const out: string[] = [];
  sendMiniAppOpen(open, (name, data) => out.push(JSON.stringify([name, data]), doc.referrer), doc);
  return out;
}

beforeEach(() => resetMiniAppOpenForTests());

describe("farcasterOpen", () => {
  it("maps each SDK location type to itself", () => {
    for (const type of MINIAPP_ENTRIES) expect(farcasterOpen({ type, extra: USERNAME })).toEqual({ surface: "farcaster", entry: type });
  });

  it("keeps only surface and entry for every context shape; unknown types become other", () => {
    for (const location of LOCATIONS) {
      const open = farcasterOpen(location);
      expect(Object.keys(open).sort()).toEqual(["entry", "surface"]);
      expect(isMiniAppOpen(open)).toBe(true);
      const out = sent(open);
      expect(out).toHaveLength(2);
      for (const s of out) for (const bad of FORBIDDEN) expect(s).not.toContain(bad);
    }
    expect(farcasterOpen({ type: "__proto__" }).entry).toBe("other");
    expect(farcasterOpen(undefined).entry).toBe("other");
  });
});

describe("isMiniAppOpen", () => {
  it("accepts exactly the allowed shapes", () => {
    expect(isMiniAppOpen(WEB_OPEN)).toBe(true);
    expect(isMiniAppOpen({ surface: "farcaster", entry: "other" })).toBe(true);
    for (const entry of MINIAPP_ENTRIES) expect(isMiniAppOpen({ entry, surface: "farcaster" })).toBe(true);
  });

  it("rejects extra keys, other values and other types", () => {
    for (const bad of [
      { surface: "farcaster", entry: "launcher", fid: FID },
      { surface: "farcaster", entry: "launcher", username: USERNAME },
      { surface: "farcaster", entry: USERNAME },
      { surface: "web", entry: "launcher" },
      { surface: "farcaster", entry: "web" },
      { surface: "mobile", entry: "launcher" },
      { surface: "farcaster" },
      ["farcaster", "launcher"],
      "farcaster",
      null,
      undefined,
    ]) {
      expect(isMiniAppOpen(bad)).toBe(false);
    }
  });
});

describe("withoutQuery", () => {
  it("drops the query string and fragment", () => {
    expect(withoutQuery("https://tagcaster.app/mini/tag/farcaster?cursor=abc&fid=1#x")).toBe("https://tagcaster.app/mini/tag/farcaster");
    expect(withoutQuery("https://tagcaster.app/mini")).toBe("https://tagcaster.app/mini");
    expect(withoutQuery("not a url")).toBeNull();
  });
});

describe("blankReferrer", () => {
  it("blanks the referrer on a mini app document only, leaving the prototype alone", () => {
    const { doc, proto } = fakeDoc("/mini/about");
    const other = Object.create(proto) as { referrer: string };
    expect(blankReferrer(doc)).toBe(true);
    expect(doc.referrer).toBe("");
    expect(other.referrer).toBe(REFERRER);
    expect(proto.referrer).toBe(REFERRER);
  });

  it("does nothing off the mini app paths", () => {
    for (const pathname of ["/", "/about", "/tag/mini", "/minis"]) {
      const { doc } = fakeDoc(pathname);
      expect(blankReferrer(doc)).toBe(false);
      expect(doc.referrer).toBe(REFERRER);
    }
  });

  it("works on a real-shaped Document: an own property shadows Document.prototype's getter", () => {
    class Doc {
      location = { pathname: "/mini" };
      get referrer() {
        return REFERRER;
      }
    }
    const doc = new Doc();
    blankReferrer(doc);
    expect(doc.referrer).toBe("");
    expect(new Doc().referrer).toBe(REFERRER);
  });
});

describe("sendMiniAppOpen", () => {
  it("tracks once per page load, with the referrer already blank", () => {
    const { doc } = fakeDoc();
    const seen: string[] = [];
    const track = vi.fn(() => void seen.push(doc.referrer));
    expect(sendMiniAppOpen({ surface: "farcaster", entry: "launcher" }, track, doc)).toBe(true);
    expect(sendMiniAppOpen(WEB_OPEN, track, doc)).toBe(false);
    expect(track.mock.calls).toEqual([[MINIAPP_OPEN_EVENT, { surface: "farcaster", entry: "launcher" }]]);
    expect(seen).toEqual([""]);
  });

  it("refuses an object with any field beyond surface and entry", () => {
    const track = vi.fn();
    const sneaky = { surface: "farcaster", entry: "launcher", fid: FID } as unknown as MiniAppOpen;
    expect(sendMiniAppOpen(sneaky, track, fakeDoc().doc)).toBe(false);
    expect(track).not.toHaveBeenCalled();
  });

  it("sends nothing off a mini app path (the referrer could not be blanked)", () => {
    const track = vi.fn();
    expect(sendMiniAppOpen(WEB_OPEN, track, fakeDoc("/about").doc)).toBe(false);
    expect(track).not.toHaveBeenCalled();
  });

  it("ignores a failing track", () => {
    const track = vi.fn(() => {
      throw new Error("va down");
    });
    expect(sendMiniAppOpen(WEB_OPEN, track, fakeDoc().doc)).toBe(true);
  });
});
