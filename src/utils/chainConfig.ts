/**
 * Chain Configuration Utility
 *
 * viem chain for the configured chain id: localhost (Hardhat/Anvil),
 * Base Sepolia, or Base Mainnet.
 */

import type { Chain } from "viem";
import { base, baseSepolia, hardhat } from "viem/chains";

/**
 * Get viem chain configuration for a chain id (hardhat as the localhost chain).
 *
 * @param chainId - 31337 (localhost), 84532 (Base Sepolia) or 8453 (Base Mainnet)
 * @throws Error if the chain id is not supported
 */
export function getChainWithHardhat(chainId: number): Chain {
  switch (chainId) {
    case 31337:
      return hardhat;
    case 84532:
      return baseSepolia;
    case 8453:
      return base;
    default:
      throw new Error(
        `Unsupported chain ID: ${chainId}. Supported chains: localhost (31337), Base Sepolia (84532), Base Mainnet (8453).`,
      );
  }
}
