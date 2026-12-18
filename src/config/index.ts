import type { Address, Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ETSConfig } from "../vendor/config/index.js";
import { type ContractAddresses, getContractAddresses } from "../vendor/contracts/deployments.js";

// Contract addresses: vendored Base Sepolia addresses, with per-contract env
// overrides for an externally started ETS stack (e.g. a fresh Anvil fork whose
// addresses differ from the live deployment).
function resolveContractAddresses(envName: string): ContractAddresses | undefined {
  const vendored = getContractAddresses(envName);
  const overrides: ContractAddresses = {
    core: process.env.ETS_CORE_ADDRESS,
    token: process.env.ETS_TOKEN_ADDRESS,
    target: process.env.ETS_TARGET_ADDRESS,
  };
  const hasOverride = Object.values(overrides).some(Boolean);
  if (!vendored && !hasOverride) {
    return undefined;
  }
  return {
    ...vendored,
    ...Object.fromEntries(Object.entries(overrides).filter(([, value]) => Boolean(value))),
  };
}

export interface Config {
  blockchain: {
    rpcUrl: string;
    chainId: number;
    contracts: {
      etsToken: Address;
      etsTarget: Address;
      ets: Address;
    };
  };

  services: {
    neynarApiKey?: string;
    farcasterHubUrl?: string;
    /** Farcaster app API base URL for the cast visibility check (FARCASTER_APP_API_URL). */
    farcasterAppApiUrl: string;
    tagcasterChannelAddress?: string;
    /** Run the Farcaster listener (TAGCASTER_ENABLED). */
    tagcasterEnabled: boolean;
    /** Run the direct submitter (FARCASTER_BATCHING_ENABLED). false: casts are queued only. */
    farcasterBatchingEnabled: boolean;
    /** Sign and simulate each request; never broadcast (TAGCASTER_DRY_RUN). */
    farcasterDryRun: boolean;
  };

  // Direct submitter (ETSChannel.applyTags, ASSERTED signer, SPONSORED submit)
  submitter: {
    /** Key of the channel's authorized signer (TAGCASTER_SIGNER_KEY). Signs every AuthorizedTagRequest. */
    signerPrivateKey: Hex;
    /**
     * Key of the wallet that sends applyTags and pays gas
     * (TAGCASTER_SUBMITTER_KEY). MVP: defaults to the signer key, so one key
     * is both signer and submitter. It must not be a router submitter on the
     * channel, or the call resolves to ROUTER funding instead of SPONSORED.
     */
    submitterPrivateKey: Hex;
    /** Decimal-wei fee ceiling signed into every request (TAGCASTER_MAX_TOTAL_FEE_WEI). */
    maxTotalFeeWei: bigint;
    /** Seconds from signing to the request deadline (TAGCASTER_REQUEST_DEADLINE_SECONDS, default 600). */
    deadlineSeconds: number;
    /** Receipt wait before a tx counts as in flight (TAGCASTER_RECEIPT_TIMEOUT_MS, default 60000). */
    receiptTimeoutMs: number;
    /**
     * Do not write records for casts the Farcaster app does not show
     * (TAGCASTER_SKIP_HIDDEN_CASTS, default true). false: no check, no API calls.
     */
    skipHiddenCasts: boolean;
    /**
     * Job age in seconds from which the visibility check is final: hidden is
     * skipped, unknown is submitted (TAGCASTER_HIDDEN_CAST_GRACE_SECONDS,
     * default 600). Younger jobs are deferred and rechecked.
     */
    hiddenCastGraceSeconds: number;
  };

  batching: {
    /** Jobs claimed per submitter cycle (BATCH_MAX_CASTS). */
    maxCasts: number;
    /** Sleep when the queue is idle, in ms (BATCH_POLL_MS). */
    pollIntervalMs: number;
  };

  env: string;
}

const PRIVATE_KEY_REGEX = /^0x[0-9a-fA-F]{64}$/;

function readPrivateKeyEnv(name: string): Hex | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (!PRIVATE_KEY_REGEX.test(value)) {
    throw new Error(`${name} must be a 0x-prefixed 32-byte hex private key`);
  }
  return value as Hex;
}

// The signer must be an authorized signer on the channel's policy plugin.
function getSignerPrivateKey(): Hex {
  const signerKey = readPrivateKeyEnv("TAGCASTER_SIGNER_KEY");
  if (!signerKey) {
    throw new Error("TAGCASTER_SIGNER_KEY is required.");
  }
  return signerKey;
}

/**
 * Hidden-cast settings from the environment. Exported for tests.
 * - TAGCASTER_SKIP_HIDDEN_CASTS: on unless set to "false".
 * - TAGCASTER_HIDDEN_CAST_GRACE_SECONDS: whole seconds >= 0 (default 600).
 *   Anything else is refused: a NaN grace period would defer jobs forever.
 * - FARCASTER_APP_API_URL: http(s) base URL (default https://api.farcaster.xyz).
 */
