/**
 * Artwork for link previews (the `og` routes), drawn with `next/og`.
 * Server-only: reads the font files in `assets/fonts/`.
 *
 * `next/og` lays out with flexbox only, takes inline styles and sRGB colours,
 * and needs `display: flex` on every element with more than one child. Glyphs
 * the bundled fonts lack (Japanese, Chinese) it fetches from Google Fonts.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { shortAddress } from "@/components/cast-card/format";
import { SITE_TITLE } from "./site";
import { SITE_URL } from "./site-metadata";

export const OG_SIZE = { width: 1200, height: 630 } as const;

/** The Farcaster mini app embed image: 3:2 (`lib/miniapp-embed.ts`). Same cards, same width, taller. */
export const OG_MINIAPP_SIZE = { width: 1200, height: 800 } as const;

/**
 * Caching for the card images: an hour in a browser, a day at the CDN. A
 * year-long immutable cache (the `next/og` default) would pin an old design
 * after a redesign, and a tag card's coin mark after a mint.
 */
export const OG_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

/** The palette of `app/globals.css`. */
export const OG_COLORS = {
  ground: "#f7f6f3",
  text: "#1a1a1f",
  muted: "#55545c",
  border: "#e2e0da",
  brand: "#3a2799",
  chipBg: "#eeeafd",
  coin: "#c8901a",
  coinRing: "#fde68a",
} as const;

const DISPLAY = "Space Grotesk";
const SANS = "Inter";

/** Fonts for `ImageResponse`: the site's display face (700) and body face (500), Latin and Latin Extended. */
export async function ogFonts() {
  const dir = join(process.cwd(), "assets/fonts");
  const files = [
    [DISPLAY, 700, "SpaceGrotesk-Bold-latin.ttf"],
    [DISPLAY, 700, "SpaceGrotesk-Bold-latin-ext.ttf"],
    [SANS, 500, "Inter-Medium-latin.ttf"],
    [SANS, 500, "Inter-Medium-latin-ext.ttf"],
  ] as const;
  return Promise.all(
    files.map(async ([name, weight, file]) => ({
      name,
      data: await readFile(join(dir, file)),
      weight,
      style: "normal" as const,
    })),
  );
}

const PAD_X = 72;
/** Width of the card's text column: the 1200 px image less the padding each side. */
export const OG_TEXT_WIDTH = OG_SIZE.width - 2 * PAD_X;

/** Largest `#tag` size; short tags use it. */
const TAG_FONT_SIZE_MAX = 168;
/** Smallest `#tag` size: a name too long for one line at this size wraps (ETS allows 200 characters). */
const TAG_FONT_SIZE_MIN = 56;

/**
 * Advance width, in em, of `#`, `_`, digits and ASCII letters in
 * `SpaceGrotesk-Bold-latin.ttf`, read from the font's `hmtx` table. Re-measure
 * if the font file changes.
 */
const DISPLAY_ADVANCE_EM: Record<string, number> = {
  "#": 0.636, _: 0.62,
  "0": 0.648, "1": 0.452, "2": 0.594, "3": 0.608, "4": 0.636,
  "5": 0.6, "6": 0.618, "7": 0.554, "8": 0.6, "9": 0.618,
  a: 0.578, b: 0.638, c: 0.586, d: 0.638, e: 0.577, f: 0.436, g: 0.638, h: 0.616, i: 0.266,
  j: 0.268, k: 0.564, l: 0.266, m: 0.854, n: 0.616, o: 0.612, p: 0.638, q: 0.638, r: 0.396,
  s: 0.524, t: 0.456, u: 0.616, v: 0.548, w: 0.784, x: 0.592, y: 0.616, z: 0.518,
  A: 0.634, B: 0.664, C: 0.644, D: 0.666, E: 0.554, F: 0.534, G: 0.662, H: 0.656, I: 0.264,
  J: 0.61, K: 0.626, L: 0.542, M: 0.882, N: 0.67, O: 0.676, P: 0.604, Q: 0.676, R: 0.632,
  S: 0.606, T: 0.588, U: 0.672, V: 0.618, W: 0.898, X: 0.644, Y: 0.624, Z: 0.576,
};
/**
 * Width for any other character: at least the font's widest glyph (1.014 em)
 * and a full-width Japanese or Chinese character (1 em).
 */
const DISPLAY_ADVANCE_EM_OTHER = 1.02;

/** Width of `#tag` in em, in the display font. `tag` has no leading `#`. */
export function tagWidthEm(tag: string): number {
  let width = DISPLAY_ADVANCE_EM["#"];
  for (const char of tag) width += DISPLAY_ADVANCE_EM[char] ?? DISPLAY_ADVANCE_EM_OTHER;
  return width;
}

/**
 * Font size for `#tag` on the card: as large as fits the text column on one
 * line, between the minimum and the maximum. Sized from the glyph widths, not
 * the character count: 30 M's are more than three times as wide as 30 l's.
 */
