#!/usr/bin/env node
/**
 * Load the BUILT module graph under plain Node ESM, without starting the app.
 *
 *   corepack pnpm test:dist        # build, then run this
 *
 * tsx and vitest tolerate things plain `node dist/index.js` rejects (JSON
 * imports without `with { type: "json" }`, extensionless relative imports,
 * CommonJS named-export interop). This imports every dist/**\/*.js module, so
 * such errors fail here instead of in a Fly crash loop.
 *
 * Entry points run main() on import, so they are not imported. Their static
 * import specifiers are imported instead, which loads the same graph.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const ENTRIES = new Set(["index.js", "migrate-cli.js"]);

if (!fs.existsSync(path.join(DIST, "index.js"))) {
  console.error(`dist-smoke: ${DIST}/index.js not found; run \`corepack pnpm build\` first`);
  process.exit(1);
}

const files = fs
  .readdirSync(DIST, { recursive: true })
  .filter((f) => f.endsWith(".js"))
  .map((f) => f.split(path.sep).join("/"))
  .sort();

/** Static `import … from "x"` / `export … from "x"` / `import "x"` specifiers of a compiled entry. */
function staticSpecifiers(file) {
  const src = fs.readFileSync(path.join(DIST, file), "utf8");
  const specs = new Set();
  for (const m of src.matchAll(/^\s*(?:import|export)\s(?:[^;]*?\sfrom\s)?\s*["']([^"']+)["']/gm)) specs.add(m[1]);
  return [...specs];
}

const targets = [];
for (const file of files) {
  if (ENTRIES.has(file)) {
    const base = pathToFileURL(path.join(DIST, file));
    for (const spec of staticSpecifiers(file)) {
      targets.push({ label: `${file} -> ${spec}`, url: spec.startsWith(".") ? new URL(spec, base).href : spec });
    }
  } else {
    targets.push({ label: file, url: pathToFileURL(path.join(DIST, file)).href });
  }
}

let failed = 0;
for (const { label, url } of targets) {
  try {
    await import(url);
  } catch (error) {
    failed++;
    console.error(`FAIL ${label}: ${error?.code ?? error?.name ?? "Error"}: ${error?.message ?? error}`);
  }
}

console.log(`dist-smoke: ${targets.length - failed}/${targets.length} imports loaded under plain node (${files.length} dist modules)`);
process.exit(failed ? 1 : 0);
