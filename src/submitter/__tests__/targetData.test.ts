import { hexToString } from "viem";
import { describe, expect, it } from "vitest";
import {
  classifyTargetData,
  encodeTargetMetadataV0,
  validateTargetMetadataV0Bytes,
  validateTargetMetadataV0Object,
} from "../../vendor/channel-api-types/metadataV0.js";
import {
  MAX_TARGET_DATA_BYTES_PER_INPUT,
  hashTargetData,
  targetDataByteLength,
  validateTargetDataEnvelope,
} from "../../vendor/channel-api-types/targetData.js";
import {
  CAST_CONTENT_TYPE,
  CAST_SEMANTIC_TYPE,
  buildCastMetadata,
  buildCastTargetData,
  formatPublishedAt,
} from "../targetData.js";

// 2026-12-01T12:34:56Z
const CAST_TIME = 1_796_128_496;

describe("formatPublishedAt", () => {
  it("formats Unix seconds as YYYY-MM-DDTHH:mm:ssZ", () => {
    expect(formatPublishedAt(CAST_TIME)).toBe("2026-12-01T12:34:56Z");
    expect(formatPublishedAt(0)).toBe("1970-01-01T00:00:00Z");
    expect(formatPublishedAt(253_402_300_799)).toBe("9999-12-31T23:59:59Z");
  });

  it("is undefined for a missing, fractional, negative or out-of-range value", () => {
    expect(formatPublishedAt(undefined)).toBeUndefined();
    expect(formatPublishedAt(1.5)).toBeUndefined();
    expect(formatPublishedAt(Number.NaN)).toBeUndefined();
    expect(formatPublishedAt(-1)).toBeUndefined();
    expect(formatPublishedAt(253_402_300_800)).toBeUndefined();
  });

  it("every formatted value passes the v0 validator", () => {
    for (const t of [0, 1, CAST_TIME, 1_609_459_200, 253_402_300_799]) {
      const publishedAt = formatPublishedAt(t) as string;
      expect(validateTargetMetadataV0Object({ publishedAt }).valid).toBe(true);
    }
  });
});

describe("buildCastMetadata", () => {
  it("writes title, publishedAt, contentType and semanticType, and nothing else", () => {
    expect(buildCastMetadata({ authorUsername: "alice", castText: "gm frens #ets", castTimestamp: CAST_TIME })).toEqual({
      title: "@alice: gm frens #ets",
      publishedAt: "2026-12-01T12:34:56Z",
      contentType: "application/vnd.farcaster.cast",
      semanticType: "https://schema.org/SocialMediaPosting",
    });
  });

  it("uses the fallback title when the job has a username but no text", () => {
    expect(buildCastMetadata({ authorUsername: "alice", castTimestamp: CAST_TIME })).toEqual({
      title: "Cast by @alice",
      publishedAt: "2026-12-01T12:34:56Z",
      contentType: CAST_CONTENT_TYPE,
      semanticType: CAST_SEMANTIC_TYPE,
    });
  });

  it("leaves publishedAt out when the job has no timestamp (rows queued before tagcaster-u4g)", () => {
    expect(buildCastMetadata({ authorUsername: "alice" })).toEqual({
      title: "Cast by @alice",
      contentType: CAST_CONTENT_TYPE,
      semanticType: CAST_SEMANTIC_TYPE,
    });
  });

  it("the fixed semanticType is the exact schema.org URI, a valid v0 semanticType within 512 bytes", () => {
    expect(CAST_SEMANTIC_TYPE).toBe("https://schema.org/SocialMediaPosting");
    expect(new TextEncoder().encode(CAST_SEMANTIC_TYPE).length).toBeLessThanOrEqual(512);
    expect(validateTargetMetadataV0Object({ semanticType: CAST_SEMANTIC_TYPE }).valid).toBe(true);
  });

  it("is undefined without a usable username", () => {
    expect(buildCastMetadata({ castText: "gm", castTimestamp: CAST_TIME })).toBeUndefined();
    expect(buildCastMetadata({ authorUsername: "!1234", castText: "gm" })).toBeUndefined();
    expect(buildCastMetadata({ authorUsername: "", castText: "gm" })).toBeUndefined();
  });

  it("the fixed contentType is a valid v0 contentType", () => {
    expect(validateTargetMetadataV0Object({ contentType: CAST_CONTENT_TYPE }).valid).toBe(true);
  });
});

