/**
 * Vendored from https://github.com/ethereum-tag-service/ets
 *   source: packages/channel-api-types/src/hashFixtures.ts
 *   commit: 7ae6315d5cf16a8b726775044c89d9f58db539ad
 * Unmodified copy. Do not edit here; re-vendor from the source path.
 */

import type { Hex32, HexAddress } from "./primitives.js";
import type { AuthorizedTagRequest, Delegation, RouterExecutionIntent, TagExecutionPayload } from "./request.js";
import { genericWebTargetMetadataBytes } from "./targetDataFixtures.js";

/**
 * Stability contract for {@link channelApiHashFixtures}.
 *
 * These fixtures pin the canonical hash outputs (`inputsHash`, `requestHash`,
 * `delegationHash`, `routerIntentHash`, `normalizedClientRequestId`) consumed by the
 * Solidity `ChannelApiHashHarness` parity test and by future cross-language SDKs (Rust,
 * Python). Any change to an expected hash MUST be paired with a major version bump of
 * `@ethereum-tag-service/channel-api-types`. Cross-language parity tests pin against
 * this constant so a silent drift breaks the test rather than silently re-aligning.
 *
 * Version 2 (ets-ount.7 cutover): payloads carry the spec-§3.1 target-data
 * envelope on every input and `inputsHash` is the spec-§4.1 wrapped extended
 * encoding; the legacy 3-field payload shape and its hashes were deleted with
 * no compatibility surface. `requestHash` and `routerIntentHash` moved with
 * `inputsHash`; `delegationHash` and `normalizedClientRequestId` are
 * unchanged from version 1.
 *
 * Version 3 (ets-lq3w.1): `AuthorizedTagRequest` carries `requestSigner` as its
 * last signed field, `requestVersion` is 2 and the ETSChannel EIP-712 domain
 * version is "2". `requestHash` and `routerIntentHash` (which binds the request
 * hash) changed; `inputsHash`, `delegationHash` and `normalizedClientRequestId`
 * are unchanged from version 2.
 */
export const HASH_FIXTURE_VERSION = 3 as const;

export interface ChannelApiHashFixture {
  name: string;
  policyPlugin: HexAddress;
  router: HexAddress;
  payload: TagExecutionPayload;
  request: AuthorizedTagRequest;
  delegation: Delegation;
  routerIntent: RouterExecutionIntent;
  expected: {
    normalizedClientRequestId: Hex32;
    inputsHash: Hex32;
    requestHash: Hex32;
    delegationHash: Hex32;
    routerIntentHash: Hex32;
  };
}

