import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { type Transport, createPublicClient, fallback, http } from "viem";
import { baseSepolia } from "viem/chains";
import { afterEach, describe, expect, it } from "vitest";
import { RPC_UNAUTHORIZED, classifyError, rpcAuthStatus } from "../errors.js";

// A rejected RPC key, as the real transports report it. The hand-built errors
// in errors.test.ts missed the shape Alchemy produces (2026-12-15 outage), so
// these go through viem's http and fallback transports against a local server.

const FAKE_KEY = "testAlchemyKey_0123456789abcdefXYZ";
const abi = [
  {
    type: "function",
    name: "policyRevision",
    stateMutability: "view",
    inputs: [{ name: "_channel", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

let server: Server | undefined;

afterEach(async () => {
  const closing = server;
  server = undefined;
  if (closing) await new Promise<void>((resolve) => closing.close(() => resolve()));
});

/** A server that answers every request with this status and body. Returns its URL, with a key segment. */
async function rpcServer(status: number, body: string, contentType = "application/json"): Promise<string> {
  const started = createServer((_req, res) => {
    res.writeHead(status, { "content-type": contentType });
    res.end(body);
  });
  server = started;
  await new Promise<void>((resolve) => started.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(started.address() as AddressInfo).port}/v2/${FAKE_KEY}`;
}

/** The error a contract read throws through this transport. */
async function readError(transport: Transport): Promise<unknown> {
  const client = createPublicClient({ chain: baseSepolia, transport });
  try {
    await client.readContract({
      address: "0xAC23A4a7340cEe9e30E6B05023097B0FFEbCaAe9",
      abi,
      functionName: "policyRevision",
      args: ["0xfbE66D895cE170f96AB0EB859D374F0B2EaAC322"],
    });
  } catch (error) {
    return error;
  }
  throw new Error("the read did not fail");
}

const ALCHEMY_401 = JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "Must be authenticated!" } });
const EXPECTED = { kind: "pause", name: RPC_UNAUTHORIZED, message: "RPC key rejected (HTTP 401); redeploy to restage secrets" };

describe("a rejected RPC key through the real transports", () => {
  it("names Alchemy's 401 with a JSON-RPC error body (http transport)", async () => {
    const error = await readError(http(await rpcServer(401, ALCHEMY_401), { retryCount: 0 }));
    expect((error as Error).message).toContain("JSON is not a valid request object.");
    expect(rpcAuthStatus(error)).toBe(401);
    expect(classifyError(error)).toEqual(EXPECTED);
  });

  it("names it through the fallback transport the processor uses", async () => {
    const error = await readError(fallback([http(await rpcServer(401, ALCHEMY_401), { retryCount: 0 })]));
    expect(classifyError(error)).toEqual(EXPECTED);
    expect(JSON.stringify(classifyError(error))).not.toContain(FAKE_KEY);
  });

  it("names a 401 or 403 with a body that is not a JSON-RPC error", async () => {
    const plain = await readError(http(await rpcServer(401, "Unauthorized", "text/plain"), { retryCount: 0 }));
    expect(rpcAuthStatus(plain)).toBe(401);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const forbidden = await readError(http(await rpcServer(403, JSON.stringify({ message: "forbidden" })), { retryCount: 0 }));
    expect(classifyError(forbidden)).toMatchObject({ kind: "pause", name: RPC_UNAUTHORIZED });
    expect(classifyError(forbidden).message).toContain("HTTP 403");
  });

  it("leaves a rate limit and a server error transient", async () => {
    const limited = await readError(
      http(await rpcServer(429, JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 429, message: "slow down" } })), { retryCount: 0 }),
    );
    expect(rpcAuthStatus(limited)).toBeNull();
    expect(classifyError(limited).kind).toBe("transient");
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    const down = await readError(http(await rpcServer(503, "down", "text/plain"), { retryCount: 0 }));
    expect(classifyError(down).kind).toBe("transient");
  });
});
