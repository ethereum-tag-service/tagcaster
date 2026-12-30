import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CastCard, CastCardSkeleton, type CastCardProps, type Embed } from "@/components/cast-card";

const TAGGER = "0x4b97c1a2d3e4f5a6b7c8d9e0f1a2b3c4d5e64506";

function props(overrides: Partial<CastCardProps> = {}): CastCardProps {
  return {
    tags: [
      { machineName: "whatchannelshouldicastthisin", display: "#WhatChannelShouldICastThisIn" },
      { machineName: "hashtags", display: "Hashtags" },
    ],
    tagger: TAGGER,
    recordTime: 1795838700, // 2026-11-28T04:05:00Z
    links: {
      etscan: "https://etscan.example/record/1",
      tx: "https://sepolia.basescan.org/tx/0xabc",
      farcaster: "https://farcaster.xyz/yerbearserker/0x2c33f80f",
    },
    tagHref: (m) => `/tag/${m}`,
    taggerHref: `/tagger/${TAGGER}`,
    cast: {
      state: "found",
      author: { username: "yerbearserker", displayName: "yerbearserker.base.eth 🏛️", pfpUrl: "https://i.example/pfp.png" },
      text: "@borodutch  Can you add a button?\n\n#WhatChannelShouldICastThisIn? #Hashtags! #notonchain https://example.com/x.",
      timestamp: "2026-11-28T04:53:00.000Z",
      embeds: [],
    },
    ...overrides,
  };
}

const render = (p: CastCardProps) => renderToStaticMarkup(<CastCard {...p} />);
const count = (html: string, needle: string) => html.split(needle).length - 1;

function withEmbeds(embeds: Embed[]): CastCardProps {
  const base = props();
  if (base.cast.state !== "found") throw new Error("fixture");
  return { ...base, cast: { ...base.cast, embeds } };
}

