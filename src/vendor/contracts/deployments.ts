/**
 * Vendored from https://github.com/ethereum-tag-service/ets
 *   source: packages/contracts/src/deployments.public.ts
 *   commit: 7ae6315d5cf16a8b726775044c89d9f58db539ad (Base Sepolia v2,
 *   deployment ID baseSepolia-v2, deployed 2026-12-17)
 * Changes: trimmed to the Base Sepolia environments (`baseSepolia`,
 * `staging`; same addresses) and their contract addresses; dropped
 * `tagCoinLaunchers`; renamed `publicDeployments` to `deployments`; added
 * `getContractAddresses` (upstream it is in packages/contracts/src/
 * deployments.ts, which merges the gitignored local deployments this copy
 * cannot have). To point at a local fork, set the ETS_*_ADDRESS overrides read
 * in src/config/index.ts. tagcaster-qg3: re-vendored from the v2 deployment;
 * first vendored from packages/contracts/src/deployments.ts at
 * b713845e208a56a45bc5f79c54fc5969001032a6 (the 2026-11-25 deployment).
 */

export interface ContractAddresses {
  accessControls?: string;
  token?: string;
  target?: string;
  core?: string;
  channelFactory?: string;
  channelBeacon?: string;
  channelApiPolicy?: string;
  channelApiSettlementRouter?: string;
  quoter?: string;
  signatureVerifier?: string;
  usageVault?: string;
}

export interface NetworkDeployment {
  chainId: number;
  name: string;
  contracts: ContractAddresses;
}

export const deployments: Record<string, NetworkDeployment> = {
  baseSepolia: {
    chainId: 84532,
    name: "baseSepolia",
    contracts: {
      accessControls: "0xF331143603Bd1c8D1aefb55C6Bab02e7274BA815",
      target: "0x803a17F8D1b5467C609fDc62d8D90B1C8c042727",
      token: "0x36E4aCD306017406728FE0a8298075e7E7Ce0Db8",
      core: "0xf5F5B9964074Ecab4e5CBbcA6A35f89bda95b6Ac",
      quoter: "0x7d91cAf4b147cA70DA6a88c839011F0AE7Fe7F30",
      signatureVerifier: "0xa01D39A14F4C5db9fafB89EdAfE1d52CFC1A0427",
      channelBeacon: "0x04648c132185A94eEb1f3a700e381B8E14B06337",
      channelApiPolicy: "0x69917Ddfc49C1B0fA7dC8af213AB82bE62c9aB7b",
      channelFactory: "0x4c00Ac8CAF340166f3c68443Df031e666396e7DF",
      channelApiSettlementRouter: "0x143EA89F0495fB33300B86Fde5e1d67637Bf9100",
      usageVault: "0x2Ee155AD30b3Cf29B6777302936a9994f3D4C649",
    },
  },
  staging: {
    chainId: 84532,
    name: "staging",
    contracts: {
      accessControls: "0xF331143603Bd1c8D1aefb55C6Bab02e7274BA815",
      target: "0x803a17F8D1b5467C609fDc62d8D90B1C8c042727",
      token: "0x36E4aCD306017406728FE0a8298075e7E7Ce0Db8",
      core: "0xf5F5B9964074Ecab4e5CBbcA6A35f89bda95b6Ac",
      quoter: "0x7d91cAf4b147cA70DA6a88c839011F0AE7Fe7F30",
      signatureVerifier: "0xa01D39A14F4C5db9fafB89EdAfE1d52CFC1A0427",
      channelBeacon: "0x04648c132185A94eEb1f3a700e381B8E14B06337",
      channelApiPolicy: "0x69917Ddfc49C1B0fA7dC8af213AB82bE62c9aB7b",
      channelFactory: "0x4c00Ac8CAF340166f3c68443Df031e666396e7DF",
      channelApiSettlementRouter: "0x143EA89F0495fB33300B86Fde5e1d67637Bf9100",
      usageVault: "0x2Ee155AD30b3Cf29B6777302936a9994f3D4C649",
    },
  },
};

/**
 * Get all contract addresses for an environment.
 */
export function getContractAddresses(environmentName: string): ContractAddresses | undefined {
  return deployments[environmentName]?.contracts;
}
