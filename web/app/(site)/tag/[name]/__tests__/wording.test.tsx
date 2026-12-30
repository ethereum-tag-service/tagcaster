// Tag page wording says casts, not records (owner-approved, tagcaster-88r.48). "Record" stays only where it means
// the onchain entry (the cast card's notes, the deleted-casts notice).

import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/tag/base" as string | null }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { TagNotFoundMessage } from "../TagNotFoundMessage";

const web = path.resolve(__dirname, "../../../../..");
const source = (file: string) => readFileSync(path.join(web, file), "utf8");

describe("tag page wording", () => {
  it("tag not found: 'No Tagcaster casts for #x.', or for this tag without a name", () => {
    nav.pathname = "/tag/base";
    expect(renderToStaticMarkup(<TagNotFoundMessage />)).toContain("No Tagcaster casts for #base.");
    nav.pathname = null;
    expect(renderToStaticMarkup(<TagNotFoundMessage />)).toContain("No Tagcaster casts for this tag.");
  });

  it("the empty feed on the site and mini tag pages: 'No Tagcaster casts for #X.'", () => {
    for (const file of ["app/(site)/tag/[name]/page.tsx", "app/mini/tag/[name]/page.tsx"]) {
      const text = source(file);
      expect(text).toContain("emptyCopy={`No Tagcaster casts for ${display}.`}");
      expect(text).not.toMatch(/Tagcaster records/);
    }
  });

  it("the site tag page's stats: 'Casts', once, beside the other labels", () => {
    const labels = [...source("app/(site)/tag/[name]/page.tsx").matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1]);
    expect(labels).toContain("Casts");
    expect(labels).not.toContain("Records");
    expect(new Set(labels).size).toBe(labels.length);
  });
});