export function readHiddenCastSettings(env: NodeJS.ProcessEnv = process.env): {
  skipHiddenCasts: boolean;
  hiddenCastGraceSeconds: number;
  farcasterAppApiUrl: string;
} {
  const rawGrace = env.TAGCASTER_HIDDEN_CAST_GRACE_SECONDS?.trim() || "600";
  if (!/^\d+$/.test(rawGrace)) {
    throw new Error("TAGCASTER_HIDDEN_CAST_GRACE_SECONDS must be a whole number of seconds (0 or more)");
  }
  const farcasterAppApiUrl = env.FARCASTER_APP_API_URL?.trim() || "https://api.farcaster.xyz";
  if (!/^https?:\/\/[^\s/]+/.test(farcasterAppApiUrl)) {
    throw new Error("FARCASTER_APP_API_URL must be an http(s) URL");
  }
  return {
    skipHiddenCasts: env.TAGCASTER_SKIP_HIDDEN_CASTS?.trim().toLowerCase() !== "false",
    hiddenCastGraceSeconds: Number.parseInt(rawGrace, 10),
    farcasterAppApiUrl,
  };
}

async function createConfig(): Promise<Config> {
  const etsConfig = ETSConfig.getInstance();
  const env = etsConfig.getEnvironment();
  const network = etsConfig.getNetwork();

  const contracts = resolveContractAddresses(env.name);
  if (!contracts) {
    throw new Error(
      `No contract addresses for environment: ${env.name}. ` +
        "Use ENVIRONMENT=baseSepolia or set ETS_CORE_ADDRESS, ETS_TOKEN_ADDRESS and ETS_TARGET_ADDRESS.",
    );
  }

  const signerPrivateKey = getSignerPrivateKey();
  const hiddenCasts = readHiddenCastSettings();

  return {
    blockchain: {
      rpcUrl: network.rpcUrl,
      chainId: network.chainId,
      contracts: {
        etsToken: contracts.token as Address,
        etsTarget: contracts.target as Address,
        ets: contracts.core as Address,
      },
    },

    submitter: {
      signerPrivateKey,
      submitterPrivateKey: readPrivateKeyEnv("TAGCASTER_SUBMITTER_KEY") ?? signerPrivateKey,
      // Default 0.01 ETH = the Tagcaster channel's maxFeePerRequest. A full
      // request on the v2 channel's limits (25 tags at the 1e14 tagging fee,
      // 5 records with target data at the 1e14 targetDataFee) costs up to
      // 3e15. Request planning
      // keeps each request's estimated fee under this ceiling.
      maxTotalFeeWei: BigInt(process.env.TAGCASTER_MAX_TOTAL_FEE_WEI || "10000000000000000"),
      deadlineSeconds: Number.parseInt(process.env.TAGCASTER_REQUEST_DEADLINE_SECONDS || "600", 10),
      receiptTimeoutMs: Number.parseInt(process.env.TAGCASTER_RECEIPT_TIMEOUT_MS || "60000", 10),
      skipHiddenCasts: hiddenCasts.skipHiddenCasts,
      hiddenCastGraceSeconds: hiddenCasts.hiddenCastGraceSeconds,
    },

    services: {
      neynarApiKey: process.env.NEYNAR_API_KEY,
      farcasterHubUrl: process.env.FARCASTER_HUB_URL || "hub-grpc-api.neynar.com",
      farcasterAppApiUrl: hiddenCasts.farcasterAppApiUrl,
      tagcasterChannelAddress: process.env.TAGCASTER_CHANNEL_ADDRESS,
      tagcasterEnabled: process.env.TAGCASTER_ENABLED === "true",
      farcasterBatchingEnabled: process.env.FARCASTER_BATCHING_ENABLED === "true",
      farcasterDryRun: process.env.TAGCASTER_DRY_RUN === "true",
    },

    batching: {
      maxCasts: Number.parseInt(process.env.BATCH_MAX_CASTS || "20", 10),
      pollIntervalMs: Number.parseInt(process.env.BATCH_POLL_MS || "1000", 10),
    },

    env: env.name,
  };
}

// Export config as a singleton promise
let configPromise: Promise<Config> | null = null;

export async function getConfig(): Promise<Config> {
  if (!configPromise) {
    configPromise = createConfig().then((config) => {
      validateConfig(config);
      return config;
    });
  }
  return configPromise;
}

function validateConfig(config: Config): void {
  try {
    const { etsToken, etsTarget, ets } = config.blockchain.contracts;

    if (!etsToken || etsToken === "0x0" || !etsTarget || etsTarget === "0x0" || !ets || ets === "0x0") {
      throw new Error(
        `Missing contract addresses for environment: ${config.env}, chainId: ${config.blockchain.chainId}`,
      );
    }

    // Log the signer and submitter addresses (never the keys) for verification.
    const signer = privateKeyToAccount(config.submitter.signerPrivateKey);
    const submitter = privateKeyToAccount(config.submitter.submitterPrivateKey);
    console.info(`[config] Tagcaster signer: ${signer.address}; submitter: ${submitter.address}`);
  } catch (error) {
    throw new Error(`Contract configuration error: ${error instanceof Error ? error.message : error}`);
  }
}
