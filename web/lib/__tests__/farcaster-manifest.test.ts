import { readFileSync } from "node:fs";
import { join } from "node:path";
import { domainManifestSchema, domainMiniAppConfigSchema } from "@farcaster/miniapp-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accountAssociation,
  APP_ICON_PATH,
  farcasterManifest,
  MANIFEST_CACHE_CONTROL,
  neynarWebhookUrl,
  SPLASH_IMAGE_PATH,
} from "@/lib/farcaster-manifest";

const ASSOCIATION_ENV = {
  FARCASTER_ACCOUNT_ASSOCIATION_HEADER: "eyJoZWFkZXIiOnRydWV9",
  FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD: "eyJkb21haW4iOiJleGFtcGxlLmNvbSJ9",
  FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE: "MHhzaWduYXR1cmU",
};
const CLIENT_ID = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
const FULL_ENV = { ...ASSOCIATION_ENV, NEYNAR_CLIENT_ID: CLIENT_ID };

describe("farcasterManifest", () => {
  it("passes the miniapp-core manifest schema when the association is set", () => {
    const result = domainManifestSchema.safeParse(farcasterManifest(FULL_ENV, "https://tagcaster.app"));
    expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
  });

  it("passes the miniapp config schema on any https origin, association or not", () => {
    for (const site of ["https://tagcaster.app", "https://tagcaster-git-x.vercel.app"]) {
      const result = domainMiniAppConfigSchema.safeParse(farcasterManifest({}, site).miniapp);
      expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
    }
  });

  it("builds every URL on the serving origin; homeUrl is the slim home", () => {
    const { miniapp } = farcasterManifest(FULL_ENV, "https://dev.example.org");
    expect(miniapp.homeUrl).toBe("https://dev.example.org/mini");
    expect(miniapp.iconUrl).toBe("https://dev.example.org/app-icon.png");
    expect(miniapp.splashImageUrl).toBe("https://dev.example.org/splash.png");
    expect(miniapp.heroImageUrl).toBe("https://dev.example.org/og");
    expect(miniapp.ogImageUrl).toBe("https://dev.example.org/og");
    expect(JSON.stringify(farcasterManifest(FULL_ENV, "https://dev.example.org"))).not.toContain("tagcaster.app");
  });

  it("asks hosts not to index any origin but production", () => {
    expect(farcasterManifest({}, "https://tagcaster.app").miniapp.noindex).toBe(false);
    expect(farcasterManifest({}, "https://dev.tagcaster.app").miniapp.noindex).toBe(true);
  });

  it("names the dev app (any origin but production) Tagcaster Dev", () => {
    expect(farcasterManifest({}, "https://tagcaster.app").miniapp.name).toBe("Tagcaster");
    const dev = farcasterManifest(FULL_ENV, "https://dev.tagcaster.app");
    expect(dev.miniapp.name).toBe("Tagcaster Dev");
    expect(dev.miniapp.homeUrl).toBe("https://dev.tagcaster.app/mini");
    expect(domainManifestSchema.safeParse(dev).success).toBe(true);
  });

  it("includes the association only when all three parts are set", () => {
    expect(farcasterManifest(ASSOCIATION_ENV, "https://tagcaster.app").accountAssociation).toEqual({
      header: ASSOCIATION_ENV.FARCASTER_ACCOUNT_ASSOCIATION_HEADER,
      payload: ASSOCIATION_ENV.FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD,
      signature: ASSOCIATION_ENV.FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE,
    });
    expect("accountAssociation" in farcasterManifest({}, "https://tagcaster.app")).toBe(false);
    expect(
      accountAssociation({ ...ASSOCIATION_ENV, FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE: "  " }),
    ).toBeUndefined();
  });

  it("points webhookUrl at Neynar's event endpoint for the client id, and leaves it out without one", () => {
    expect(farcasterManifest(FULL_ENV, "https://tagcaster.app").miniapp.webhookUrl).toBe(
      `https://api.neynar.com/f/app/${CLIENT_ID}/event`,
    );
    expect("webhookUrl" in farcasterManifest({}, "https://tagcaster.app").miniapp).toBe(false);
    expect(neynarWebhookUrl(" ")).toBeUndefined();
  });
});

describe("GET /.well-known/farcaster.json", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("serves JSON with a short cache", async () => {
    for (const [key, value] of Object.entries(FULL_ENV)) vi.stubEnv(key, value);
    const { GET } = await import("@/app/.well-known/farcaster.json/route");
    const res = GET();
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.headers.get("cache-control")).toBe(MANIFEST_CACHE_CONTROL);
    const body = await res.json();
    expect(body.accountAssociation.header).toBe(ASSOCIATION_ENV.FARCASTER_ACCOUNT_ASSOCIATION_HEADER);
    expect(body.miniapp.webhookUrl).toBe(`https://api.neynar.com/f/app/${CLIENT_ID}/event`);
  });
});

/** Width, height, colour type and whether a tRNS chunk exists, from the PNG's chunks. */
function pngInfo(file: string) {
  const buf = readFileSync(join(__dirname, "..", "..", "public", file));
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  let transparencyChunk = false;
  for (let at = 8; at < buf.length; ) {
    const length = buf.readUInt32BE(at);
    if (buf.toString("ascii", at + 4, at + 8) === "tRNS") transparencyChunk = true;
    at += 12 + length;
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), colorType: buf[25], transparencyChunk };
}

describe("app images", () => {
  // PNG colour type 2 is truecolour RGB: no alpha channel. Types 4 and 6 carry alpha; tRNS adds transparency.
  it("icon is a 1024x1024 PNG with no transparency", () => {
    expect(pngInfo(APP_ICON_PATH.slice(1))).toEqual({ width: 1024, height: 1024, colorType: 2, transparencyChunk: false });
  });

  it("splash image is a 200x200 PNG with no transparency", () => {
    expect(pngInfo(SPLASH_IMAGE_PATH.slice(1))).toEqual({ width: 200, height: 200, colorType: 2, transparencyChunk: false });
  });
});
