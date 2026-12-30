import { afterEach, describe, expect, it } from "vitest";
import { dateFromUnixSeconds, formatRelative, parseIso, safeHttpUrl } from "@/components/cast-card/format";

describe("formatRelative", () => {
  const now = Date.parse("2026-12-30T12:00:00Z");
  const ago = (seconds: number) => new Date(now - seconds * 1000);
  it.each([
    [-30, "now"],
    [0, "now"],
    [59, "now"],
    [60, "1m"],
    [12 * 60 + 30, "12m"],
    [3600, "1h"],
    [23 * 3600 + 3599, "23h"],
    [86_400, "1d"],
    [6 * 86_400, "6d"],
    [7 * 86_400, "23 Dec 2026"],
  ])("%i seconds ago: %s", (seconds, expected) => {
    expect(formatRelative(ago(seconds), now)).toBe(expected);
  });
});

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
