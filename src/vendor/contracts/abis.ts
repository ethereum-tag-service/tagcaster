/**
 * Vendored from https://github.com/ethereum-tag-service/ets
 *   source: packages/contracts/src/abis.ts
 *   commit: b713845e208a56a45bc5f79c54fc5969001032a6
 * Changes: trimmed to the contracts Tagcaster calls or decodes reverts from
 * (ETS core, ETSToken, ETSTarget, ETSChannel, ETSChannelFactory,
 * ChannelApiPolicyPlugin); removed `getContractABI`. The JSON files in
 * ./abi-data/ are unmodified copies of packages/contracts/src/abi-data/ at the
 * same commit. Added `with { type: "json" }` to the JSON imports: plain Node
 * ESM (`node dist/index.js`) rejects JSON imports without the attribute
 * (ERR_IMPORT_ATTRIBUTE_MISSING) (ets-k5p9.4).
 */

import ChannelApiPolicyPluginABI_JSON from "./abi-data/ChannelApiPolicyPlugin.abi.json" with { type: "json" };
import ETSCoreABI_JSON from "./abi-data/ETS.abi.json" with { type: "json" };
import ETSChannelABI_JSON from "./abi-data/ETSChannel.abi.json" with { type: "json" };
import ETSChannelFactoryABI_JSON from "./abi-data/ETSChannelFactory.abi.json" with { type: "json" };
import ETSTargetABI_JSON from "./abi-data/ETSTarget.abi.json" with { type: "json" };
import ETSTokenABI_JSON from "./abi-data/ETSToken.abi.json" with { type: "json" };

export const ETSTokenABI = ETSTokenABI_JSON;
export const ETSTargetABI = ETSTargetABI_JSON;
export const ETSCoreABI = ETSCoreABI_JSON;
export const ETSChannelABI = ETSChannelABI_JSON;
export const ETSChannelFactoryABI = ETSChannelFactoryABI_JSON;
export const ChannelApiPolicyPluginABI = ChannelApiPolicyPluginABI_JSON;
