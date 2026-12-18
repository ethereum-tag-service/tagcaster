/**
 * Typed ABI fragments for the calls the direct submitter makes, plus the
 * merged custom-error ABI used to decode reverts.
 *
 * Shapes match ETSChannel.applyTags and ChannelApiPolicyPlugin in
 * ethereum-tag-service/ets packages/contracts/contracts/channels/ (the
 * vendored JSON ABIs in src/vendor/contracts/abi-data are the full source).
 */

import type { Abi } from "viem";
import {
  ChannelApiPolicyPluginABI,
  ETSChannelABI,
  ETSCoreABI,
  ETSQuoterABI,
  ETSTargetABI,
  ETSTokenABI,
} from "../vendor/contracts/abis.js";

const taggingRecordRawInput = {
  name: "inputs",
  type: "tuple[]",
  components: [
    { name: "targetURI", type: "string" },
    { name: "tagStrings", type: "string[]" },
    { name: "recordType", type: "string" },
    { name: "targetDataVersion", type: "uint16" },
    { name: "targetData", type: "bytes" },
  ],
} as const;

const authorizedTagRequest = {
  name: "request",
  type: "tuple",
  components: [
    { name: "requestVersion", type: "uint16" },
    { name: "channel", type: "address" },
    { name: "action", type: "uint8" },
    { name: "attributionModeClaim", type: "uint8" },
    { name: "tagger", type: "address" },
    { name: "inputsHash", type: "bytes32" },
    { name: "maxTotalFeeWei", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "chainId", type: "uint256" },
    { name: "clientRequestId", type: "bytes32" },
    { name: "policyRevision", type: "uint64" },
    // ETS Base Sepolia v2 (request version 2): the signer is part of the signed struct.
    { name: "requestSigner", type: "address" },
  ],
} as const;

const authorizationBundle = {
  name: "auth",
  type: "tuple",
  components: [
    { name: "requestSignature", type: "bytes" },
    {
      name: "delegation",
      type: "tuple",
      components: [
        { name: "version", type: "uint16" },
        { name: "tagger", type: "address" },
        { name: "channel", type: "address" },
        { name: "validUntil", type: "uint256" },
        { name: "epoch", type: "uint256" },
        { name: "chainId", type: "uint256" },
      ],
    },
    { name: "delegationSignature", type: "bytes" },
  ],
} as const;

export const etsChannelAbi = [
  {
    name: "applyTags",
    type: "function",
    stateMutability: "payable",
    inputs: [
      authorizedTagRequest,
      { name: "payload", type: "tuple", components: [taggingRecordRawInput] },
      authorizationBundle,
    ],
    outputs: [],
  },
  {
    name: "channelApiPolicy",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    // The ETS core contract the channel pays protocol fees to.
    name: "ets",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    // Replay protection lives in the channel since ETS v2: true once a
    // request hash executed on this channel.
    name: "requestHashConsumed",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

/** ETS core protocol fees: per new tag, and per input with non-empty target data. */
export const etsCoreFeeAbi = [
  {
    name: "taggingFee",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "targetDataFee",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const channelArg = [{ name: "_channel", type: "address" }] as const;

export const channelApiPolicyAbi = [
  {
    name: "policyRevision",
    type: "function",
    stateMutability: "view",
    inputs: channelArg,
    outputs: [{ name: "", type: "uint64" }],
  },
  {
    name: "maxRecordsPerRequest",
    type: "function",
    stateMutability: "view",
    inputs: channelArg,
    outputs: [{ name: "", type: "uint32" }],
  },
  {
    name: "maxTagsPerRecord",
    type: "function",
    stateMutability: "view",
    inputs: channelArg,
    outputs: [{ name: "", type: "uint32" }],
  },
  {
    name: "maxTagsPerRequest",
    type: "function",
    stateMutability: "view",
    inputs: channelArg,
    outputs: [{ name: "", type: "uint32" }],
  },
  {
    name: "maxFeePerRequestWei",
    type: "function",
    stateMutability: "view",
    inputs: channelArg,
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "RequestAuthorized",
    type: "event",
    inputs: [
      { name: "channel", type: "address", indexed: true },
      { name: "requestHash", type: "bytes32", indexed: true },
      { name: "attributionMode", type: "uint8", indexed: false },
      { name: "fundingMode", type: "uint8", indexed: false },
    ],
  },
] as const;

/**
 * Every custom error a call to ETSChannel.applyTags can bubble up: the
 * channel itself, the policy plugin, the quoter, ETS core, and the token and
 * target contracts core calls into. Selectors that collide by signature are
 * identical errors, so duplicates are harmless.
 */
export const revertErrorAbi: Abi = [
  ETSChannelABI,
  ChannelApiPolicyPluginABI,
  ETSQuoterABI,
  ETSCoreABI,
  ETSTokenABI,
  ETSTargetABI,
].flatMap((abi) => (abi as Abi).filter((item) => item.type === "error"));
