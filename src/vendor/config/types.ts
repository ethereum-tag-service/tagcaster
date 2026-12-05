/**
 * Vendored from https://github.com/ethereum-tag-service/ets
 *   source: packages/config/src/types.ts
 *   commit: b713845e208a56a45bc5f79c54fc5969001032a6
 * Changes: removed `ConfigPriority` and `ValidationResult` (unused by Tagcaster).
 * ets-k5p9.2: removed `WalletConfig` and `Environment.wallet` (HD seed phrase
 * and wallet config; Tagcaster takes keys only from TAGCASTER_SIGNER_KEY /
 * TAGCASTER_SUBMITTER_KEY).
 */

/**
 * Core type definitions for ETS configuration system
 */

import type { Address, Chain } from "viem";

/**
 * Environment names used across the monorepo
 */
export type EnvironmentName = "local" | "baseSepolia" | "staging" | "production";

/**
 * Network configuration for blockchain connections
 */
export interface NetworkConfig {
  name: string;
  chainId: number;
  chain: Chain;
  rpcUrl: string;
  blockExplorer?: string;
  // Optional overrides
  alchemyApiKey?: string;
  infuraApiKey?: string;
}

/**
 * Contract addresses for a specific network
 */
export interface ContractAddresses {
  // Core contracts
  accessControls?: Address;
  core?: Address;
  token?: Address;
  target?: Address;
  channelFactory?: Address;

  // Test/Mock contracts
  mockZoraFactory?: Address;
  mockClankerAddressHelper?: Address;
  testChannel?: Address;

  // External contracts
  zoraFactory?: Address;
  clankerAddressHelper?: Address;

  // Deployment metadata
  deploymentBlock?: number;
  deploymentDate?: string;
}

/**
 * Service URLs and endpoints
 */
export interface ServiceConfig {
  temporal?: {
    serverUrl: string;
    namespace: string;
    taskQueue: string;
    workerId?: string;
    uiUrl?: string;
  };

  subgraph?: {
    url: string;
    queryUrl?: string;
  };

  offchainApi?: {
    url: string;
    apiKey?: string;
  };

  arweave?: {
    gateway: string;
  };

  ipfs?: {
    gateway: string;
    apiUrl?: string;
  };
}

/**
 * Test-specific configuration
 */
export interface TestConfig {
  // Behavior flags
  readOnly: boolean;
  requiresLocalStack: boolean;
  skipSlowTests: boolean;

  // Timeouts (in milliseconds)
  timeouts: {
    transaction: number;
    tagCreation: number;
    serviceHealth: number;
    workflowCompletion: number;
  };

  // Service validation
  validation: {
    checkHardhat: boolean;
    checkTemporal: boolean;
    checkSubgraph: boolean;
  };
}

/**
 * Complete environment configuration
 */
export interface Environment {
  // Core identifiers
  name: EnvironmentName;
  displayName: string;

  // Components
  network: NetworkConfig;
  contracts?: ContractAddresses;
  services: ServiceConfig;
  testing: TestConfig;

  // Feature flags
  features?: {
    tagCoins: boolean;
    zoraIntegration: boolean;
  };
}

/**
 * Options for loading configuration
 */
export interface ConfigOptions {
  // Override environment detection
  environment?: EnvironmentName;

  // Additional env files to load
  envFiles?: string[];

  // Validation options
  validate?: boolean;
  strict?: boolean;

  // Logging
  debug?: boolean;
}
