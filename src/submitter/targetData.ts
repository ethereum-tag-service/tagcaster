/**
 * Target data for a cast: one ETS Target Metadata v0 envelope per input
 * (tagcaster-u4g).
 *
 * Fields written:
 * - title: "@username: <excerpt>", or "Cast by @username" without cast text
 *   (src/utils/castText.ts);
 * - publishedAt: the cast's timestamp, UTC, whole seconds; left out when the
 *   job has no timestamp (rows queued before tagcaster-u4g);
 * - contentType: CAST_CONTENT_TYPE;
 * - semanticType: CAST_SEMANTIC_TYPE.
 * description, image and language are never written.
 *
 * No data is made up. A job without a username gets the empty envelope
 * (version 0, "0x"), which emits no observation and owes no target-data fee.
 * So does a job whose metadata fails the vendored v0 validator.
 *
 * The envelope is built once, before planning and signing. The signed
 * request stores the exact bytes; a rebroadcast never rebuilds them.
 */

import type { Hex } from "viem";
import { buildCastTitle, normalizeUsername } from "../utils/castText.js";
import {
  type TargetMetadataV0,
  encodeTargetMetadataV0,
  validateTargetMetadataV0Bytes,
} from "../vendor/channel-api-types/metadataV0.js";
import {
  EMPTY_TARGET_DATA_ENVELOPE,
  TARGET_DATA_VERSION_METADATA_V0,
  type TargetDataEnvelope,
  validateTargetDataEnvelope,
} from "../vendor/channel-api-types/targetData.js";

/**
 * v0 `contentType` for every cast: the media type of the observed
 * representation, a Farcaster cast message. v0 requires a lowercase
 * type/subtype; this is a vendor-tree name, not an IANA registration.
 */
export const CAST_CONTENT_TYPE = "application/vnd.farcaster.cast";

/**
 * v0 `semanticType` for every cast: the semantic class of the target, as an
 * absolute vocabulary URI (v0 limit 512 UTF-8 bytes).
 */
export const CAST_SEMANTIC_TYPE = "https://schema.org/SocialMediaPosting";

/** What a job must carry for its target data. All optional: older rows have none. */
export interface CastTargetDataSource {
  authorUsername?: string;
  castText?: string;
  /** Unix seconds. */
  castTimestamp?: number;
}

export type CastTargetData =
  | { kind: "metadata"; envelope: TargetDataEnvelope; metadata: TargetMetadataV0 }
  /** Empty envelope. `errors` is set when validation rejected the metadata; it never holds cast text. */
  | { kind: "empty"; envelope: TargetDataEnvelope; reason: "no-username" | "invalid"; errors?: string[] };

// 9999-12-31T23:59:59Z: the last instant the v0 YYYY-MM-DDTHH:mm:ssZ form can hold.
const MAX_PUBLISHED_AT_SECONDS = 253_402_300_799;

/** Unix seconds as the v0 `publishedAt` form (YYYY-MM-DDTHH:mm:ssZ), or undefined when out of range. */
export function formatPublishedAt(unixSeconds: number | undefined): string | undefined {
  if (unixSeconds === undefined || !Number.isInteger(unixSeconds)) return undefined;
  if (unixSeconds < 0 || unixSeconds > MAX_PUBLISHED_AT_SECONDS) return undefined;
  return `${new Date(unixSeconds * 1000).toISOString().slice(0, 19)}Z`;
}

/** The v0 metadata for a cast, or undefined when the job has no usable username. */
export function buildCastMetadata(source: CastTargetDataSource): TargetMetadataV0 | undefined {
  const username = normalizeUsername(source.authorUsername);
  if (!username) return undefined;
  const publishedAt = formatPublishedAt(source.castTimestamp);
  return {
    title: buildCastTitle(username, source.castText),
    contentType: CAST_CONTENT_TYPE,
    semanticType: CAST_SEMANTIC_TYPE,
    ...(publishedAt ? { publishedAt } : {}),
  };
}

const empty = (reason: "no-username" | "invalid", errors?: string[]): CastTargetData => ({
  kind: "empty",
  envelope: { ...EMPTY_TARGET_DATA_ENVELOPE },
  reason,
  ...(errors ? { errors } : {}),
});

/**
 * Build and validate the envelope for one cast. The bytes are checked with
 * the vendored v0 validator (object rules, then the encoded wire bytes) and
 * the envelope with the contract's per-input rules. Any failure returns the
 * empty envelope; this function does not throw.
 */
export function buildCastTargetData(source: CastTargetDataSource): CastTargetData {
  const metadata = buildCastMetadata(source);
  if (!metadata) return empty("no-username");

  let targetData: Hex;
  try {
    targetData = encodeTargetMetadataV0(metadata);
  } catch (error) {
    return empty("invalid", [error instanceof Error ? error.message : String(error)]);
  }

  const bytes = validateTargetMetadataV0Bytes(targetData);
  if (!bytes.valid) return empty("invalid", bytes.errors);

  const envelope: TargetDataEnvelope = { targetDataVersion: TARGET_DATA_VERSION_METADATA_V0, targetData };
  const violations = validateTargetDataEnvelope(envelope);
  if (violations.length > 0) return empty("invalid", violations.map((v) => v.error));

  return { kind: "metadata", envelope, metadata };
}
