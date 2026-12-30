import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The delete control's red (--tc-danger): red text on the outlined button and the page, white text on the solid
// Delete button. WCAG AA for normal text is 4.5:1.

const css = readFileSync(path.resolve(__dirname, "../../globals.css"), "utf8");

function token(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css);
  if (!match) throw new Error(`--${name} is not a 6-digit hex color in globals.css`);
  return match[1];
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("--tc-danger contrast", () => {
  it("is the mockup's red", () => {
    expect(token("tc-danger").toLowerCase()).toBe("#b42318");
  });

  it.each([
    ["red text on the button (--tc-card)", "tc-danger", "tc-card"],
    ["red text on the page (--tc-ground)", "tc-danger", "tc-ground"],
    ["white text on the hover red", "tc-danger-hover", null],
  ])("%s is at least 4.5:1", (_, fg, bg) => {
    expect(contrast(token(fg), bg ? token(bg) : "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("white text on the solid Delete button is at least 4.5:1", () => {
    expect(contrast("#ffffff", token("tc-danger"))).toBeGreaterThanOrEqual(4.5);
  });
});
