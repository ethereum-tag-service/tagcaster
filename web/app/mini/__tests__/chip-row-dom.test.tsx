// @vitest-environment happy-dom
//
// The Following pill row's arrows and fades, mounted. happy-dom has no layout: the row's scroll metrics are stubbed.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHIP_ROW_EDGE, ChipRow, rowEdges } from "@/app/mini/ChipRow";

/** Gives the row a layout: `width` visible of `content`, scrolled to `left` (scrollLeft is writable). */
function metrics(row: HTMLElement, { width, content, left = 0 }: { width: number; content: number; left?: number }) {
  let scrollLeft = left;
  Object.defineProperty(row, "clientWidth", { configurable: true, get: () => width });
  Object.defineProperty(row, "scrollWidth", { configurable: true, get: () => content });
  Object.defineProperty(row, "scrollLeft", {
    configurable: true,
    get: () => scrollLeft,
    set: (v: number) => {
      scrollLeft = Math.max(0, Math.min(v, content - width));
    },
  });
  return {
    scrollTo: (v: number) => {
      scrollLeft = v;
      fireEvent.scroll(row);
    },
  };
}

const pills = (n: number) =>
  Array.from({ length: n }, (_, i) => (
    <button key={i} type="button" aria-pressed={i === 0}>
      {i === 0 ? "All" : `#tag${i}`}
    </button>
  ));

function mount(n: number) {
  const view = render(
    <ChipRow className="row" label="Tags you follow" chosen={null}>
      {pills(n)}
    </ChipRow>,
  );
  const row = screen.getByRole("group", { name: "Tags you follow" });
  const [prev, next] = Array.from(view.container.querySelectorAll<HTMLButtonElement>('button[tabindex="-1"]'));
  return { view, row, prev, next };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("rowEdges", () => {
  it("names the ends with more content past them", () => {
    expect(rowEdges({ scrollLeft: 0, clientWidth: 400, scrollWidth: 400 })).toEqual({ start: false, end: false });
    expect(rowEdges({ scrollLeft: 0, clientWidth: 400, scrollWidth: 900 })).toEqual({ start: false, end: true });
    expect(rowEdges({ scrollLeft: 200, clientWidth: 400, scrollWidth: 900 })).toEqual({ start: true, end: true });
    expect(rowEdges({ scrollLeft: 500, clientWidth: 400, scrollWidth: 900 })).toEqual({ start: true, end: false });
    // Sub-pixel slack.
    expect(rowEdges({ scrollLeft: 499.5, clientWidth: 400, scrollWidth: 900 })).toEqual({ start: true, end: false });
  });
});

describe("ChipRow (mounted)", () => {
  it("all pills fit: no arrows, no fades", () => {
    const { row, prev, next } = mount(3);
    metrics(row, { width: 400, content: 400 });
    fireEvent.scroll(row);
    expect(prev.hidden).toBe(true);
    expect(next.hidden).toBe(true);
    expect(row.className).toBe("row " + row.className.split(" ")[1]);
  });

  it("the arrows and fades follow the scroll position", () => {
    const { row, prev, next } = mount(12);
    const m = metrics(row, { width: 400, content: 1200 });
    fireEvent.scroll(row);
    expect([prev.hidden, next.hidden]).toEqual([true, false]);
    const classes = () => row.className.split(" ").length;
    expect(classes()).toBe(3);
    m.scrollTo(300);
    expect([prev.hidden, next.hidden]).toEqual([false, false]);
    expect(classes()).toBe(4);
    m.scrollTo(800);
    expect([prev.hidden, next.hidden]).toEqual([false, true]);
    expect(classes()).toBe(3);
  });

  it("the arrows are out of the tab order and hidden from assistive tech", () => {
    const { prev, next } = mount(12);
    for (const b of [prev, next]) {
      expect(b.tabIndex).toBe(-1);
      expect(b.getAttribute("aria-hidden")).toBe("true");
    }
    expect(screen.queryByRole("button", { name: "›" })).toBeNull();
  });

  it("a click scrolls the row (not the page) by most of its width, smoothly unless reduced motion is asked for", () => {
    const { row, prev, next } = mount(12);
    metrics(row, { width: 400, content: 1200, left: 300 });
    fireEvent.scroll(row);
    const scrollTo = vi.fn();
    row.scrollTo = scrollTo as unknown as typeof row.scrollTo;
    const pageScroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    fireEvent.click(next);
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 300 + 320, behavior: "smooth" });
    const matchMedia = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce") }) as MediaQueryList) as typeof window.matchMedia;
    try {
      fireEvent.click(prev);
      // Clamped at the start.
      expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "auto" });
    } finally {
      window.matchMedia = matchMedia;
    }
    expect(pageScroll).not.toHaveBeenCalled();
  });

  it("pills added or removed update the arrows", async () => {
    const { view, row, next } = mount(3);
    const m = { content: 400 };
    Object.defineProperty(row, "clientWidth", { configurable: true, get: () => 400 });
    Object.defineProperty(row, "scrollWidth", { configurable: true, get: () => m.content });
    fireEvent.scroll(row);
    expect(next.hidden).toBe(true);
    m.content = 1000;
    view.rerender(
      <ChipRow className="row" label="Tags you follow" chosen={null}>
        {pills(12)}
      </ChipRow>,
    );
    await waitFor(() => expect(next.hidden).toBe(false));
    m.content = 400;
    view.rerender(
      <ChipRow className="row" label="Tags you follow" chosen={null}>
        {pills(3)}
      </ChipRow>,
    );
    await waitFor(() => expect(next.hidden).toBe(true));
  });

  it("a focused pill under the right end is scrolled clear of it", () => {
    const { row } = mount(12);
    metrics(row, { width: 400, content: 1200 });
    const scrollTo = vi.fn();
    row.scrollTo = scrollTo as unknown as typeof row.scrollTo;
    const pill = screen.getByRole("button", { name: "#tag5" });
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue({ left: 0, right: 400 } as DOMRect);
    vi.spyOn(pill, "getBoundingClientRect").mockReturnValue({ left: 340, right: 420 } as DOMRect);
    pill.focus();
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 420 - (400 - CHIP_ROW_EDGE), behavior: "smooth" });
  });
});
