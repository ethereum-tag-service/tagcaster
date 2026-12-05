import { Writable } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loggerOptions } from "../logger.js";
import { redactDeep, redactSecrets } from "../redact.js";

// Made-up values; no real key has this shape.
const FAKE_ALCHEMY_KEY = "testAlchemyKey_0123456789abcdefXYZ";
const FAKE_NEYNAR_KEY = "TEST-NEYNAR-KEY-0000-1111-2222";
const VIEM_ERROR = [
  "HTTP request failed.",
  "",
  "Status: 401",
  `URL: https://base-sepolia.g.alchemy.com/v2/${FAKE_ALCHEMY_KEY}`,
  'Request body: {"method":"eth_call"}',
  "Details: Must be authenticated!",
].join("\n");

const SECRET_VARS = ["ALCHEMY_API_KEY", "NEYNAR_API_KEY", "TAGCASTER_SIGNER_KEY", "TAGCASTER_SUBMITTER_KEY", "TOPUP_FUNDER_KEY"];
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(SECRET_VARS.map((name) => [name, process.env[name]]));
  for (const name of SECRET_VARS) delete process.env[name];
});

afterEach(() => {
  for (const name of SECRET_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe("redactSecrets", () => {
  it("removes the key from an Alchemy URL without any env var set", () => {
    const out = redactSecrets(VIEM_ERROR);
    expect(out).not.toContain(FAKE_ALCHEMY_KEY);
    expect(out).toContain("URL: https://base-sepolia.g.alchemy.com/v2/[redacted]");
    expect(out).toContain("Details: Must be authenticated!");
  });

  it("handles websocket URLs and several URLs in one string", () => {
    const out = redactSecrets(
      `wss://base-sepolia.g.alchemy.com/v2/${FAKE_ALCHEMY_KEY} then https://eth-mainnet.alchemyapi.io/v2/${FAKE_ALCHEMY_KEY}?x=1`,
    );
    expect(out).toBe("wss://base-sepolia.g.alchemy.com/v2/[redacted] then https://eth-mainnet.alchemyapi.io/v2/[redacted]?x=1");
  });

  it("removes secret env values wherever they appear", () => {
    process.env.NEYNAR_API_KEY = FAKE_NEYNAR_KEY;
    process.env.TAGCASTER_SIGNER_KEY = `0x${"ab".repeat(32)}`;
    const out = redactSecrets(`key=${FAKE_NEYNAR_KEY} pk=${"ab".repeat(32)} pk0x=0x${"ab".repeat(32)}`);
    expect(out).toBe("key=[redacted] pk=[redacted] pk0x=0x[redacted]");
  });

  it("ignores short env values and leaves other text alone", () => {
    process.env.NEYNAR_API_KEY = "short";
    const text = "a short message about https://sepolia.base.org and 0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322";
    expect(redactSecrets(text)).toBe(text);
  });
});

describe("redactDeep", () => {
  it("returns the same object when nothing needs redacting", () => {
    const object = { a: "plain", b: [1, "two"], c: { d: null } };
    expect(redactDeep(object)).toBe(object);
  });

  it("redacts nested strings and Error messages", () => {
    const out = redactDeep({ error: VIEM_ERROR, nested: { list: [VIEM_ERROR] }, err: new Error(VIEM_ERROR), n: 5n });
    expect(JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(FAKE_ALCHEMY_KEY);
    expect((out.err as unknown as { message: string }).message).toContain("/v2/[redacted]");
    expect(out.n).toBe(5n);
  });
});

describe("logger", () => {
  function capture() {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const log = pino({ ...loggerOptions, level: "info", transport: undefined }, stream);
    return { log, lines };
  }

  it("never writes the key: object fields, message, format arguments, child loggers", () => {
    const { log, lines } = capture();
    log.error({ error: VIEM_ERROR, backoffMs: 5000 }, "Submitter cycle failed; retrying after backoff");
    log.warn(`failed: ${VIEM_ERROR}`);
    log.info("call to %s failed", `https://base-sepolia.g.alchemy.com/v2/${FAKE_ALCHEMY_KEY}`);
    log.child({ component: "X" }).error({ err: new Error(VIEM_ERROR) }, "boom");

    const output = lines.join("");
    expect(lines).toHaveLength(4);
    expect(output).not.toContain(FAKE_ALCHEMY_KEY);
    expect(output).toContain("/v2/[redacted]");
    expect(JSON.parse(lines[0])).toMatchObject({ level: "error", backoffMs: 5000, msg: "Submitter cycle failed; retrying after backoff" });
  });
});
