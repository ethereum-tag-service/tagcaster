import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { authDomains, isAuthDomain } from "@/lib/auth/config";

describe("authDomains", () => {
  it("is the site URL's host", () => {
    expect(authDomains({}, "https://tagcaster.app")).toEqual(["tagcaster.app"]);
    expect(authDomains({}, "https://dev.tagcaster.app/")).toEqual(["dev.tagcaster.app"]);
    expect(authDomains({}, "https://tagcaster-web-abc123.vercel.app")).toEqual(["tagcaster-web-abc123.vercel.app"]);
  });

  it("adds TAGCASTER_AUTH_DOMAINS entries, trimmed, lowercased and without duplicates", () => {
    const env = { TAGCASTER_AUTH_DOMAINS: " Preview.Tagcaster.app , tagcaster.app,,localhost:3000 " };
    expect(authDomains(env, "https://tagcaster.app")).toEqual(["tagcaster.app", "preview.tagcaster.app", "localhost:3000"]);
  });

  it("leaves out entries that are not bare hostnames, naming them in a warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = { TAGCASTER_AUTH_DOMAINS: "https://a.example,*.example,a.example/path,user@a.example,b.example" };
    expect(authDomains(env, "https://tagcaster.app")).toEqual(["tagcaster.app", "b.example"]);
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it("has no entry for a site URL that does not parse", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(authDomains({}, "not a url")).toEqual([]);
  });
});

describe("isAuthDomain", () => {
  it.each(["tagcaster.app", "dev.tagcaster.app", "localhost", "localhost:3000", "a-b.example"])("accepts %s", (d) => {
    expect(isAuthDomain(d)).toBe(true);
  });

  it.each(["", "https://tagcaster.app", "tagcaster.app/", "*.tagcaster.app", "-a.example", "a..example", "A.example"])(
    "refuses %j",
    (d) => {
      expect(isAuthDomain(d)).toBe(false);
    },
  );
});
