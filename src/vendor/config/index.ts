/**
 * Vendored from https://github.com/ethereum-tag-service/ets
 *   source: packages/config/src/index.ts
 *   commit: b713845e208a56a45bc5f79c54fc5969001032a6
 * Changes: trimmed to the `ETSConfig` members Tagcaster calls (getInstance,
 * reset, getEnvironment, getNetwork, getServices). Removed the
 * re-exports, the contracts/subgraph/validation/chain-utils helpers, the
 * convenience functions, and the eager `export default ETSConfig.getInstance()`.
 * ets-k5p9.2: removed `getWallet`, the `WalletConfig` re-export and the
 * runtime seed-phrase env override (Tagcaster takes keys only from
 * TAGCASTER_SIGNER_KEY / TAGCASTER_SUBMITTER_KEY).
 */

import { detectEnvironment, getEnvironmentConfig } from "./environments.js";
import { loadEnvironmentVariables } from "./loader.js";
import type { ConfigOptions, Environment, NetworkConfig, ServiceConfig } from "./types.js";

export type { ConfigOptions, Environment, EnvironmentName, NetworkConfig, ServiceConfig } from "./types.js";

/**
 * Main configuration class for ETS
 */
export class ETSConfig {
  private static instance: ETSConfig | null = null;
  private environment: Environment;

  private constructor(options: ConfigOptions = {}) {
    // Load environment variables
    loadEnvironmentVariables(options);

    // Detect and load environment
    const envName = options.environment || detectEnvironment();
    this.environment = getEnvironmentConfig(envName);

    // Merge with runtime environment variables
    this.mergeRuntimeConfig();
  }

  /**
   * Get singleton instance
   */
  public static getInstance(options: ConfigOptions = {}): ETSConfig {
    if (!ETSConfig.instance) {
      ETSConfig.instance = new ETSConfig(options);
    }
    return ETSConfig.instance;
  }

  /**
   * Reset singleton (useful for testing)
   */
  public static reset(): void {
    ETSConfig.instance = null;
  }

  /**
   * Merge runtime environment variables into config
   */
  private mergeRuntimeConfig(): void {
    // Override network RPC if specified
    if (process.env.RPC_URL) {
      this.environment.network.rpcUrl = process.env.RPC_URL;
    }

    // Override Alchemy key if specified
    if (process.env.ALCHEMY_API_KEY) {
      this.environment.network.alchemyApiKey = process.env.ALCHEMY_API_KEY;
    }

    // Override Temporal server if specified
    if (process.env.TEMPORAL_SERVER_URL && this.environment.services.temporal) {
      this.environment.services.temporal.serverUrl = process.env.TEMPORAL_SERVER_URL;
    }
  }

  /**
   * Get current environment
   */
  public getEnvironment(): Environment {
    return this.environment;
  }

  /**
   * Get network configuration
   */
  public getNetwork(): NetworkConfig {
    return this.environment.network;
  }

  /**
   * Get service configuration
   */
  public getServices(): ServiceConfig {
    return this.environment.services;
  }
}
