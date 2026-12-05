/**
 * RPC Transport Utility
 *
 * Creates fallback transport with automatic failover across RPC providers:
 * 1. Alchemy (primary - paid, most reliable)
 * 2. Infura (secondary - paid backup)
 *
 * IMPORTANT: Public RPCs (sepolia.base.org, mainnet.base.org) are NOT used
 * when paid providers are configured. They are unreliable, rate-limited,
 * and can saturate the event loop with timeouts.
 *
 * Uses viem's fallback() transport with ranking to auto-promote healthy providers.
 *
 * IMPORTANT: When running against a local Anvil fork, ONLY localhost is used.
 * Remote RPCs don't have locally-created events/state.
 */

import { http, type Transport, fallback } from "viem";
import { getComponentLogger } from "./logger.js";
import { rpcConfigIssue } from "./metrics.js";

const logger = getComponentLogger("RpcTransport");

// Timeout configuration (configurable via env vars)
const PAID_RPC_TIMEOUT = Number(process.env.RPC_PAID_TIMEOUT_MS) || 15_000; // 15s default
const PUBLIC_RPC_TIMEOUT = Number(process.env.RPC_PUBLIC_TIMEOUT_MS) || 10_000; // 10s default
const LOCAL_RPC_TIMEOUT = Number(process.env.RPC_LOCAL_TIMEOUT_MS) || 30_000; // 30s default

// Supported chain IDs
const SUPPORTED_CHAIN_IDS = [84532, 8453, 31337] as const;

/**
 * Check if we're running against a local RPC (Anvil/Hardhat)
 */
function isLocalRpc(rpcUrl?: string): boolean {
  if (!rpcUrl) return false;
  return rpcUrl.includes("localhost") || rpcUrl.includes("127.0.0.1");
}

/**
 * Validate that an API key appears to be real (not a placeholder or empty).
 * Returns true if the key is likely valid, false if it's empty/placeholder.
 */
function isValidApiKey(key: string | undefined): boolean {
  if (!key) return false;
  const trimmed = key.trim();
  // Reject empty, too short, or obvious placeholders
  if (trimmed.length < 20) return false;
  if (trimmed.toLowerCase().includes("your-key")) return false;
  if (trimmed.toLowerCase().includes("placeholder")) return false;
  if (trimmed === "xxx" || trimmed === "XXX") return false;
  return true;
}

/**
 * Build RPC URLs for the current chain
 * Returns URLs in priority order: Alchemy > Infura
 *
 * Public RPCs are ONLY used when no paid providers are configured.
 * This prevents event loop saturation from timing-out public endpoints.
 *
 * @param chainId - The chain ID
 * @param configuredRpcUrl - The RPC URL from config (if localhost, only use that)
 * @throws Error if chain ID is unsupported and not local
 */
