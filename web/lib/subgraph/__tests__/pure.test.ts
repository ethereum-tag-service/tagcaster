import { describe, expect, it, vi } from "vitest";
import { readSubgraphConfig } from "@/lib/subgraph/config";

vi.mock("server-only", () => ({}));
import { decodeCursor, encodeCursor } from "@/lib/subgraph/cursor";
import { endpointLabel, redact, SubgraphError } from "@/lib/subgraph/errors";
import { feedVariables, feedWhere, foldAsciiCase, PAGE_SIZE, windowVariables } from "@/lib/subgraph/queries";
import { parseCastHash } from "@/lib/subgraph/target";

const CHANNEL_MIXED = "0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322";
const CHANNEL = CHANNEL_MIXED.toLowerCase();

describe("parseCastHash", () => {
  it("extracts the cast hash from a Tagcaster target URI, lowercased", () => {
    expect(parseCastHash("https://warpcast.com/~/conversations/0xA90336e7c1a4e7dd475e1580eedcfb981f5865d1")).toBe(
      "0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1",
    );
  });
  it.each([
    "https://farcaster.xyz/~/conversations/0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1",
    "https://warpcast.com/~/conversations/0xa90336e7",
    "https://warpcast.com/~/conversations/0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1/extra",
    "http://warpcast.com/~/conversations/0xa90336e7c1a4e7dd475e1580eedcfb981f5865d1",
    "https://warpcast.com/~/conversations/0xg90336e7c1a4e7dd475e1580eedcfb981f5865d1",
    "",
    "not a url",
  ])("returns null for %j", (uri) => {
    expect(parseCastHash(uri)).toBeNull();
  });
  it("returns null for non-strings", () => {
    expect(parseCastHash(undefined)).toBeNull();
    expect(parseCastHash(null)).toBeNull();
    expect(parseCastHash(42)).toBeNull();
  });
});

describe("cursor", () => {
  const c = { timestamp: "1795881723", id: "41303565494950714269139918148215113094831996593114631482953494152196758352464" };

  it("round-trips", () => {
    const encoded = encodeCursor(c);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual(c);
  });
  it("is opaque (no raw timestamp in the string)", () => {
    expect(encodeCursor(c)).not.toContain(c.timestamp);
  });
  it.each([
    "",
    "!!!",
    "abc=",
    Buffer.from("1795881723").toString("base64url"), // no id
    Buffer.from(".123").toString("base64url"), // no timestamp
    Buffer.from("-1.123").toString("base64url"),
    Buffer.from("0123.5").toString("base64url"), // leading zero
    Buffer.from("1795881723.").toString("base64url"),
    Buffer.from("1795881723.12 3").toString("base64url"),
    Buffer.from('1795881723.1"}').toString("base64url"),
    "x".repeat(300),
  ])("rejects %j", (bad) => {
    expect(decodeCursor(bad)).toBeNull();
  });
  it("rejects non-canonical base64url", () => {
    const encoded = encodeCursor({ timestamp: "1", id: "2" }); // "MS4y"
    expect(decodeCursor(encoded + "=")).toBeNull();
  });
  it("refuses to encode an invalid cursor", () => {
    expect(() => encodeCursor({ timestamp: "abc", id: "1" })).toThrow();
  });
});

