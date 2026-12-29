import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const libDir = path.resolve(__dirname, "../..");

// No vi.mock here: vitest resolves "server-only" with the default condition,
// the file that throws, as Next does in client bundles.
describe("server-only guard", () => {
  it.each(["@/lib/follows/api", "@/lib/rate-limit", "@/lib/redis"])("%s imports server-only", async (p) => {
    await expect(import(p)).rejects.toThrow(/cannot be imported from a Client Component/);
  });

  it.each(["follows/api.ts", "rate-limit.ts", "redis.ts"])('%s starts with import "server-only"', (file) => {
    const source = readFileSync(path.join(libDir, file), "utf8");
    expect(source.startsWith('import "server-only";\n')).toBe(true);
  });
});
