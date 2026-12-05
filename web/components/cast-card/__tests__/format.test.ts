import { afterEach, describe, expect, it } from "vitest";
import { dateFromUnixSeconds, parseIso, safeHttpUrl } from "@/components/cast-card/format";

const originalTz = process.env.TZ;

afterEach(() => {
  process.env.TZ = originalTz;
});

describe("parseIso", () => {
  it("reads a date-time without a zone as UTC, whatever the runtime zone", () => {
    for (const tz of ["UTC", "America/New_York", "Asia/Kolkata"]) {
      process.env.TZ = tz;
      expect(parseIso("2026-11-28T04:53:00")?.toISOString()).toBe("2026-11-28T04:53:00.000Z");
      expect(parseIso("2026-11-28 04:53:00.250")?.toISOString()).toBe("2026-11-28T04:53:00.250Z");
    }
  });

  it("keeps an explicit Z or offset", () => {
    expect(parseIso("2026-11-28T04:53:00Z")?.toISOString()).toBe("2026-11-28T04:53:00.000Z");
    expect(parseIso("2026-11-28T06:53:00+02:00")?.toISOString()).toBe("2026-11-28T04:53:00.000Z");
    expect(parseIso("2026-11-28T00:53:00-0400")?.toISOString()).toBe("2026-11-28T04:53:00.000Z");
  });

  it("returns null for invalid input", () => {
    expect(parseIso("")).toBeNull();
    expect(parseIso("not a date")).toBeNull();
  });
});

describe("dateFromUnixSeconds", () => {
  it("converts valid seconds", () => {
    expect(dateFromUnixSeconds(1795838700)?.toISOString()).toBe("2026-11-28T04:05:00.000Z");
  });

  it("returns null for NaN, infinities and out-of-range values", () => {
    expect(dateFromUnixSeconds(Number.NaN)).toBeNull();
    expect(dateFromUnixSeconds(Number.POSITIVE_INFINITY)).toBeNull();
    expect(dateFromUnixSeconds(1e20)).toBeNull();
  });
});

describe("safeHttpUrl", () => {
  it("accepts absolute http(s) only", () => {
    expect(safeHttpUrl("https://a.example/x")).toBe("https://a.example/x");
    expect(safeHttpUrl("http://a.example")).toBe("http://a.example/");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("/relative")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});
