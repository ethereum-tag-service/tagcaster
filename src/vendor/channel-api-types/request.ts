/**
 * Vendored from https://github.com/ethereum-tag-service/ets
 *   source: packages/channel-api-types/src/request.ts
 *   commit: 7ae6315d5cf16a8b726775044c89d9f58db539ad
 * Unmodified copy. Do not edit here; re-vendor from the source path.
 */

import { z } from "zod";
import { attributionModeClaimSchema, authorizedTagActionSchema } from "./enums.js";
import {
  chainIdSchema,
  decimalStringSchema,
  hex32Schema,
  hexAddressSchema,
  hexSchema,
  nonEmptyStringSchema,
  requestIdSchema,
  targetDataVersionSchema,
  timestampSchema,
} from "./primitives.js";

/**
 * The wire tagging input of spec §3.1 (AUTONOMOUS-TARGET-DATA-SPEC.md): every
 * input carries the target-data envelope, with exactly the frozen field names.
 * `targetDataVersion: 0` with `targetData: "0x"` is the one valid empty
 * envelope ("this input makes no observation", spec §7) — the fields are
 * always required; observation content is what is optional. This schema is
 * shape-only: envelope invariants and the spec-§9 caps are enforced by
 * `validateTargetDataEnvelope`/`validateTargetDataBatch` before signing.
 */
export const tagExecutionInputSchema = z.object({
  targetURI: nonEmptyStringSchema,
  tagStrings: z.array(nonEmptyStringSchema).min(1),
  recordType: z.string(),
  targetDataVersion: targetDataVersionSchema,
  // Hex transport of the exact envelope bytes; "0x" for empty (spec §3.1).
  // Plain hexSchema here — targetData.ts exports it as `targetDataSchema`.
  targetData: hexSchema,
});

export const tagExecutionPayloadSchema = z.object({
  inputs: z.array(tagExecutionInputSchema).min(1),
});

export const authorizedTagRequestSchema = z.object({
  requestVersion: z.literal(2),
  channel: hexAddressSchema,
  action: authorizedTagActionSchema,
  attributionModeClaim: attributionModeClaimSchema,
  tagger: hexAddressSchema,
  inputsHash: hex32Schema,
  maxTotalFeeWei: decimalStringSchema,
  deadline: timestampSchema,
  chainId: chainIdSchema,
  clientRequestId: requestIdSchema,
  policyRevision: decimalStringSchema,
  // The account whose signature authorizes the request, part of the signed
  // struct (ets-lq3w.1): the tagger for SELF, an enrolled channel signer for
  // ASSERTED and DELEGATED, the zero address for IMPLICIT_SELF (nothing signed).
  requestSigner: hexAddressSchema,
});

export const delegationSchema = z.object({
  version: z.literal(1),
  tagger: hexAddressSchema,
  channel: hexAddressSchema,
  validUntil: timestampSchema,
  epoch: decimalStringSchema,
  chainId: chainIdSchema,
});

export const authorizationBundleSchema = z.object({
  requestSignature: hexSchema,
  delegation: delegationSchema.optional(),
  delegationSignature: hexSchema.optional(),
});

export const routerExecutionIntentSchema = z.object({
  version: z.literal(1),
  payer: hexAddressSchema,
  channel: hexAddressSchema,
  requestHash: hex32Schema,
  swapPathHash: hex32Schema,
  maxUsdcIn: decimalStringSchema,
  policyRevision: decimalStringSchema,
  deadline: timestampSchema,
  nonce: decimalStringSchema,
  chainId: chainIdSchema,
});

/**
 * EIP-712 domain of the USDC token a router payment is made in. The name
 * differs by chain ("USD Coin" on Base, "USDC" on Base Sepolia), so it is read
 * from the token and never assumed.
 */
export const usdcAuthorizationDomainSchema = z.object({
  name: nonEmptyStringSchema,
  version: nonEmptyStringSchema,
  chainId: chainIdSchema,
  verifyingContract: hexAddressSchema,
});

/**
 * The fields of the token's EIP-3009 `ReceiveWithAuthorization` message. `to`
 * is the settlement router: the token lets only `to` submit the authorization.
 */
export const usdcReceiveAuthorizationSchema = z.object({
  from: hexAddressSchema,
  to: hexAddressSchema,
  value: decimalStringSchema,
  validAfter: timestampSchema,
  validBefore: timestampSchema,
  nonce: hex32Schema,
});

export const routerFundingBundleSchema = z.object({
  payerIntent: routerExecutionIntentSchema,
  payerSignature: hexSchema,
  usdcAuthorization: z.object({
    scheme: z.literal("eip3009-usdc-base"),
    from: hexAddressSchema,
    to: hexAddressSchema,
    value: decimalStringSchema,
    validAfter: timestampSchema,
    validBefore: timestampSchema,
    nonce: hex32Schema,
    signature: hexSchema,
  }),
  swapPath: hexSchema,
});

export const tagRequestBodySchema = z.object({
  request: authorizedTagRequestSchema,
  payload: tagExecutionPayloadSchema,
  auth: authorizationBundleSchema,
});

export const quoteRequestBodySchema = z.object({
  request: authorizedTagRequestSchema,
  payload: tagExecutionPayloadSchema,
});

export type TagExecutionInput = z.infer<typeof tagExecutionInputSchema>;
export type TagExecutionPayload = z.infer<typeof tagExecutionPayloadSchema>;
export type AuthorizedTagRequest = z.infer<typeof authorizedTagRequestSchema>;
export type Delegation = z.infer<typeof delegationSchema>;
export type AuthorizationBundle = z.infer<typeof authorizationBundleSchema>;
export type RouterExecutionIntent = z.infer<typeof routerExecutionIntentSchema>;
export type UsdcAuthorizationDomain = z.infer<typeof usdcAuthorizationDomainSchema>;
export type UsdcReceiveAuthorization = z.infer<typeof usdcReceiveAuthorizationSchema>;
export type RouterFundingBundle = z.infer<typeof routerFundingBundleSchema>;
export type TagRequestBody = z.infer<typeof tagRequestBodySchema>;
export type QuoteRequestBody = z.infer<typeof quoteRequestBodySchema>;
