import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const castsDir = path.resolve(__dirname, "..");

// No vi.mock here: vitest resolves "server-only" with the default condition,
// which is the file that throws. Next resolves it the same way in client
// bundles, so a client import of these modules fails the build; server
// components resolve the "react-server" condition, an empty file.
describe("server-only guard", () => {
  it.each(["@/lib/casts", "@/lib/casts/neynar", "@/lib/casts/cache"])(
    "%s imports server-only",
    async (path) => {
      await expect(import(path)).rejects.toThrow(/cannot be imported from a Client Component/);
    },
  );

  // Import errors are cached per module graph, so also check each file's
  // own first statement: every module that touches NEYNAR_API_KEY or KV_*.
  it.each(["index.ts", "neynar.ts", "cache.ts"])("%s starts with import \"server-only\"", (file) => {
    const source = readFileSync(path.join(castsDir, file), "utf8");
    expect(source.startsWith('import "server-only";\n')).toBe(true);
  });

  it("types and normalize stay importable from client code", async () => {
    await expect(import("@/lib/casts/normalize")).resolves.toBeDefined();
    await expect(import("@/lib/casts/types")).resolves.toBeDefined();
  });
});
