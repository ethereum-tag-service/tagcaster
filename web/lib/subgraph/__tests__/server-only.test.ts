import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const subgraphDir = path.resolve(__dirname, "..");

// No vi.mock here: vitest resolves "server-only" with the default condition,
// the file that throws, as Next does in client bundles.
describe("server-only guard", () => {
  it.each(["@/lib/subgraph", "@/lib/subgraph/client", "@/lib/subgraph/config"])("%s imports server-only", async (p) => {
    await expect(import(p)).rejects.toThrow(/cannot be imported from a Client Component/);
  });

  // Every module that reads SUBGRAPH_URL or TAGCASTER_CHANNEL_ADDRESS.
  it.each(["index.ts", "client.ts", "config.ts"])('%s starts with import "server-only"', (file) => {
    const source = readFileSync(path.join(subgraphDir, file), "utf8");
    expect(source.startsWith('import "server-only";\n')).toBe(true);
  });
});