describe("feed variables", () => {
  it("filters the newest page to the channel, lowercased, asking for one extra row", () => {
    expect(feedVariables(CHANNEL_MIXED, { kind: "channel" }, null)).toEqual({
      where: { channel: CHANNEL },
      first: PAGE_SIZE + 1,
    });
  });
  it("filters by tag machine name, lowercased", () => {
    expect(feedWhere(CHANNEL_MIXED, { kind: "tag", machineName: "FarCaster" }, null)).toEqual({
      channel: CHANNEL,
      tags_: { machineName: "farcaster" },
    });
  });
  it("folds ASCII case only in the tag filter", () => {
    expect(feedWhere(CHANNEL, { kind: "tag", machineName: "ÂmnHạc" }, null)).toEqual({
      channel: CHANNEL,
      tags_: { machineName: "Âmnhạc" },
    });
    expect(foldAsciiCase("Farcaster")).toBe("farcaster");
    expect(foldAsciiCase("ÂMNHẠC")).toBe("ÂmnhẠc");
  });
  it("filters by tagger, lowercased", () => {
    expect(feedWhere(CHANNEL, { kind: "tagger", address: "0x40D016577A4310B2F018C5E39B13AC9D2893EEC0" }, null)).toEqual({
      channel: CHANNEL,
      tagger: "0x40d016577a4310b2f018c5e39b13ac9d2893eec0",
    });
  });
  it("filters by many tags with tags_.machineName_in, ASCII case folded", () => {
    expect(feedWhere(CHANNEL, { kind: "tags", machineNames: ["Base", "Âmnhạc"] }, null)).toEqual({
      channel: CHANNEL,
      tags_: { machineName_in: ["base", "Âmnhạc"] },
    });
  });
  it("wraps a cursor page in and/or with the timestamp + id tie-break", () => {
    const where = feedWhere(CHANNEL, { kind: "tag", machineName: "base" }, { timestamp: "100", id: "77" });
    expect(where).toEqual({
      and: [
        { channel: CHANNEL, tags_: { machineName: "base" } },
        { or: [{ timestamp_lt: "100" }, { timestamp: "100", id_lt: "77" }] },
      ],
    });
  });
  it("window variables lowercase the channel", () => {
    expect(windowVariables(CHANNEL_MIXED)).toEqual({ channel: CHANNEL, channelRef: CHANNEL, first: 1000 });
  });
});

