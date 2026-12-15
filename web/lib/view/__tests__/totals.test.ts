import { describe, expect, it } from "vitest";
import { exactTagCount, plural, totalsLine, windowNote } from "@/lib/view/totals";

describe("totalsLine", () => {
  const FIRST = 1795828745; // 2026-11-28T01:19:05Z
  const taggers = { windowSize: 1000, complete: false, count: 49 };

  it("states the all-time count of casts and the UTC date of the first record, and no tagger count", () => {
    expect(totalsLine({ recordCount: 4321, firstRecordAt: FIRST, taggers })).toBe("4,321 casts with tags since 28 Nov 2026");
    // 23:59:59 UTC stays on that UTC day whatever the runtime's zone.
    expect(totalsLine({ recordCount: 2, firstRecordAt: 1795910399, taggers })).toBe("2 casts with tags since 28 Nov 2026");
  });
  it("leaves the date out when it is unknown or there are no records", () => {
    expect(totalsLine({ recordCount: 122, firstRecordAt: null, taggers })).toBe("122 casts with tags");
    expect(totalsLine({ recordCount: 0, firstRecordAt: FIRST, taggers })).toBe("0 casts with tags");
  });
  it("uses the singular for one", () => {
    expect(totalsLine({ recordCount: 1, firstRecordAt: FIRST, taggers })).toBe("1 cast with tags since 28 Nov 2026");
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