describe("CastCard found", () => {
  const html = render(props());

  it("renders an article with author header and time", () => {
    expect(html.startsWith("<article")).toBe(true);
    expect(html).toContain('data-state="found"');
    expect(html).toContain('<img class="');
    expect(html).toMatch(/<img[^>]+src="https:\/\/i.example\/pfp.png"[^>]+alt=""[^>]+loading="lazy"/);
    expect(html).toMatch(new RegExp(`href="/tagger/${TAGGER}" id="[^"]+">yerbearserker.base.eth 🏛️</a>`));
    expect(html).toContain('>@yerbearserker</span>');
    expect(count(html, `href="/tagger/${TAGGER}"`)).toBe(1);
    expect(html).toContain('<time dateTime="2026-11-28T04:53:00.000Z">28 Nov 2026, 04:53 UTC</time>');
  });

  it("names the article by the author display name", () => {
    const labelledBy = html.match(/^<article aria-labelledby="([^"]+)"/)?.[1];
    expect(labelledBy).toBeTruthy();
    expect(html).toContain(`id="${labelledBy}">yerbearserker.base.eth 🏛️</a>`);
  });

  it("adds a hidden new-tab note to every target=_blank link", () => {
    const blank = html.match(/<a [^>]*target="_blank"[^>]*>.*?<\/a>/g) ?? [];
    expect(blank.length).toBeGreaterThanOrEqual(6); // mention, URL, time, Tagscan, Tx, Farcaster
    for (const link of blank) expect(link).toContain(" (opens in new tab)</span>");
  });

  it("links only onchain hashtags, without trailing punctuation", () => {
    expect(html).toContain('href="/tag/whatchannelshouldicastthisin">#WhatChannelShouldICastThisIn</a>?');
    expect(html).toContain('href="/tag/hashtags">#Hashtags</a>!');
    expect(html).toContain(" #notonchain ");
    expect(html).not.toContain("/tag/notonchain");
  });

  it("links URLs and mentions as external ugc links", () => {
    expect(html).toMatch(
      /<a href="https:\/\/example.com\/x" target="_blank" rel="noopener noreferrer nofollow ugc">https:\/\/example.com\/x<span[^>]*> \(opens in new tab\)<\/span><\/a>\./,
    );
    expect(html).toMatch(/href="https:\/\/farcaster.xyz\/borodutch" target="_blank" rel="noopener noreferrer nofollow ugc">@borodutch<span/);
  });

  it("renders the footer chips and external links", () => {
    expect(html).toContain("Tagged onchain");
    expect(html).toMatch(/href="\/tag\/hashtags">#Hashtags<\/a><\/li>/);
    expect(html).toContain('href="https://etscan.example/record/1" target="_blank" rel="noopener noreferrer">Tagscan<span aria-hidden="true"> ↗</span><span');
    expect(html).toContain('href="https://sepolia.basescan.org/tx/0xabc"');
    expect(html).toContain(">Farcaster<span");
  });

  it("falls back to an initial when there is no pfp", () => {
    const base = props();
    if (base.cast.state !== "found") throw new Error("fixture");
    const out = render({ ...base, cast: { ...base.cast, author: { ...base.cast.author, pfpUrl: null } } });
    expect(out).not.toContain("<img");
    expect(out).toMatch(/aria-hidden="true">Y<\/span>/);
  });

  it("marks stale casts with data-stale only", () => {
    const base = props();
    if (base.cast.state !== "found") throw new Error("fixture");
    const out = render({ ...base, cast: { ...base.cast, stale: true } });
    expect(out).toContain('data-stale="true"');
    expect(html).not.toContain("data-stale");
  });

  it("omits the Farcaster link when null", () => {
    const out = render(props({ links: { etscan: "https://e.example", tx: "https://t.example", farcaster: null } }));
    expect(out).not.toContain(">Farcaster<");
    expect(out).toContain(">Tagscan<");
    expect(out).toContain(">Tx<");
    // The cast time is not linked when there is no Farcaster URL.
    expect(out).not.toMatch(/<a[^>]*><time/);
    expect(render(props())).toMatch(/<a[^>]+href="https:\/\/farcaster.xyz\/yerbearserker\/0x2c33f80f"[^>]*><time/);
  });

  it("omits null etscan and tx links", () => {
    const out = render(props({ links: { etscan: null, tx: null, farcaster: "https://f.example/c" } }));
    expect(out).not.toContain(">Tagscan<");
    expect(out).not.toContain(">Tx<");
    expect(out).toContain(">Farcaster<");
  });

  it("omits footer and time links that are not http(s)", () => {
    const out = render(
      props({ links: { etscan: "javascript:alert(1)", tx: "/relative/tx", farcaster: "data:text/html,hi" } }),
    );
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("data:text");
    expect(out).not.toContain("/relative/tx");
    expect(out).not.toMatch(/>(Tagscan|Tx|Farcaster)</);
    expect(out).not.toMatch(/<a[^>]*><time/);
    expect(out).toContain("<time");
  });

  it("de-duplicates tag chips by machine name", () => {
    const out = render(
      props({
        tags: [
          { machineName: "hashtags", display: "#Hashtags" },
          { machineName: "hashtags", display: "#hashtags" },
          { machineName: "HASHTAGS", display: "#HASHTAGS" },
        ],
      }),
    );
    expect(count(out, "<li>")).toBe(1);
  });

  it("marks a tag that has a TAG coin, and only that tag", () => {
    const out = render(
      props({
        tags: [
          { machineName: "bitcoin", display: "#bitcoin", hasCoin: true },
          { machineName: "hashtags", display: "#Hashtags", hasCoin: false },
        ],
      }),
    );
    expect(count(out, 'title="Has a TAG coin"')).toBe(1);
    expect(count(out, "<svg")).toBe(1);
    expect(out).toContain('<span class="sr-only">, has a tag coin</span>');
    expect(out.indexOf("<svg")).toBeLessThan(out.indexOf("#bitcoin"));
  });
});

describe("CastCard with now and linksAlign (the mini app's Following timeline)", () => {
  it("shows the short age, the full UTC time in the title", () => {
    const html = render(props({ now: Date.parse("2026-11-28T05:05:00Z") }));
    expect(html).toContain('<time dateTime="2026-11-28T04:53:00.000Z" title="28 Nov 2026, 04:53 UTC">12m</time>');
  });

  it("puts the links on their own row only when asked", () => {
    const start = /class="[^"]*linksStart[^"]*"/;
    expect(render(props({ linksAlign: "start" }))).toMatch(start);
    expect(render(props())).not.toMatch(start);
  });
});

describe("CastCard invalid times", () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1e20])("renders without a time for recordTime %s", (recordTime) => {
    const unavailable = render(props({ recordTime, cast: { state: "unavailable", reason: "not_found" } }));
    expect(unavailable).not.toContain("<time");
    expect(unavailable).not.toContain("· ");
    expect(unavailable).toContain("0x4b97…4506");

    const base = props({ recordTime });
    if (base.cast.state !== "found") throw new Error("fixture");
    const badCast = render({ ...base, cast: { ...base.cast, timestamp: "not a date" } });
    expect(badCast).not.toContain("<time");
    expect(badCast).toContain("@yerbearserker");
  });

  it("falls back to the record time when the cast timestamp is invalid", () => {
    const base = props();
    if (base.cast.state !== "found") throw new Error("fixture");
    const out = render({ ...base, cast: { ...base.cast, timestamp: "" } });
    expect(out).toContain('<time dateTime="2026-11-28T04:05:00.000Z">');
  });
});

