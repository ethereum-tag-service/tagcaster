import { describe, expect, it } from "vitest";
import {
  basescanTokenUrl,
  basescanTxUrl,
  DEFAULT_ETSCAN_URL,
  etscanBase,
  etscanChannelUrl,
  etscanRecordUrl,
  etscanTagUrl,
  etscanUserUrl,
  farcasterCastUrl,
  farcasterProfileUrl,
  t4agTagUrl,
} from "@/lib/links";

const CAST = "0xA90336E7C1A4E7DD475E1580EEDCFB981F5865D1";
const TX = "0x4f75572df39928cb7cf80a7072ca325ebc054f000937c8acaff66d1607c133f1";

describe("farcasterCastUrl", () => {
  it("builds the hash-only conversations URL on farcaster.xyz, lowercased", () => {
    expect(farcasterCastUrl(CAST)).toBe(
      "https://farcaster.xyz/~/conversations/0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1",
    );
  });
  it("returns null for a value that is not a cast hash", () => {
    expect(farcasterCastUrl("0x123")).toBeNull();
    expect(farcasterCastUrl("javascript:alert(1)")).toBeNull();
    expect(farcasterCastUrl(null)).toBeNull();
    expect(farcasterCastUrl(undefined)).toBeNull();
  });
});

describe("farcasterProfileUrl", () => {
  it("builds the farcaster.xyz profile URL", () => {
    expect(farcasterProfileUrl("yerbearserker")).toBe("https://farcaster.xyz/yerbearserker");
    expect(farcasterProfileUrl("name.eth")).toBe("https://farcaster.xyz/name.eth");
  });
  it("returns null for a value that is not a username", () => {
    for (const bad of ["", "a/b", "../x", "-x", "a b", "?q=1", null, undefined]) {
      expect(farcasterProfileUrl(bad)).toBeNull();
    }
  });
});

describe("basescanTxUrl", () => {
  it("builds the Base Sepolia tx URL", () => {
    expect(basescanTxUrl(TX)).toBe(`https://sepolia.basescan.org/tx/${TX}`);
  });
  it("returns null for a malformed hash", () => {
    expect(basescanTxUrl(CAST)).toBeNull();
    expect(basescanTxUrl(`${TX}/../x`)).toBeNull();
    expect(basescanTxUrl(null)).toBeNull();
  });
});

describe("basescanTokenUrl", () => {
  it("builds the Base Sepolia token URL, lowercased", () => {
    expect(basescanTokenUrl("0xC8A0665AEA360CAEBE6E8D18B7D7C9967903CCCC")).toBe(
      "https://sepolia.basescan.org/token/0xc8a0665aea360caebe6e8d18b7d7c9967903cccc",
    );
  });
  it("returns null for anything but an address", () => {
    expect(basescanTokenUrl(TX)).toBeNull();
    expect(basescanTokenUrl("0x123")).toBeNull();
    expect(basescanTokenUrl(undefined)).toBeNull();
  });
});

describe("t4agTagUrl", () => {
  it("builds the t4.ag tag page, encoding the machine name", () => {
    expect(t4agTagUrl("bitcoin")).toBe("https://sepolia.t4.ag/tag/bitcoin");
    expect(t4agTagUrl("Âmnhạc")).toBe("https://sepolia.t4.ag/tag/%C3%82mnh%E1%BA%A1c");
    expect(t4agTagUrl("a/b")).toBe("https://sepolia.t4.ag/tag/a%2Fb");
  });
  it("returns null without a name", () => {
    expect(t4agTagUrl("")).toBeNull();
    expect(t4agTagUrl(null)).toBeNull();
  });
});

describe("Tagscan links", () => {
  it("defaults the base when ETSCAN_URL is unset or blank", () => {
    expect(etscanBase({})).toBe(DEFAULT_ETSCAN_URL);
    expect(etscanBase({ ETSCAN_URL: "  " })).toBe(DEFAULT_ETSCAN_URL);
  });
  it("uses ETSCAN_URL without a trailing slash", () => {
    expect(etscanBase({ ETSCAN_URL: "https://scan.ets.xyz/" })).toBe("https://scan.ets.xyz");
  });
  it("rejects a malformed ETSCAN_URL", () => {
    expect(() => etscanBase({ ETSCAN_URL: "not a url" })).toThrow(/ETSCAN_URL/);
    expect(() => etscanBase({ ETSCAN_URL: "ftp://x.example" })).toThrow(/ETSCAN_URL/);
  });
  it("builds record and tag routes", () => {
    expect(etscanRecordUrl("6941", "https://sepolia.scan.ets.xyz")).toBe("https://sepolia.scan.ets.xyz/records/6941");
    expect(etscanTagUrl("16", "https://sepolia.scan.ets.xyz")).toBe("https://sepolia.scan.ets.xyz/tags/16");
  });
  it("returns null for an odd record or tag id instead of throwing", () => {
    const base = "https://sepolia.scan.ets.xyz";
    for (const bad of ["", "abc", "1/2", "../x", "0x10", null, undefined]) {
      expect(etscanRecordUrl(bad, base)).toBeNull();
      expect(etscanTagUrl(bad, base)).toBeNull();
    }
  });
  it("builds the user route, lowercased, and rejects a non-address", () => {
    const base = "https://sepolia.scan.ets.xyz";
    expect(etscanUserUrl("0xC77D66286D8832112225DE79717FBAAC4727A901", base)).toBe(
      `${base}/users/0xc77d66286d8832112225de79717fbaac4727a901`,
    );
    for (const bad of ["", "0x123", "0xc77d66286d8832112225de79717fbaac4727a901/x", null, undefined]) {
      expect(etscanUserUrl(bad, base)).toBeNull();
      expect(etscanChannelUrl(bad, base)).toBeNull();
    }
  });
  it("builds the channel route, lowercased", () => {
    const base = "https://sepolia.scan.ets.xyz";
    expect(etscanChannelUrl("0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322", base)).toBe(
      `${base}/channels/0xfbe66d895ce170f96ab0eb859d374f0b2eaac322`,
    );
  });
  it("uses the default base when none is passed", () => {
    const prev = process.env.ETSCAN_URL;
    delete process.env.ETSCAN_URL;
    try {
      expect(etscanTagUrl("16")).toBe(`${DEFAULT_ETSCAN_URL}/tags/16`);
    } finally {
      if (prev !== undefined) process.env.ETSCAN_URL = prev;
    }
  });
});
