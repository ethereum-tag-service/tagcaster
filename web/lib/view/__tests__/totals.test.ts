import { describe, expect, it } from "vitest";
import { exactTagCount, plural, totalsStats, windowNote } from "@/lib/view/totals";

describe("totalsStats", () => {
  const FIRST = 1795828745; // 2026-11-28T01:19:05Z
  const taggers = { windowSize: 1000, complete: false, count: 49 };
  const day = { count: 143, atLeast: false };

  it("gives the last 24 hours and the all-time count with the UTC date of the first record", () => {
    expect(totalsStats({ recordCount: 4321, firstRecordAt: FIRST, last24h: day, taggers })).toEqual({
      last24h: { value: "143", label: "Last 24 hours", detail: null },
      allTime: { value: "4,321", label: "All time", detail: "since 28 Nov 2026" },
    });
    // 23:59:59 UTC stays on that UTC day whatever the runtime's zone.
    expect(totalsStats({ recordCount: 2, firstRecordAt: 1795910399, last24h: day, taggers }).allTime.detail).toBe(
      "since 28 Nov 2026",
    );
  });
  it("marks a 24-hour count that filled the window as a lower bound", () => {
    expect(totalsStats({ recordCount: 9000, firstRecordAt: FIRST, last24h: { count: 1000, atLeast: true }, taggers }).last24h.value).toBe(
      "1,000+",
    );
  });
  it("leaves the date out when it is unknown or there are no records", () => {
    expect(totalsStats({ recordCount: 122, firstRecordAt: null, last24h: day, taggers }).allTime.detail).toBeNull();
    const empty = totalsStats({ recordCount: 0, firstRecordAt: FIRST, last24h: { count: 0, atLeast: false }, taggers });
    expect(empty.allTime).toEqual({ value: "0", label: "All time", detail: null });
    expect(empty.last24h.value).toBe("0");
  });
});

describe("windowNote", () => {
  it("is null for a complete window", () => {
    expect(windowNote({ windowSize: 122, complete: true })).toBeNull();
  });
  it("names the window size otherwise", () => {
    expect(windowNote({ windowSize: 1000, complete: false })).toBe("In the last 1,000 records");
  });
});

describe("plural", () => {
  it("formats the number", () => {
    expect(plural(1, "cast", "casts")).toBe("1 cast");
    expect(plural(12345, "cast", "casts")).toBe("12,345 casts");
  });
});

describe("exactTagCount", () => {
  const tags = [
    { id: "16", recordCount: 4 },
    { id: "20", recordCount: 1 },
  ];
  it("returns the count when the window is complete", () => {
    expect(exactTagCount({ windowSize: 122, complete: true, tags }, "16")).toBe(4);
  });
  it("is null when the window is not complete", () => {
    expect(exactTagCount({ windowSize: 1000, complete: false, tags }, "16")).toBeNull();
  });
  it("is null for a tag outside the list", () => {
    expect(exactTagCount({ windowSize: 122, complete: true, tags }, "99")).toBeNull();
  });
});
