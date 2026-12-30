// @vitest-environment happy-dom
//
// The mini home's place in its history entry (tagcaster-88r.47): merged with other state, bounded, and harmless when
// history is blocked.

import { afterEach, describe, expect, it, vi } from "vitest";
import { HOME_PLACE_KEY, MAX_LIST_OFFSET, MAX_QUERY_LENGTH, MAX_SHOWN, readHomePlace, writeHomePlace } from "@/lib/mini/home-place";

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("home place", () => {
  it("nothing kept: {}", () => {
    expect(readHomePlace()).toEqual({});
  });

  it("writes merge into this entry's state and keep other keys (Next.js's own)", () => {
    window.history.replaceState({ __NA: true, other: 1 }, "", "/mini");
    writeHomePlace({ shown: 70 });
    writeHomePlace({ tab: "top" });
    writeHomePlace({ listOffset: 1234.4 });
    expect(window.history.state).toMatchObject({ __NA: true, other: 1 });
    expect(readHomePlace()).toEqual({ shown: 70, tab: "top", listOffset: 1234 });
    expect(window.location.pathname).toBe("/mini");
  });

  it("a url replaces the entry's URL too", () => {
    window.history.replaceState(null, "", "/mini?tab=top&x=1");
    writeHomePlace({ tab: "top" }, "/mini?x=1");
    expect(window.location.pathname + window.location.search).toBe("/mini?x=1");
    expect(readHomePlace().tab).toBe("top");
  });

  it("values read back are checked and bounded", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "70", null, MAX_SHOWN + 1, 0]) {
      window.history.replaceState({ [HOME_PLACE_KEY]: { shown: bad } }, "");
      expect(readHomePlace().shown).toBeUndefined();
    }
    for (const bad of [Number.NaN, "5", MAX_LIST_OFFSET + 1, -MAX_LIST_OFFSET - 1, Number.NEGATIVE_INFINITY]) {
      window.history.replaceState({ [HOME_PLACE_KEY]: { listOffset: bad } }, "");
      expect(readHomePlace().listOffset).toBeUndefined();
    }
    // The list can start below the top of the screen: a negative offset is a real place.
    window.history.replaceState({ [HOME_PLACE_KEY]: { listOffset: -250.4 } }, "");
    expect(readHomePlace().listOffset).toBe(-250);
    window.history.replaceState({ [HOME_PLACE_KEY]: { tab: "Top", shown: 120.6, listOffset: 0 } }, "");
    expect(readHomePlace()).toEqual({ shown: 121, listOffset: 0 });
    window.history.replaceState({ [HOME_PLACE_KEY]: "70" }, "");
    expect(readHomePlace()).toEqual({});
  });

  it("the tag search (tagcaster-88r.49): kept as typed, up to MAX_QUERY_LENGTH; anything else is dropped", () => {
    writeHomePlace({ query: " #Bit" });
    expect(readHomePlace()).toEqual({ query: " #Bit" });
    writeHomePlace({ query: undefined });
    expect(readHomePlace()).toEqual({});
    expect(MAX_QUERY_LENGTH).toBe(100);
    window.history.replaceState({ [HOME_PLACE_KEY]: { query: "a".repeat(MAX_QUERY_LENGTH) } }, "");
    expect(readHomePlace().query).toHaveLength(MAX_QUERY_LENGTH);
    for (const bad of ["", "a".repeat(MAX_QUERY_LENGTH + 1), 5, null, ["bit"], { q: "bit" }]) {
      window.history.replaceState({ [HOME_PLACE_KEY]: { query: bad, shown: 70 } }, "");
      expect(readHomePlace()).toEqual({ shown: 70 });
    }
  });

  it("blocked history (reads and writes throw): {} and no error", () => {
    vi.spyOn(window.history, "state", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(window.history, "replaceState").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(readHomePlace()).toEqual({});
    expect(() => writeHomePlace({ shown: 70 }, "/mini")).not.toThrow();
  });
});
