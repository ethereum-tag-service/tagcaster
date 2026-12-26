import { describe, expect, it } from "vitest";
import {
  analyticsEnabled,
  FARCASTER_FEEDBACK_URL,
  FARCASTER_PROFILE_URL,
  NEW_ISSUE_URL,
  SITE_TAGLINE,
  SITE_TITLE,
} from "@/lib/site";

describe("site copy", () => {
  it("names the site and states the tagline", () => {
    expect(SITE_TITLE).toBe("Tagcaster");
    expect(SITE_TAGLINE).toBe("Hashtags on Farcaster, built on ETS");
  });

  it("links the @tagcaster Farcaster profile", () => {
    expect(FARCASTER_PROFILE_URL).toBe("https://farcaster.xyz/tagcaster");
  });

  it("prefills a cast to @tagcaster for feedback", () => {
    expect(FARCASTER_FEEDBACK_URL).toBe("https://farcaster.xyz/~/compose?text=%40tagcaster%20");
  });

  it("sends bug reports and feature requests to the issue chooser", () => {
    expect(NEW_ISSUE_URL).toBe("https://github.com/ethereum-tag-service/tagcaster/issues/new/choose");
  });
});

describe("analytics", () => {
  it("runs on the production deploy only", () => {
    expect(analyticsEnabled("production")).toBe(true);
    expect(analyticsEnabled("preview")).toBe(false);
    expect(analyticsEnabled("development")).toBe(false);
    expect(analyticsEnabled("")).toBe(false);
  });
});
