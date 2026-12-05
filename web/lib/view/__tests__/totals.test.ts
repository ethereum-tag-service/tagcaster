import { describe, expect, it } from "vitest";
import { exactTagCount, plural, totalsLine, windowNote } from "@/lib/view/totals";

describe("totalsLine", () => {
  it("states records and taggers when the window is complete", () => {
    expect(totalsLine({ recordCount: 122, taggers: { windowSize: 122, complete: true, count: 49 } })).toBe(
      "122 records · 49 taggers",
    );
  });
  it("says the tagger count is for the window when it is not complete", () => {
    expect(totalsLine({ recordCount: 4321, taggers: { windowSize: 1000, complete: false, count: 49 } })).toBe(
      "4,321 records · 49 taggers in the last 1,000 records",
    );
  });
  it("uses the singular for one", () => {
    expect(totalsLine({ recordCount: 1, taggers: { windowSize: 1, complete: true, count: 1 } })).toBe(
      "1 record · 1 tagger",
    );
    expect(totalsLine({ recordCount: 0, taggers: { windowSize: 0, complete: true, count: 0 } })).toBe(
      "0 records · 0 taggers",
    );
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
