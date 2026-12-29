import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  farcasterOpen,
  gaOpenHitUrl,
  isMiniAppOpen,
  MINIAPP_ENTRIES,
  MINIAPP_OPEN_EVENT,
  type MiniAppOpen,
  resetMiniAppOpenForTests,
  sendMiniAppOpen,
  WEB_OPEN,
  withoutQuery,
} from "@/lib/mini/analytics";

const GA = { measurementId: "G-TEST", pageLocation: "https://tagcaster.app/mini" };

// Values that must never reach analytics, planted in every context shape below.
const FID = 977233;
const USERNAME = "alice-secret-name";
const CAST_HASH = "0x6a112e2d35e2d2008e25dd29811e8769d1edd9ca";
const NOTIFICATION_ID = "notif-7f3a";
const TOKEN = "notif-token-xyz";
const FORBIDDEN = [String(FID), USERNAME, CAST_HASH, NOTIFICATION_ID, TOKEN, "cursor=", "?q=", "Alice Secret", "warpcast.com", "secret-channel"];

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

/** Every string the event leaves the page as: the GA hit URL and the Vercel track arguments. */
function sentStrings(open: MiniAppOpen): string[] {
  resetMiniAppOpenForTests();
  const beacon = vi.fn<(url: string) => void>();
  const track = vi.fn<(name: string, data: MiniAppOpen) => void>();
  sendMiniAppOpen(open, { beacon, track, blankReferrer: () => {} }, GA);
  return [...beacon.mock.calls.map(([url]) => decodeURIComponent(url)), ...track.mock.calls.map((args) => JSON.stringify(args))];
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
      for (const s of sentStrings(open)) for (const bad of FORBIDDEN) expect(s).not.toContain(bad);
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

describe("gaOpenHitUrl", () => {
  it("lists only fixed parameters, the event name and the two fields", () => {
    const url = new URL(gaOpenHitUrl({ surface: "farcaster", entry: "cast_embed" }, { ...GA, clientId: "123.456", now: 1_700_000_000_000 }));
    expect(url.origin + url.pathname).toBe("https://www.google-analytics.com/g/collect");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      v: "2",
      tid: "G-TEST",
      cid: "123.456",
      sid: "1700000000",
      sct: "1",
      seg: "0",
      _s: "1",
      _ss: "1",
      _fv: "1",
      _nsi: "1",
      en: MINIAPP_OPEN_EVENT,
      "ep.surface": "farcaster",
      "ep.entry": "cast_embed",
      dl: "https://tagcaster.app/mini",
    });
  });
});

describe("sendMiniAppOpen", () => {
  it("sends one GA hit and one Vercel event, blanking the referrer before track, once per page load", () => {
    const order: string[] = [];
    const senders = {
      beacon: vi.fn(() => void order.push("beacon")),
      track: vi.fn(() => void order.push("track")),
      blankReferrer: vi.fn(() => void order.push("blank")),
    };
    expect(sendMiniAppOpen({ surface: "farcaster", entry: "launcher" }, senders, GA)).toBe(true);
    expect(sendMiniAppOpen(WEB_OPEN, senders, GA)).toBe(false);
    expect(order).toEqual(["beacon", "blank", "track"]);
    expect(senders.track).toHaveBeenCalledWith(MINIAPP_OPEN_EVENT, { surface: "farcaster", entry: "launcher" });
  });

  it("refuses an object with any field beyond surface and entry", () => {
    const track = vi.fn();
    const beacon = vi.fn();
    const sneaky = { surface: "farcaster", entry: "launcher", fid: FID } as unknown as MiniAppOpen;
    expect(sendMiniAppOpen(sneaky, { beacon, track, blankReferrer: () => {} }, GA)).toBe(false);
    expect(track).not.toHaveBeenCalled();
    expect(beacon).not.toHaveBeenCalled();
  });

  it("ignores failing senders", () => {
    const senders = {
      beacon: () => {
        throw new Error("no beacon");
      },
      track: vi.fn(),
      blankReferrer: () => {},
    };
    expect(sendMiniAppOpen(WEB_OPEN, senders, GA)).toBe(true);
    expect(senders.track).toHaveBeenCalledOnce();
  });
});
