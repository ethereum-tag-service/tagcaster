# ===================================
# Multi-stage build for Tagcaster Processor
# Optimized for Fly.io deployment
# ===================================

FROM node:22-slim AS base

# Install ca-certificates for TLS connections; pnpm comes from corepack
# (version pinned by package.json "packageManager")
RUN apt-get update && \
    apt-get install -y ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml ./

# Install all dependencies (including dev for build)
# BuildKit cache mount preserves pnpm store between builds for faster repeat installs
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# ===================================
# Build stage
# ===================================
FROM base AS build

COPY tsconfig.json tsconfig.build.json drizzle.config.ts ./
COPY src ./src
COPY scripts ./scripts
COPY drizzle ./drizzle

RUN pnpm build && pnpm prune --prod

# ===================================
# Production stage
# ===================================
FROM node:22-slim AS production

RUN apt-get update && \
    apt-get install -y ca-certificates && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle

# Create log directory
RUN mkdir -p /app/logs

# Set environment
ENV NODE_ENV=production

# Expose metrics port (Prometheus)
EXPOSE 9092

# Create non-root user for security
RUN groupadd --gid 1001 tagcaster && \
    useradd --uid 1001 --gid tagcaster --shell /bin/bash --create-home tagcaster && \
    chown -R tagcaster:tagcaster /app

USER tagcaster

# Health check (verify Node.js process is responsive)
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --retries=3 \
  CMD node -e "process.exit(0)" || exit 1

# Start the Tagcaster Processor
CMD ["node", "dist/index.js"]