function getRpcUrls(chainId: number, configuredRpcUrl?: string): { url: string; timeout: number }[] {
  // If configured RPC is localhost (Anvil fork), ONLY use localhost
  // Remote RPCs don't have locally-created events/state
  if (isLocalRpc(configuredRpcUrl)) {
    return [{ url: configuredRpcUrl!, timeout: LOCAL_RPC_TIMEOUT }];
  }

  const alchemyKey = process.env.ALCHEMY_API_KEY;
  const infuraKey = process.env.INFURA_API_KEY;

  // Validate API keys - warn if set but invalid
  if (alchemyKey && !isValidApiKey(alchemyKey)) {
    logger.error(
      { keyLength: alchemyKey.length },
      "ALCHEMY_API_KEY appears invalid (too short or placeholder). Fix your .env configuration.",
    );
    rpcConfigIssue.labels("invalid_api_key").set(1);
  }
  if (infuraKey && !isValidApiKey(infuraKey)) {
    logger.error(
      { keyLength: infuraKey.length },
      "INFURA_API_KEY appears invalid (too short or placeholder). Fix your .env configuration.",
    );
    rpcConfigIssue.labels("invalid_api_key").set(1);
  }

  const urls: { url: string; timeout: number }[] = [];

  if (chainId === 84532) {
    // Base Sepolia
    if (isValidApiKey(alchemyKey))
      urls.push({ url: `https://base-sepolia.g.alchemy.com/v2/${alchemyKey}`, timeout: PAID_RPC_TIMEOUT });
    if (isValidApiKey(infuraKey))
      urls.push({ url: `https://base-sepolia.infura.io/v3/${infuraKey}`, timeout: PAID_RPC_TIMEOUT });
  } else if (chainId === 8453) {
    // Base Mainnet
    if (isValidApiKey(alchemyKey))
      urls.push({ url: `https://base-mainnet.g.alchemy.com/v2/${alchemyKey}`, timeout: PAID_RPC_TIMEOUT });
    if (isValidApiKey(infuraKey))
      urls.push({ url: `https://base-mainnet.infura.io/v3/${infuraKey}`, timeout: PAID_RPC_TIMEOUT });
  } else if (chainId === 31337) {
    // Local Hardhat/Anvil (not a fork)
    urls.push({ url: configuredRpcUrl || "http://127.0.0.1:8545", timeout: LOCAL_RPC_TIMEOUT });
  } else {
    // Unsupported chain ID - fail loudly
    const error = new Error(
      `Unsupported chain ID: ${chainId}. Supported chains: 84532 (Base Sepolia), 8453 (Base Mainnet), 31337 (local). Set ALCHEMY_API_KEY or INFURA_API_KEY in .env for supported chains.`,
    );
    logger.error({ chainId, supportedChains: SUPPORTED_CHAIN_IDS }, error.message);
    rpcConfigIssue.labels("unsupported_chain").set(1);
    throw error;
  }

  // ONLY use public RPC if no paid providers are configured
  // Public RPCs are unreliable and can saturate the event loop with timeouts
  if (urls.length === 0) {
    // Set metric for alerting
    rpcConfigIssue.labels("public_fallback").set(1);

    if (chainId === 84532) {
      logger.error(
        { chainId },
        "CRITICAL: No valid paid RPC providers configured - falling back to public RPC (sepolia.base.org). " +
          "This is NOT recommended for production. Set ALCHEMY_API_KEY or INFURA_API_KEY in .env.",
      );
      urls.push({ url: "https://sepolia.base.org", timeout: PUBLIC_RPC_TIMEOUT });
    } else if (chainId === 8453) {
      logger.error(
        { chainId },
        "CRITICAL: No valid paid RPC providers configured - falling back to public RPC (mainnet.base.org). " +
          "This is NOT recommended for production. Set ALCHEMY_API_KEY or INFURA_API_KEY in .env.",
      );
      urls.push({ url: "https://mainnet.base.org", timeout: PUBLIC_RPC_TIMEOUT });
    }
  } else {
    // Clear the public_fallback metric if we have paid providers
    rpcConfigIssue.labels("public_fallback").set(0);
  }

  return urls;
}

/**
 * Create fallback transport with automatic failover
 *
 * Features:
 * - Uses ONLY paid providers (Alchemy, Infura) when configured
 * - Public RPCs excluded to prevent event loop saturation from timeouts
 * - Automatic failover when primary RPC times out or errors
 * - Ranking system auto-promotes healthy providers
 * - Configurable timeouts via env vars (RPC_PAID_TIMEOUT_MS, etc.)
 * - 2 retry attempts before failing over
 * - Respects localhost config for Anvil forks (no remote fallback)
 * - Fails loudly for unsupported chain IDs
 *
 * @param chainId - The chain ID
 * @param configuredRpcUrl - The RPC URL from config (optional, used to detect localhost)
 * @throws Error if chain ID is unsupported and not local
 */
export function createFallbackTransport(chainId: number, configuredRpcUrl?: string): Transport {
  const urlConfigs = getRpcUrls(chainId, configuredRpcUrl);
  const isLocal = isLocalRpc(configuredRpcUrl);

  // Log which providers are configured
  const providerCount = urlConfigs.length;
  const hasAlchemy = urlConfigs.some((u) => u.url.includes("alchemy"));
  const hasInfura = urlConfigs.some((u) => u.url.includes("infura"));
  const hasPublic = urlConfigs.some((u) => u.url.includes("base.org"));

  logger.info(
    {
      chainId,
      providerCount,
      isLocal,
      hasAlchemy,
      hasInfura,
      hasPublic,
      timeouts: { paid: PAID_RPC_TIMEOUT, public: PUBLIC_RPC_TIMEOUT, local: LOCAL_RPC_TIMEOUT },
    },
    "Initializing RPC transport",
  );

  // Single provider - no fallback needed
  if (urlConfigs.length === 1) {
    return http(urlConfigs[0].url, { timeout: urlConfigs[0].timeout });
  }

  // Multiple providers - use fallback with ranking
  return fallback(
    urlConfigs.map(({ url, timeout }) => http(url, { timeout })),
    {
      rank: true, // Auto-promote healthy providers
      retryCount: 2, // Retry within same provider before failover
    },
  );
}
