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

  it("the end reached under the pointer: the arrow stays, inert, until the pointer leaves; then it is gone", () => {
    const { row, prev, next } = mount(12);
    const m = metrics(row, { width: 400, content: 1200, left: 700 });
    fireEvent.scroll(row);
    const scrollTo = vi.fn();
    row.scrollTo = scrollTo as unknown as typeof row.scrollTo;
    fireEvent.pointerEnter(next);
    m.scrollTo(800);
    expect(next.hidden).toBe(false);
    expect(next.className.split(" ")).toHaveLength(3);
    for (let i = 0; i < 10; i++) fireEvent.click(next);
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.pointerLeave(next);
    expect(next.hidden).toBe(true);
    // The other arrow is unaffected, and works.
    expect(prev.hidden).toBe(false);
    fireEvent.click(prev);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("an arrow with more to scroll is not held: hovering it changes nothing", () => {
    const { row, next } = mount(12);
    metrics(row, { width: 400, content: 1200, left: 300 });
    fireEvent.scroll(row);
    fireEvent.pointerEnter(next);
    expect(next.className.split(" ")).toHaveLength(2);
    fireEvent.pointerLeave(next);
    expect(next.hidden).toBe(false);
  });

  it("the pressed pill put back out of view (a failed unfollow) is scrolled into view; focus stays where it is", async () => {
    const row12 = (withPressed: boolean) => (
      <ChipRow className="row" label="Tags you follow" chosen="tag11">
        <button type="button" aria-pressed={false}>
          All
        </button>
        {Array.from({ length: 10 }, (_, i) => (
          <button key={i} type="button" aria-pressed={false}>{`#tag${i + 1}`}</button>
        ))}
        {withPressed ? (
          <span key="tag11">
            <button type="button" aria-pressed>
              #tag11
            </button>
          </span>
        ) : null}
      </ChipRow>
    );
    const view = render(row12(true));
    const row = screen.getByRole("group", { name: "Tags you follow" });
    metrics(row, { width: 400, content: 1300 });
    const scrollTo = vi.fn();
    row.scrollTo = scrollTo as unknown as typeof row.scrollTo;
    // The row is 400 wide; #tag11's pill sits far to the right, out of view.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this === row) return { left: 0, right: 400 } as DOMRect;
      if (this.tagName === "SPAN" && this.textContent === "#tag11") return { left: 1100, right: 1180 } as DOMRect;
      return { left: 0, right: 0 } as DOMRect;
    });
    const other = screen.getByRole("button", { name: "#tag2" });
    other.focus();
    scrollTo.mockClear();

    view.rerender(row12(false));
    view.rerender(row12(true));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ left: 1180 - (400 - CHIP_ROW_EDGE), behavior: "smooth" }));
    expect(document.activeElement).toBe(other);
  });
});
