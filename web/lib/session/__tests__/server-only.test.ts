import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const web = path.resolve(__dirname, "../../..");

// No vi.mock here: vitest resolves "server-only" with the default condition,
// the file that throws, as Next does in client bundles.
describe("server-only guard", () => {
  it.each(["@/lib/session/api", "@/lib/auth/session", "@/lib/db/sessions"])("%s imports server-only", async (p) => {
    await expect(import(p)).rejects.toThrow(/cannot be imported from a Client Component/);
  });

  it.each(["lib/session/api.ts", "lib/auth/session.ts", "lib/db/sessions.ts"])('%s starts with import "server-only"', (file) => {
    const source = readFileSync(path.join(web, file), "utf8");
    expect(source.startsWith('import "server-only";\n')).toBe(true);
  });

  it("the route is POST only", async () => {
    const source = readFileSync(path.join(web, "app/api/session/route.ts"), "utf8");
    expect(source).toMatch(/export function POST\(/);
    expect(source).not.toMatch(/export (async )?function (GET|PUT|PATCH|DELETE)\b/);
  });
});