export const channelApiHashFixtures: ChannelApiHashFixture[] = [
  {
    name: "utf8-client-request-id",
    policyPlugin: "0x3333333333333333333333333333333333333333",
    router: "0x4444444444444444444444444444444444444444",
    payload: {
      inputs: [
        {
          targetURI: "https://ets.xyz/articles/alpha",
          tagStrings: ["#alpha", "#beta"],
          recordType: "bookmark",
          // ETS Target Metadata v0 observation: the ADR-002 generic-web bytes.
          targetDataVersion: 1,
          targetData: genericWebTargetMetadataBytes,
        },
        {
          targetURI: "ipfs://bafybeigdyrztx/sample.json",
          tagStrings: ["#gamma"],
          recordType: "source",
          // Empty envelope: "this input makes no observation" (spec §7) —
          // still signed into inputsHash.
          targetDataVersion: 0,
          targetData: "0x",
        },
      ],
    },
    request: {
      requestVersion: 2,
      channel: "0x1111111111111111111111111111111111111111",
      action: 0,
      attributionModeClaim: 2,
      tagger: "0x2222222222222222222222222222222222222222",
      inputsHash: "0x7d0edc18190931e33f9a80097e49cc770588245a8a1bc9fa53ec6157a4ab4c8e",
      maxTotalFeeWei: "2500000000000000",
      deadline: 1735689600,
      chainId: 84532,
      clientRequestId: "client-request-001",
      policyRevision: "7",
      // SELF: the tagger signs.
      requestSigner: "0x2222222222222222222222222222222222222222",
    },
    delegation: {
      version: 1,
      tagger: "0x2222222222222222222222222222222222222222",
      channel: "0x1111111111111111111111111111111111111111",
      validUntil: 1735689700,
      epoch: "3",
      chainId: 84532,
    },
    routerIntent: {
      version: 1,
      payer: "0x5555555555555555555555555555555555555555",
      channel: "0x1111111111111111111111111111111111111111",
      requestHash: "0xa38b420861498ddf8a03849cd1863dccd69c0fe1b59890ffc98d9916c687d44c",
      swapPathHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      maxUsdcIn: "15000000",
      policyRevision: "7",
      deadline: 1735689600,
      nonce: "42",
      chainId: 84532,
    },
    expected: {
      normalizedClientRequestId: "0xdeb193fb064d62b90934009a0fcc2125da1b9ee81240f8f5ac5b9f5e634de75a",
      inputsHash: "0x7d0edc18190931e33f9a80097e49cc770588245a8a1bc9fa53ec6157a4ab4c8e",
      requestHash: "0xa38b420861498ddf8a03849cd1863dccd69c0fe1b59890ffc98d9916c687d44c",
      delegationHash: "0x6b556d34f718a5eebc8687af122c644a01df21679fc1fd908664c817bf71dcf6",
      routerIntentHash: "0x53f35961d0c1071baeacbaada5f2bb73c10b1e523d485374868b94d96f4dd80a",
    },
  },
  {
    name: "hex32-client-request-id",
    policyPlugin: "0x7777777777777777777777777777777777777777",
    router: "0x8888888888888888888888888888888888888888",
    payload: {
      inputs: [
        {
          targetURI: "https://ets.xyz/tags/remove",
          tagStrings: ["#cleanup"],
          recordType: "curation",
          // Unknown nonzero version with opaque bytes: valid envelope whose
          // bytes are opaque to v0 consumers (spec §3.2).
          targetDataVersion: 2,
          targetData: "0xdeadbeef",
        },
      ],
    },
    request: {
      requestVersion: 2,
      channel: "0x6666666666666666666666666666666666666666",
      action: 2,
      attributionModeClaim: 0,
      tagger: "0x9999999999999999999999999999999999999999",
      inputsHash: "0x70c5f730b41c3c3aaf40ff327b62933e8f5b0b48321226b6296d729bc7cdee09",
      maxTotalFeeWei: "0",
      deadline: 1735693200,
      chainId: 8453,
      clientRequestId: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
      policyRevision: "12",
      // ASSERTED: a channel signer distinct from the tagger signs.
      requestSigner: "0xcccccccccccccccccccccccccccccccccccccccc",
    },
    delegation: {
      version: 1,
      tagger: "0x9999999999999999999999999999999999999999",
      channel: "0x6666666666666666666666666666666666666666",
      validUntil: 1735696800,
      epoch: "19",
      chainId: 8453,
    },
    routerIntent: {
      version: 1,
      payer: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      channel: "0x6666666666666666666666666666666666666666",
      requestHash: "0xa131c29c5b6d48f8a9b32808d038c3cd9eb6c4d22fb81631e5ac046635d0e7d3",
      swapPathHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      maxUsdcIn: "0",
      policyRevision: "12",
      deadline: 1735693200,
      nonce: "9001",
      chainId: 8453,
    },
    expected: {
      normalizedClientRequestId: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
      inputsHash: "0x70c5f730b41c3c3aaf40ff327b62933e8f5b0b48321226b6296d729bc7cdee09",
      requestHash: "0xa131c29c5b6d48f8a9b32808d038c3cd9eb6c4d22fb81631e5ac046635d0e7d3",
      delegationHash: "0x58f2b21ee79b1a5df6c8b5f24ce87ff54c1b2a772e7ad936efa9dbffa4abd764",
      routerIntentHash: "0x43a0a23fe17237ce0c38f8001d5c6d85ff33df851b4a3a7d61631e6335661eae",
    },
  },
];