describe("buildCastTargetData", () => {
  it("round trip: the envelope bytes decode to the metadata and pass the vendored validator", () => {
    const built = buildCastTargetData({ authorUsername: "alice", castText: "gm frens #ets", castTimestamp: CAST_TIME });
    if (built.kind !== "metadata") throw new Error("expected metadata");

    expect(built.envelope.targetDataVersion).toBe(1);
    // Compact JSON with keys in code-point order, as the vendored encoder writes it.
    expect(hexToString(built.envelope.targetData as `0x${string}`)).toBe(
      '{"contentType":"application/vnd.farcaster.cast","publishedAt":"2026-12-01T12:34:56Z","semanticType":"https://schema.org/SocialMediaPosting","title":"@alice: gm frens #ets"}',
    );
    expect(built.metadata.semanticType).toBe("https://schema.org/SocialMediaPosting");
    expect(built.envelope.targetData).toBe(encodeTargetMetadataV0(built.metadata));

    const validation = validateTargetMetadataV0Bytes(built.envelope.targetData);
    expect(validation).toEqual({ valid: true, metadata: built.metadata });
    expect(classifyTargetData(built.envelope.targetDataVersion, built.envelope.targetData)).toEqual({
      classification: "valid",
    });
    expect(validateTargetDataEnvelope(built.envelope)).toEqual([]);
  });

  it("is deterministic: the same job gives the same bytes and hash", () => {
    const source = { authorUsername: "alice", castText: "gm 🎉 frens", castTimestamp: CAST_TIME };
    const a = buildCastTargetData(source);
    const b = buildCastTargetData({ ...source });
    expect(b.envelope).toEqual(a.envelope);
    expect(hashTargetData(b.envelope.targetData)).toBe(hashTargetData(a.envelope.targetData));
  });

  it("round trips multibyte text, quotes and backslashes", () => {
    const castText = 'she said "gm" \\o/ 漢字 🎉 #ets';
    const built = buildCastTargetData({ authorUsername: "alice.eth", castText, castTimestamp: CAST_TIME });
    if (built.kind !== "metadata") throw new Error("expected metadata");
    const decoded = JSON.parse(hexToString(built.envelope.targetData as `0x${string}`));
    expect(decoded.title).toBe(`@alice.eth: ${castText}`);
    expect(validateTargetMetadataV0Bytes(built.envelope.targetData).valid).toBe(true);
  });

  it("stays valid and small for hostile or very long text", () => {
    const texts = [
      "x".repeat(5000),
      "🎉".repeat(2000),
      '"'.repeat(1000),
      "\\".repeat(1000),
      "a\u0000b\u0001c\u202ed\u2028e\u2029f",
      "\ud83d lone surrogate \udc00",
      `a${"\u0301".repeat(500)}`,
      "\n\n\n",
    ];
    for (const castText of texts) {
      const built = buildCastTargetData({ authorUsername: "a".repeat(64), castText, castTimestamp: CAST_TIME });
      expect(built.kind).toBe("metadata");
      expect(validateTargetMetadataV0Bytes(built.envelope.targetData).valid).toBe(true);
      expect(targetDataByteLength(built.envelope.targetData)).toBeLessThan(MAX_TARGET_DATA_BYTES_PER_INPUT / 2);
    }
  });

  it("no username: the empty envelope (version 0, '0x')", () => {
    const built = buildCastTargetData({ castText: "gm", castTimestamp: CAST_TIME });
    expect(built).toEqual({ kind: "empty", reason: "no-username", envelope: { targetDataVersion: 0, targetData: "0x" } });
    // No bytes at all: semanticType is not written on the empty envelope.
    expect(hexToString(built.envelope.targetData as `0x${string}`)).toBe("");
    expect("metadata" in built).toBe(false);
    expect(validateTargetDataEnvelope(built.envelope)).toEqual([]);
    expect(classifyTargetData(0, "0x")).toEqual({ classification: "none" });
  });

  it("username but no text or timestamp (queued before migration 0004): fallback title with semanticType, still a valid envelope", () => {
    const built = buildCastTargetData({ authorUsername: "alice" });
    if (built.kind !== "metadata") throw new Error("expected metadata");
    expect(built.metadata).toEqual({
      title: "Cast by @alice",
      contentType: CAST_CONTENT_TYPE,
      semanticType: "https://schema.org/SocialMediaPosting",
    });
    expect(JSON.parse(hexToString(built.envelope.targetData as `0x${string}`)).semanticType).toBe(
      "https://schema.org/SocialMediaPosting",
    );
    expect(validateTargetMetadataV0Bytes(built.envelope.targetData).valid).toBe(true);
  });

  it("does not hand out the shared empty-envelope object", () => {
    const a = buildCastTargetData({});
    const b = buildCastTargetData({});
    expect(a.envelope).not.toBe(b.envelope);
  });
});
