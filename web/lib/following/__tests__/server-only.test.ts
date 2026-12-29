import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// No vi.mock here: vitest resolves "server-only" with the default condition, the file that throws, as Next does in
// client bundles.
describe("server-only guard", () => {
  it("@/lib/following/api imports server-only", async () => {
    await expect(import("@/lib/following/api")).rejects.toThrow(/cannot be imported from a Client Component/);
  });

  it('following/api.ts starts with import "server-only"', () => {
    const source = readFileSync(path.resolve(__dirname, "../api.ts"), "utf8");
    expect(source.startsWith('import "server-only";\n')).toBe(true);
  });
});
