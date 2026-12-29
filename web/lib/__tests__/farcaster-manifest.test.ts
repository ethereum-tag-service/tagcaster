import { readFileSync } from "node:fs";
import { join } from "node:path";
import { domainManifestSchema, domainMiniAppConfigSchema } from "@farcaster/miniapp-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  accountAssociation,
  APP_ICON_PATH,
  associationDomain,
  farcasterManifest,
  MANIFEST_CACHE_CONTROL,
  neynarWebhookUrl,
  SPLASH_IMAGE_PATH,
} from "@/lib/farcaster-manifest";
import { SITE_URL } from "@/lib/site-metadata";

/** The payload the signing tool produces for `domain`: base64url JSON. */
const payloadFor = (domain: string) => Buffer.from(JSON.stringify({ domain })).toString("base64url");

/** An association signed for `domain`. */
const associationEnv = (domain: string) => ({
  FARCASTER_ACCOUNT_ASSOCIATION_HEADER: "eyJoZWFkZXIiOnRydWV9",
  FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD: payloadFor(domain),
  FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE: "MHhzaWduYXR1cmU",
});
const ASSOCIATION_ENV = associationEnv("tagcaster.app");
const CLIENT_ID = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
const FULL_ENV = { ...ASSOCIATION_ENV, NEYNAR_CLIENT_ID: CLIENT_ID };
const DEV_ENV = { ...associationEnv("dev.tagcaster.app"), NEYNAR_CLIENT_ID: CLIENT_ID };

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
    const dev = farcasterManifest(DEV_ENV, "https://dev.tagcaster.app");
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
      accountAssociation({ ...ASSOCIATION_ENV, FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE: "  " }, "https://tagcaster.app"),
    ).toBeUndefined();
  });
});

describe("accountAssociation domain check", () => {
  afterEach(() => vi.restoreAllMocks());

  it("decodes the signed domain from the base64url payload", () => {
    expect(associationDomain(payloadFor("dev.tagcaster.app"))).toBe("dev.tagcaster.app");
    expect(associationDomain("eyJkb21haW4iOiJleGFtcGxlLmNvbSJ9")).toBe("example.com");
  });

  it("keeps an association signed for the serving domain, without a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(accountAssociation(ASSOCIATION_ENV, "https://tagcaster.app")?.payload).toBe(
      ASSOCIATION_ENV.FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD,
    );
    expect(farcasterManifest(DEV_ENV, "https://dev.tagcaster.app").accountAssociation?.payload).toBe(
      DEV_ENV.FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD,
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("drops an association signed for another domain, warning with both domains and no secret material", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Production's association copied to the dev deployment.
    const manifest = farcasterManifest(ASSOCIATION_ENV, "https://dev.tagcaster.app");
    expect("accountAssociation" in manifest).toBe(false);
    expect(domainMiniAppConfigSchema.safeParse(manifest.miniapp).success).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls.flat().join(" ");
    expect(message).toContain("tagcaster.app");
    expect(message).toContain("dev.tagcaster.app");
    for (const secret of Object.values(ASSOCIATION_ENV)) expect(message).not.toContain(secret);
  });

  it("drops an association whose payload does not decode to a domain", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const payload of ["!!not-base64!!", payloadFor("").slice(0, 5), Buffer.from("[1]").toString("base64url"), Buffer.from("null").toString("base64url")]) {
      const env = { ...ASSOCIATION_ENV, FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD: payload };
      expect(accountAssociation(env, "https://tagcaster.app")).toBeUndefined();
      const message = warn.mock.calls.at(-1)?.join(" ") ?? "";
      expect(message).toContain("tagcaster.app");
      expect(message).not.toContain(payload);
      expect(message).not.toContain(ASSOCIATION_ENV.FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE);
    }
    expect(warn).toHaveBeenCalledTimes(4);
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
    // Signed for the domain SITE_URL serves in this test run.
    const env = { ...associationEnv(new URL(SITE_URL).hostname), NEYNAR_CLIENT_ID: CLIENT_ID };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const { GET } = await import("@/app/.well-known/farcaster.json/route");
    const res = GET();
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.headers.get("cache-control")).toBe(MANIFEST_CACHE_CONTROL);
    const body = await res.json();
    expect(body.accountAssociation.payload).toBe(env.FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD);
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
