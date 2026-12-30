import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dbDir = path.resolve(__dirname, "..");

// No vi.mock here: vitest resolves "server-only" with the default condition,
// the file that throws, as Next does in client bundles.
describe("server-only guard", () => {
  it.each(["@/lib/db", "@/lib/db/follows", "@/lib/db/person"])("%s imports server-only", async (p) => {
    await expect(import(p)).rejects.toThrow(/cannot be imported from a Client Component/);
  });

  it.each(["index.ts", "follows.ts", "person.ts"])('%s starts with import "server-only"', (file) => {
    const source = readFileSync(path.join(dbDir, file), "utf8");
    expect(source.startsWith('import "server-only";\n')).toBe(true);
  });
});
