// Site pages must not load @farcaster/miniapp-sdk: only app/mini/MiniAppSdk.tsx may import it, and only app/mini
// imports that component. A structural check of the sources: the bundler follows the same imports.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SKIP = new Set(["node_modules", ".next", "__tests__"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP.has(entry.name)) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx|js|jsx|mjs)$/.test(entry.name) ? [full] : [];
  });
}

const files = sourceFiles(webRoot).map((file) => ({
  rel: path.relative(webRoot, file).split(path.sep).join("/"),
  text: readFileSync(file, "utf8"),
}));

describe("miniapp SDK boundary", () => {
  it("only app/mini/MiniAppSdk.tsx imports @farcaster/miniapp-sdk", () => {
    const importers = files.filter((f) => f.text.includes("@farcaster/miniapp-sdk")).map((f) => f.rel);
    expect(importers).toEqual(["app/mini/MiniAppSdk.tsx"]);
  });

  it("only files under app/mini import MiniAppSdk", () => {
    const importers = files.filter((f) => /from\s+["'][^"']*MiniAppSdk["']/.test(f.text)).map((f) => f.rel);
    expect(importers.length).toBeGreaterThan(0);
    for (const rel of importers) expect(rel.startsWith("app/mini/")).toBe(true);
  });

  it("the SDK is loaded with a dynamic import, not at module load", () => {
    const sdkModule = files.find((f) => f.rel === "app/mini/MiniAppSdk.tsx");
    expect(sdkModule?.text).toMatch(/import\(\s*["']@farcaster\/miniapp-sdk["']\s*\)/);
    expect(sdkModule?.text).not.toMatch(/from\s+["']@farcaster\/miniapp-sdk["']/);
  });
});
