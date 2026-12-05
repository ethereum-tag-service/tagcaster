import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// web/ is a standalone app with its own lockfile. Pin the root here so Next
// does not pick the processor's pnpm-lock.yaml one directory up.
const appRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: appRoot,
  turbopack: {
    root: appRoot,
  },
};

export default nextConfig;
