/**
 * Vendored from https://github.com/ethereum-tag-service/ets
 *   source: packages/config/src/loader.ts
 *   commit: b713845e208a56a45bc5f79c54fc5969001032a6
 * Changes: trimmed to `loadEnvironmentVariables`. The monorepo-root search
 * (`findMonorepoRoot`, which looked for pnpm-workspace.yaml) is removed; env
 * files are read from the process working directory.
 */

/**
 * Hierarchical configuration loader
 * Loads environment variables in priority order
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import type { ConfigOptions } from "./types.js";

/**
 * Load environment variables in hierarchical order
 * Priority: defaults < .env < network .env < .env.local < runtime
 */
export function loadEnvironmentVariables(options: ConfigOptions = {}): void {
  const { environment, envFiles = [], debug = false } = options;

  const log = debug ? console.log : () => {};

  const rootDir = process.cwd();
  log(`🔍 Env file root: ${rootDir}`);

  // Determine environment name
  const envName = environment || process.env.ENVIRONMENT || "local";
  log(`🌍 Loading configuration for: ${envName}`);

  // Load in order of increasing priority
  const filesToLoad = [
    // 1. Root .env (shared defaults)
    path.join(rootDir, ".env"),

    // 2. Network-specific config
    path.join(rootDir, `.env.${envName}`),

    // 3. Local overrides (gitignored)
    path.join(rootDir, ".env.local"),

    // 4. Additional files specified by caller
    ...envFiles,
  ];

  for (const filePath of filesToLoad) {
    if (fs.existsSync(filePath)) {
      const result = dotenv.config({ path: filePath });

      if (result.error) {
        log(`❌ Error loading ${filePath}: ${result.error.message}`);
      } else {
        const varsCount = Object.keys(result.parsed || {}).length;
        log(`✅ Loaded ${varsCount} variables from ${path.basename(filePath)}`);
      }
    } else {
      log(`⏭️  Skipping ${path.basename(filePath)} (not found)`);
    }
  }
}
