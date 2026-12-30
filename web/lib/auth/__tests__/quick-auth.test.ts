import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@farcaster/quick-auth";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { bearerToken, verifyFarcasterAuth } from "@/lib/auth";

// The real @farcaster/quick-auth client, pointed at a JWKS served on loopback from a throwaway key. No request
// leaves the machine.

const KID = "test-key";
const DOMAIN = "tagcaster.app";
const FID = 12345;

const issuerKeys = generateKeyPairSync("ed25519");
const forgerKeys = generateKeyPairSync("ed25519");

let server: Server;
let origin: string;
let client: ReturnType<typeof createClient>;

beforeAll(async () => {
  const jwk = { ...issuerKeys.publicKey.export({ format: "jwk" }), kid: KID, alg: "EdDSA", use: "sig" };
  server = createServer((req, res) => {
    if (req.url === "/.well-known/jwks.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [jwk] }));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  client = createClient({ origin });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function jwt(
  claims: Record<string, unknown>,
  { key = issuerKeys.privateKey, header = {} }: { key?: KeyObject; header?: Record<string, unknown> } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const body = { iss: origin, aud: DOMAIN, sub: FID, iat: now, exp: now + 3600, ...claims };
  const signingInput = `${b64url({ alg: "EdDSA", typ: "JWT", kid: KID, ...header })}.${b64url(body)}`;
  return `${signingInput}.${sign(null, Buffer.from(signingInput), key).toString("base64url")}`;
}

function request(token: string | null, headers: Record<string, string> = {}, url = "https://tagcaster.app/api/me") {
  const all = new Headers(headers);
  if (token !== null) all.set("authorization", `Bearer ${token}`);
  return new Request(url, { headers: all });
}

const verify = (req: Request, domains: readonly string[] = [DOMAIN]) => verifyFarcasterAuth(req, { domains, client });

describe("verifyFarcasterAuth", () => {
  it("returns the token's sub as the Farcaster ID", async () => {
    await expect(verify(request(jwt({})))).resolves.toEqual({ ok: true, fid: FID, issuedAt: expect.any(Number) });
  });

  it("returns the verified iat as issuedAt (tagcaster-88r.52), and none when the token has no iat", async () => {
    const iat = Math.floor(Date.now() / 1000) - 42;
    await expect(verify(request(jwt({ iat })))).resolves.toEqual({ ok: true, fid: FID, issuedAt: iat });
    await expect(verify(request(jwt({ iat: undefined })))).resolves.toEqual({ ok: true, fid: FID });
  });

  it("accepts any configured domain", async () => {
    const token = jwt({ aud: "preview.tagcaster.app" });
    await expect(verify(request(token), [DOMAIN, "preview.tagcaster.app"])).resolves.toEqual({
      ok: true,
      fid: FID,
      issuedAt: expect.any(Number),
    });
  });

  describe("refuses", () => {
    it.each([
      ["no Authorization header", request(null)],
      ["an empty bearer", new Request("https://tagcaster.app/", { headers: { authorization: "Bearer " } })],
      ["another scheme", new Request("https://tagcaster.app/", { headers: { authorization: `Basic ${jwt({})}` } })],
    ])("%s as missing", async (_label, req) => {
      await expect(verify(req)).resolves.toEqual({ ok: false, reason: "missing", status: 401 });
    });

    it.each([
      ["not a JWT", "not-a-token"],
      ["two segments", "abc.def"],
      ["a payload that is not JSON", `${b64url({ alg: "EdDSA" })}.${Buffer.from("nope").toString("base64url")}.sig`],
      ["bad characters", "abc.d$f.ghi"],
      ["an oversized token", `${"a".repeat(4000)}.${"b".repeat(100)}.c`],
    ])("%s as malformed", async (_label, token) => {
      await expect(verify(request(token))).resolves.toEqual({ ok: false, reason: "malformed", status: 401 });
    });

    it("an expired token", async () => {
      const token = jwt({ exp: Math.floor(Date.now() / 1000) - 1 });
      await expect(verify(request(token))).resolves.toEqual({ ok: false, reason: "expired", status: 401 });
    });

    it("a forged signature (another key, same kid)", async () => {
      const token = jwt({}, { key: forgerKeys.privateKey });
      await expect(verify(request(token))).resolves.toEqual({ ok: false, reason: "invalid", status: 401 });
    });

    it("a valid signature over altered claims", async () => {
      const [header, , signature] = jwt({}).split(".");
      const now = Math.floor(Date.now() / 1000);
      const altered = b64url({ iss: origin, aud: DOMAIN, sub: 1, iat: now, exp: now + 3600 });
      await expect(verify(request(`${header}.${altered}.${signature}`))).resolves.toMatchObject({ reason: "invalid" });
    });

    it("a key id the JWKS does not have", async () => {
      const token = jwt({}, { key: forgerKeys.privateKey, header: { kid: "other" } });
      await expect(verify(request(token))).resolves.toMatchObject({ reason: "invalid", status: 401 });
    });

    it('alg "none"', async () => {
      const token = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({ iss: origin, aud: DOMAIN, sub: FID, exp: 9e9 })}.x`;
      await expect(verify(request(token))).resolves.toMatchObject({ reason: "invalid", status: 401 });
    });

    it("another issuer", async () => {
      const token = jwt({ iss: "https://auth.example" });
      await expect(verify(request(token))).resolves.toMatchObject({ reason: "invalid" });
    });

    it.each([
      ["missing", undefined],
      ["a string", "12345"],
      ["zero", 0],
      ["a fraction", 1.5],
    ])("a sub that is %s", async (_label, sub) => {
      await expect(verify(request(jwt({ sub })))).resolves.toMatchObject({ reason: "invalid" });
    });

    it("a token without exp", async () => {
      await expect(verify(request(jwt({ exp: undefined })))).resolves.toMatchObject({ reason: "invalid" });
    });

    it.each([
      ["another domain", "evil.example"],
      ["a subdomain of the allowed one", "evil.tagcaster.app"],
      ["the allowed domain with a port", "tagcaster.app:443"],
      ["an array of audiences", ["tagcaster.app", "evil.example"]],
      ["no audience", undefined],
    ])("%s as wrong_audience, before any key fetch", async (_label, aud) => {
      const spy = { verifyJwt: vi.fn(client.verifyJwt) };
      await expect(verifyFarcasterAuth(request(jwt({ aud })), { domains: [DOMAIN], client: spy })).resolves.toEqual({
        ok: false,
        reason: "wrong_audience",
        status: 401,
      });
      expect(spy.verifyJwt).not.toHaveBeenCalled();
    });

    it("every token when no domain is configured, as unavailable", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(verify(request(jwt({})), [])).resolves.toEqual({ ok: false, reason: "unavailable", status: 503 });
    });

    it("as unavailable (503) when the Quick Auth keys cannot be fetched", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const down = createClient({ origin: "http://127.0.0.1:1" });
      const token = jwt({ iss: "http://127.0.0.1:1" });
      await expect(verifyFarcasterAuth(request(token), { domains: [DOMAIN], client: down })).resolves.toEqual({
        ok: false,
        reason: "unavailable",
        status: 503,
      });
      expect(errors).toHaveBeenCalled();
    });
  });

  describe("spoofed Host", () => {
    const spoofed = {
      host: "evil.example",
      "x-forwarded-host": "evil.example",
      forwarded: "host=evil.example",
      origin: "https://evil.example",
    };

    it("does not widen the allowed domains", async () => {
      const token = jwt({ aud: "evil.example" });
      const req = request(token, spoofed, "https://evil.example/api/me");
      expect(req.headers.get("host")).toBe("evil.example");
      expect(req.headers.get("x-forwarded-host")).toBe("evil.example");
      await expect(verify(req)).resolves.toMatchObject({
        ok: false,
        reason: "wrong_audience",
      });
    });

    it("does not narrow them either: a token for a configured domain passes on any Host", async () => {
      await expect(verify(request(jwt({}), spoofed, "https://evil.example/api/me"))).resolves.toMatchObject({
        ok: true,
        fid: FID,
      });
    });

    it("with the default domains, taken from TAGCASTER_SITE_URL and TAGCASTER_AUTH_DOMAINS only", async () => {
      vi.stubEnv("TAGCASTER_SITE_URL", "https://dev.tagcaster.app");
      vi.stubEnv("TAGCASTER_AUTH_DOMAINS", "preview.tagcaster.app");
      vi.resetModules();
      try {
        const { verifyFarcasterAuth: fresh } = await import("@/lib/auth");
        const at = (aud: string) => fresh(request(jwt({ aud }), spoofed, "https://evil.example/api/me"), { client });
        await expect(at("evil.example")).resolves.toMatchObject({ reason: "wrong_audience" });
        await expect(at("tagcaster.app")).resolves.toMatchObject({ reason: "wrong_audience" });
        await expect(at("dev.tagcaster.app")).resolves.toMatchObject({ ok: true, fid: FID });
        await expect(at("preview.tagcaster.app")).resolves.toMatchObject({ ok: true, fid: FID });
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    });
  });

  it("never logs the token", async () => {
    const calls: unknown[][] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void calls.push(args));
    }
    const tokens = [
      jwt({}),
      jwt({}, { key: forgerKeys.privateKey }),
      jwt({ aud: "evil.example" }),
      jwt({ exp: 1 }),
      jwt({ iss: "http://127.0.0.1:1" }),
    ];
    for (const token of tokens) {
      const result = await verify(request(token));
      expect(JSON.stringify(result)).not.toContain(token);
    }
    await verifyFarcasterAuth(request(tokens[4]), { domains: [DOMAIN], client: createClient({ origin: "http://127.0.0.1:1" }) });
    const logged = JSON.stringify(calls.map((args) => args.map(String)));
    for (const token of tokens) {
      for (const part of token.split(".")) expect(logged).not.toContain(part);
    }
  });
});

describe("bearerToken", () => {
  it.each([
    ["Bearer abc", "abc"],
    ["bearer abc", "abc"],
    ["Bearer   abc  ", "abc"],
    ["Bearer", null],
    ["Bearer a b", null],
    ["Token abc", null],
    ["", null],
    [null, null],
  ])("%j → %j", (header, token) => {
    expect(bearerToken(header)).toBe(token);
  });
});
