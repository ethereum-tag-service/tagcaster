import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CoinBadge, coinTipText } from "../CoinBadge";

describe("CoinBadge", () => {
  it("names the tag, Clanker and the one-coin rule, and not t4.ag", () => {
    const text = coinTipText("#farcaster");
    expect(text).toBe("#farcaster has a TAG coin, launched on Clanker. One coin per hashtag.");
    expect(text).not.toMatch(/t4\.ag/);
  });

  it("is a button described by its tooltip, closed at first", () => {
    const html = renderToStaticMarkup(<CoinBadge display="#farcaster" />);
    const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toContain('<button type="button"');
    expect(html).toContain('aria-expanded="false"');
    expect(describedBy).toBeTruthy();
    expect(html).toContain(`id="${describedBy}" role="tooltip"`);
    expect(html).toContain("TAG coin");
    expect(html).toContain(coinTipText("#farcaster"));
  });
});