export function tagFontSize(tag: string): number {
  const fit = Math.floor(OG_TEXT_WIDTH / tagWidthEm(tag));
  return Math.max(TAG_FONT_SIZE_MIN, Math.min(TAG_FONT_SIZE_MAX, fit));
}

/** The `#tag` mark of `app/icon.svg`, as a data URI for `<img>`. */
const ICON_SRC = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#3A2799"/><g stroke="#fff" stroke-width="4" stroke-linecap="butt"><line x1="13.5" y1="5" x2="11" y2="27"/><line x1="21.5" y1="5" x2="19" y2="27"/><line x1="5.5" y1="12" x2="27" y2="12"/><line x1="5" y1="20" x2="26.5" y2="20"/></g></svg>',
)}`;

const KICKER = { fontSize: 24, letterSpacing: 4, color: OG_COLORS.brand, marginBottom: 18 } as const;
const HEADLINE = { fontFamily: DISPLAY, fontWeight: 700, lineHeight: 1.04, letterSpacing: -2 } as const;

/** Shared frame: wordmark and network above, the site's host and ETS below. */
function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: `60px ${PAD_X}px`,
        background: OG_COLORS.ground,
        color: OG_COLORS.text,
        fontFamily: SANS,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- next/og draws <img>, not next/image */}
          <img src={ICON_SRC} width={52} height={52} alt="" style={{ marginRight: 18 }} />
          <div style={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 44, lineHeight: 1, letterSpacing: -1 }}>
            {SITE_TITLE}
          </div>
        </div>
        <div
          style={{
            display: "flex",
            fontSize: 22,
            color: OG_COLORS.brand,
            background: OG_COLORS.chipBg,
            borderRadius: 999,
            padding: "8px 18px",
          }}
        >
          Base Sepolia
        </div>
      </div>
      {children}
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ height: 2, width: "100%", background: OG_COLORS.border, marginBottom: 24 }} />
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 28, color: OG_COLORS.muted }}>
          <div>{new URL(SITE_URL).host}</div>
          <div>Built on ETS</div>
        </div>
      </div>
    </div>
  );
}

/** The coin glyph of `components/site/CoinMark.tsx`, drawn at `size` px. */
function Coin({ size }: { size: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: size,
        background: OG_COLORS.coin,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          width: size * 0.545,
          height: size * 0.545,
          borderRadius: size,
          border: `${Math.max(2, Math.round(size * 0.09))}px solid ${OG_COLORS.coinRing}`,
        }}
      />
    </div>
  );
}

/**
 * Card for `/tag/[name]`. `display` is the tag as ETS shows it, without `#`
 * (its display version, or the URL's name when the subgraph is not reachable).
 */
export function TagCard({ display, hasCoin }: { display: string; hasCoin: boolean }) {
  const size = tagFontSize(display);
  return (
    <Frame>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", ...KICKER }}>
          <span>TAGGED ON FARCASTER</span>
          {hasCoin ? (
            <div style={{ display: "flex", alignItems: "center", marginLeft: 28 }}>
              <Coin size={26} />
              <span style={{ marginLeft: 12, letterSpacing: 1 }}>TAG coin</span>
            </div>
          ) : null}
        </div>
        <div
          style={{
            ...HEADLINE,
            display: "flex",
            fontSize: size,
            maxWidth: OG_TEXT_WIDTH,
            // One line down to the minimum size; a longer tag wraps, and a
            // tag longer than three lines is cut.
            flexWrap: "wrap",
            wordBreak: "break-all",
            maxHeight: Math.ceil(size * 1.04 * 3),
            overflow: "hidden",
          }}
        >
          <span style={{ color: OG_COLORS.brand }}>#</span>
          <span>{display}</span>
        </div>
      </div>
    </Frame>
  );
}

/** Card for `/tagger/[address]`: the short address large, the full one below. */
export function TaggerCard({ address }: { address: string }) {
  return (
    <Frame>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={KICKER}>TAGGER</div>
        <div style={{ ...HEADLINE, fontSize: 132 }}>{shortAddress(address)}</div>
        <div style={{ fontSize: 26, color: OG_COLORS.muted, marginTop: 18 }}>{address}</div>
      </div>
    </Frame>
  );
}

/** Card for every other page. */
export function SiteCard() {
  return (
    <Frame>
      <div style={{ display: "flex", flexDirection: "column", fontSize: 100 }}>
        <div style={{ ...HEADLINE, display: "flex" }}>
          <span style={{ marginRight: 26 }}>Every</span>
          <span style={{ color: OG_COLORS.brand }}>#</span>
          <span>hashtag</span>
        </div>
        <div style={HEADLINE}>on Farcaster,</div>
        <div style={HEADLINE}>tagged onchain.</div>
      </div>
    </Frame>
  );
}