describe("config", () => {
  const good = { SUBGRAPH_URL: "https://example.test/q", TAGCASTER_CHANNEL_ADDRESS: CHANNEL_MIXED };

  const GATEWAY = "https://gateway.thegraph.com/api/deployments/id/QmVzYYJzDsEt9oBTLirapZrkYX5HY6SZZNtQ2xP5wik5UF";
  const gateway = { ...good, SUBGRAPH_URL: GATEWAY, SUBGRAPH_API_KEY: " secret-key-abc " };

  it("reads and lowercases the channel", () => {
    expect(readSubgraphConfig(good)).toEqual({ url: "https://example.test/q", apiKey: null, channel: CHANNEL });
  });
  it("reads the API key, trimmed, for the gateway", () => {
    expect(readSubgraphConfig(gateway)).toEqual({ url: GATEWAY, apiKey: "secret-key-abc", channel: CHANNEL });
  });
  it.each([
    "https://api.studio.thegraph.com/query/87165/ets-base-sepolia-staging/v0.1.2",
    "https://example.test/q",
    "https://gateway.thegraph.com.evil.test/api/deployments/id/x",
    "https://evil.test/gateway.thegraph.com/api",
  ])("ignores SUBGRAPH_API_KEY for a non-gateway URL: %s", (url) => {
    expect(readSubgraphConfig({ ...gateway, SUBGRAPH_URL: url }).apiKey).toBeNull();
  });
  it("matches the gateway host case-insensitively (URL parsing lowercases it)", () => {
    const url = "https://GATEWAY.thegraph.com/api/deployments/id/x";
    expect(readSubgraphConfig({ ...gateway, SUBGRAPH_URL: url }).apiKey).toBe("secret-key-abc");
  });
  it.each([
    [{ TAGCASTER_CHANNEL_ADDRESS: CHANNEL }, /SUBGRAPH_URL is not set/],
    [{ ...good, SUBGRAPH_URL: "nope" }, /SUBGRAPH_URL is not a valid URL/],
    [{ ...good, SUBGRAPH_URL: "file:///etc/passwd" }, /http\(s\)/],
    [{ ...gateway, SUBGRAPH_API_KEY: undefined }, /SUBGRAPH_API_KEY is not set/],
    [{ ...gateway, SUBGRAPH_API_KEY: "  " }, /SUBGRAPH_API_KEY is not set/],
    [{ ...gateway, SUBGRAPH_URL: GATEWAY.replace("https:", "http:") }, /must be https on the default port/],
    [{ ...gateway, SUBGRAPH_URL: GATEWAY.replace(".com/", ".com:8443/") }, /must be https on the default port/],
    [
      { ...gateway, SUBGRAPH_URL: "https://gateway.thegraph.com/api/0123456789abcdef0123456789abcdef/subgraphs/id/x" },
      /must not carry an API key/,
    ],
    [{ ...gateway, SUBGRAPH_URL: "https://user:pw@gateway.thegraph.com/api/deployments/id/x" }, /must not carry/],
    [
      {
        ...good,
        SUBGRAPH_URL: "https://gateway-arbitrum.network.thegraph.com/api/0123456789abcdef0123456789abcdef/subgraphs/id/x",
      },
      /must not carry an API key; set SUBGRAPH_API_KEY instead/,
    ],
    [{ ...good, SUBGRAPH_URL: "https://user:pw@example.test/q" }, /must not carry an API key/],
    [{ ...good, SUBGRAPH_URL: "https://token@api.studio.thegraph.com/query/1/x/v1" }, /must not carry an API key/],
    [{ SUBGRAPH_URL: good.SUBGRAPH_URL }, /TAGCASTER_CHANNEL_ADDRESS is not set/],
    [{ ...good, TAGCASTER_CHANNEL_ADDRESS: "0x1234" }, /TAGCASTER_CHANNEL_ADDRESS is not/],
  ])("fails clearly: %j", (env, re) => {
    try {
      readSubgraphConfig(env);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(SubgraphError);
      expect((err as SubgraphError).code).toBe("config");
      expect((err as Error).message).toMatch(re);
    }
  });
  it("never echoes the URL value in config errors", () => {
    try {
      readSubgraphConfig({ ...good, SUBGRAPH_URL: "secret-key-abc" });
    } catch (err) {
      expect((err as Error).message).not.toContain("secret-key-abc");
    }
  });
  it("never echoes the key or a key-bearing URL in config errors", () => {
    const keyed = "https://gateway.thegraph.com/api/0123456789abcdef0123456789abcdef/subgraphs/id/x";
    for (const env of [
      { ...gateway, SUBGRAPH_URL: keyed },
      { ...gateway, SUBGRAPH_URL: GATEWAY.replace("https:", "http:") },
      { ...gateway, TAGCASTER_CHANNEL_ADDRESS: "bad" },
    ]) {
      expect(() => readSubgraphConfig(env)).toThrow(SubgraphError);
      try {
        readSubgraphConfig(env);
      } catch (err) {
        expect((err as Error).message).not.toContain("secret-key-abc");
        expect((err as Error).message).not.toContain("0123456789abcdef");
      }
    }
  });
});

describe("redaction", () => {
  const url = "https://gateway.thegraph.com/api/SECRETKEY123/subgraphs/id/abc";
  it("labels an endpoint by host only", () => {
    expect(endpointLabel(url)).toBe("gateway.thegraph.com");
    expect(endpointLabel("garbage")).toBe("subgraph");
  });
  it("removes the full URL and its path from text", () => {
    const out = redact(`failed at ${url} and /api/SECRETKEY123/subgraphs/id/abc`, url);
    expect(out).not.toContain("SECRETKEY123");
  });
  it("removes a bare API key value anywhere in the text", () => {
    const gw = "https://gateway.thegraph.com/api/deployments/id/Qm1";
    const out = redact(`key K3Y-abc rejected; Bearer K3Y-abc at ${gw}`, gw, "K3Y-abc");
    expect(out).toBe("key <redacted-key> rejected; Bearer <redacted-key> at <subgraph-url>");
  });
  it("leaves text alone when no key is given", () => {
    expect(redact("plain", "https://example.test/q", null)).toBe("plain");
  });
});