describe("CastCard unavailable", () => {
  it("not_found shows the deleted copy, short tagger and record time", () => {
    const html = render(props({ cast: { state: "unavailable", reason: "not_found" } }));
    expect(html).toContain('data-reason="not_found"');
    expect(html).toContain("This cast isn&#x27;t available on Farcaster. Its author may have deleted it. The onchain record remains.");
    const labelledBy = html.match(/^<article aria-labelledby="([^"]+)"/)?.[1];
    expect(html).toContain(`title="${TAGGER}" id="${labelledBy}">0x4b97…4506</a>`);
    expect(html).toContain('<time dateTime="2026-11-28T04:05:00.000Z">28 Nov 2026, 04:05 UTC</time>');
    expect(html).toContain('href="/tag/hashtags">#Hashtags</a>');
    expect(html).not.toContain("<img");
  });

  it("fetch_failed shows the retry copy", () => {
    const html = render(props({ cast: { state: "unavailable", reason: "fetch_failed" } }));
    expect(html).toContain('data-reason="fetch_failed"');
    expect(html).toContain("Couldn&#x27;t load this cast from Farcaster right now. The onchain record is below.");
  });
});

describe("CastCard embeds", () => {
  it("renders a lazy image", () => {
    const html = render(withEmbeds([{ kind: "image", url: "https://i.example/a.jpg" }]));
    expect(html).toMatch(/<img[^>]+src="https:\/\/i.example\/a.jpg"[^>]+alt="Image attached to the cast"[^>]+loading="lazy"/);
  });

  it("renders a playable video with controls and preload none", () => {
    const html = render(withEmbeds([{ kind: "video", url: "https://v.example/a.mp4" }]));
    expect(html).toMatch(/<video[^>]+src="https:\/\/v.example\/a.mp4"[^>]+controls=""[^>]+preload="none"/);
  });

  it("renders an HLS video as a link", () => {
    const html = render(withEmbeds([{ kind: "video", url: "https://stream.example/v/playlist.m3u8" }]));
    expect(html).not.toContain("<video");
    expect(html).toContain('href="https://stream.example/v/playlist.m3u8"');
    expect(html).toContain("Video attached to the cast");
  });

  it("renders a link preview with site and title", () => {
    const html = render(
      withEmbeds([{ kind: "link", url: "https://xthread.net/a", title: "~$5M airdrop", siteName: "xthread.net" }]),
    );
    expect(html).toContain('href="https://xthread.net/a" target="_blank" rel="noopener noreferrer nofollow ugc"');
    expect(html).toContain(">xthread.net</span>");
    expect(html).toContain(">~$5M airdrop</span>");
  });

  it("falls back to host and URL when the preview has no metadata", () => {
    const html = render(withEmbeds([{ kind: "link", url: "https://www.example.com/page" }]));
    expect(html).toContain(">example.com</span>");
    expect(html).toContain(">https://www.example.com/page</span>");
  });

  it("renders a quoted cast as a nested block", () => {
    const html = render(
      withEmbeds([
        {
          kind: "cast",
          hash: "0x2c33f80f9f86156a7a455e8679ea199cf9cd12ef",
          author: { username: "dwr", displayName: "Dan" },
          text: "quoted words",
          url: "https://farcaster.xyz/dwr/0x2c33f80f",
        },
      ]),
    );
    expect(html).toContain("<blockquote");
    expect(html).toContain(">Dan</span>");
    expect(html).toContain(">@dwr</span>");
    expect(html).toContain(">quoted words</p>");
    expect(html).toContain('href="https://farcaster.xyz/dwr/0x2c33f80f"');
  });

  it("renders a quoted cast without metadata by hash", () => {
    const html = render(withEmbeds([{ kind: "cast", hash: "0x2c33f80f9f86156a7a455e8679ea199cf9cd12ef" }]));
    expect(html).toContain("Quoted cast 0x2c33…12ef");
  });

  it("drops embeds with non-http URLs", () => {
    const html = render(
      withEmbeds([
        { kind: "image", url: "javascript:alert(1)" },
        { kind: "link", url: "javascript:alert(1)" },
        { kind: "video", url: "data:video/mp4;base64,AAAA" },
      ]),
    );
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:video");
    expect(count(html, "<img")).toBe(1); // the avatar only
  });
});

describe("CastCardSkeleton", () => {
  it("is hidden from assistive tech and has no links", () => {
    const html = renderToStaticMarkup(<CastCardSkeleton />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("<a");
  });
});
