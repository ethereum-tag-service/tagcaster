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
import { advanceFromTables, readAdvances, type AdvanceEm, type TagBox, type TagLayout } from "./tag-card-layout";

export const OG_SIZE = { width: 1200, height: 630 } as const;

/** The Farcaster mini app embed image: 3:2 (`lib/miniapp-embed.ts`). Same cards, same width, taller. */
export const OG_MINIAPP_SIZE = { width: 1200, height: 800 } as const;

/**
 * Caching for the card images: an hour in a browser, a day at the CDN. A
 * year-long immutable cache (the `next/og` default) would pin an old design
 * after a redesign, and a tag card's cast count for good.
 */
export const OG_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

/**
 * Caching for a tag card drawn while the subgraph failed (no tag info, or no cast count): a minute, so the full
 * card replaces it soon instead of a day later.
 */
export const OG_CACHE_CONTROL_DEGRADED = "public, max-age=60, s-maxage=60, stale-while-revalidate=60";

/** The palette of `app/globals.css`. */
export const OG_COLORS = {
  ground: "#f7f6f3",
  text: "#1a1a1f",
  muted: "#55545c",
  border: "#e2e0da",
  brand: "#3a2799",
  chipBg: "#eeeafd",
} as const;

/** The tag cards' palette (tagcaster-88r.41 handoff): the brand ground, its `#` a step lighter, white and lilac text. */
export const TAG_CARD_COLORS = {
  ground: "#3a2799",
  mark: "#4730ae",
  text: "#ffffff",
  soft: "#eeeafd",
  pillBorder: "#8d7fd6",
} as const;

const DISPLAY = "Space Grotesk";
/**
 * The display face's Latin Extended and Vietnamese subsets, each under its own family name: next/og draws a family
 * from one file per weight and style (the first registered), so a second file under the same name is never used.
 */
const DISPLAY_LATIN_EXT = "Space Grotesk Latin Ext";
const DISPLAY_VIETNAMESE = "Space Grotesk Vietnamese";
/** The display face with its subsets in fallback order, for text that can hold any letter (a tag's name). */
const DISPLAY_STACK = [DISPLAY, DISPLAY_LATIN_EXT, DISPLAY_VIETNAMESE].join(", ");
const SANS = "Inter";

/** Font files in `assets/fonts/`; the display face's subsets in `DISPLAY_STACK` order. */
const FONT_FILES = [
  [DISPLAY, 700, "SpaceGrotesk-Bold-latin.ttf"],
  [DISPLAY_LATIN_EXT, 700, "SpaceGrotesk-Bold-latin-ext.ttf"],
  [DISPLAY_VIETNAMESE, 700, "SpaceGrotesk-Bold-vietnamese.ttf"],
  [SANS, 500, "Inter-Medium-latin.ttf"],
  [SANS, 500, "Inter-Medium-latin-ext.ttf"],
] as const;

let fontData: Promise<Buffer[]> | null = null;

/** The font files, read once per process (a failed read is retried on the next call). */
function readFontFiles(): Promise<Buffer[]> {
  if (!fontData) {
    const dir = join(process.cwd(), "assets/fonts");
    const reading = Promise.all(FONT_FILES.map(([, , file]) => readFile(join(dir, file))));
    reading.catch(() => {
      if (fontData === reading) fontData = null;
    });
    fontData = reading;
  }
  return fontData;
}

/** Fonts for `ImageResponse`: the site's display face (700: Latin, Latin Extended, Vietnamese) and body face (500). */
export async function ogFonts() {
  const data = await readFontFiles();
  return FONT_FILES.map(([name, weight], i) => ({ name, data: data[i], weight, style: "normal" as const }));
}

/** Glyph widths of the display face, from its three subset files in fallback order (`DISPLAY_STACK`). */
export async function displayAdvance(): Promise<AdvanceEm> {
  const data = await readFontFiles();
  const display = FONT_FILES.flatMap(([name], i) => (name === SANS ? [] : [readAdvances(data[i])]));
  return advanceFromTables(display);
}

const PAD_X = 72;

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

// ---------------------------------------------------------------------------
// Tag cards (tagcaster-88r.46): the Farcaster embed (`miniapp`, 1200x800) and the link preview (`link`, 1200x630).

export type TagCardKind = "miniapp" | "link";

/** The `#` strokes of `app/icon.svg`, in its 32-unit box. */
const MARK_PATH = "M13.5 5 11 27M21.5 5 19 27M5.5 12H27M5 20H26.5";

/**
 * Where each part of a tag card sits, in px, from the handoff mockups
 * (`screenshots/embed-card-{miniapp,og}-{short,long}--generated--1200w--20261230-*.svg`). The link preview keeps
 * 126 px clear at the bottom: X writes the site's name over the image's bottom left.
 */
const TAG_CARD_GEOMETRY = {
  miniapp: { ...OG_MINIAPP_SIZE, padTop: 64, padBottom: 72, chipHeight: 67, chipFont: 42, chipGap: 22, lineFont: 50, lineGap: 30 },
  link: { ...OG_SIZE, padTop: 52, padBottom: 126, chipHeight: 60, chipFont: 36, chipGap: 18, lineFont: 46, lineGap: 18 },
} as const;

/** Header row height: the wordmark's 64 px square. */
const TAG_CARD_HEADER = 64;
/** Least space between the header and the chip or tag. */
const TAG_CARD_HEADER_GAP = 45;
const TAG_LINE_HEIGHT = 1.02;
const TAGLINE_LINE_HEIGHT = 1.2;
/** How far the tag's clip reaches into each 72 px side margin. */
const CLIP_BLEED = 48;

/** The box a tag card's name gets (`layoutTag`): what is left between the header and the tagline, less the chip. */
export function tagCardBox(kind: TagCardKind, hasChip: boolean): TagBox {
  const g = TAG_CARD_GEOMETRY[kind];
  const used =
    g.padTop + TAG_CARD_HEADER + TAG_CARD_HEADER_GAP + g.lineFont * TAGLINE_LINE_HEIGHT + g.lineGap + g.padBottom;
  return {
    width: g.width - 2 * PAD_X,
    height: g.height - used - (hasChip ? g.chipHeight + g.chipGap : 0),
    lineHeight: TAG_LINE_HEIGHT,
    maxLines: 3,
    minFontSize: 56,
    maxFontSize: 340,
  };
}

/** An SVG as a data URI for `<img>`. */
function svgSrc(width: number, height: number, body: string): string {
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`,
  )}`;
}

/**
 * The ground: the icon's `#`, 1.118 times the card's height, centred vertically and 0.2195 heights in from the right
 * edge, so it is cropped at the top, bottom and right.
 */
function groundSrc(width: number, height: number): string {
  const scale = height / 19.672;
  const x = width - 0.2195 * height - 16 * scale;
  const y = height / 2 - 16 * scale;
  return svgSrc(
    width,
    height,
    `<rect width="${width}" height="${height}" fill="${TAG_CARD_COLORS.ground}"/>` +
      `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(3)})" stroke="${TAG_CARD_COLORS.mark}" stroke-width="4" fill="none"><path d="${MARK_PATH}"/></g>`,
  );
}

/** The wordmark's square: the icon inverted, a brand `#` on white. */
const TAG_CARD_ICON_SRC = svgSrc(
  64,
  64,
  `<rect width="64" height="64" rx="14" fill="#fff"/><g transform="scale(2)" stroke="${TAG_CARD_COLORS.ground}" stroke-width="4" fill="none"><path d="${MARK_PATH}"/></g>`,
);

/**
 * A tag card. `layout` is the tag's size and lines (`layoutTag` in `tagCardBox(kind, chip !== null)`), `chip` the
 * cast-count label or null, `line` the tagline.
 */
export function TagCard({
  kind,
  layout,
  chip,
  line,
}: {
  kind: TagCardKind;
  layout: TagLayout;
  chip: string | null;
  line: string;
}) {
  const g = TAG_CARD_GEOMETRY[kind];
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        position: "relative",
        padding: `${g.padTop}px ${PAD_X}px ${g.padBottom}px`,
        background: TAG_CARD_COLORS.ground,
        color: TAG_CARD_COLORS.soft,
        fontFamily: SANS,
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- next/og draws <img>, not next/image */}
      <img
        src={groundSrc(g.width, g.height)}
        width={g.width}
        height={g.height}
        alt=""
        style={{ position: "absolute", left: 0, top: 0 }}
      />
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          height: TAG_CARD_HEADER,
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- next/og draws <img>, not next/image */}
          <img src={TAG_CARD_ICON_SRC} width={64} height={64} alt="" style={{ marginRight: 20 }} />
          <div
            style={{
              fontFamily: DISPLAY,
              fontWeight: 700,
              fontSize: 52,
              lineHeight: 1,
              letterSpacing: -1,
              color: TAG_CARD_COLORS.text,
            }}
          >
            {SITE_TITLE}
          </div>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            height: 57,
            padding: "0 22px",
            fontSize: 32,
            lineHeight: 1,
            border: `2px solid ${TAG_CARD_COLORS.pillBorder}`,
            borderRadius: 999,
            background: TAG_CARD_COLORS.ground,
          }}
        >
          Testnet
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1 }}>
        {/*
          The chip and the tag, clipped to the space between the header and the tagline: the tag is measured to fit,
          and this is the guard for a glyph wider than its measure. The tagline's gap is padding, inside the clip,
          so descenders still show. The clip reaches CLIP_BLEED px into each side margin (negative margin, equal
          padding, so nothing moves): the tag is pulled left for its "#", and a letter such as A, V, W or j on a
          later line reaches past the text edge.
        */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
            flexGrow: 1,
            margin: `0 -${CLIP_BLEED}px`,
            padding: `0 ${CLIP_BLEED}px ${g.lineGap}px`,
            overflow: "hidden",
          }}
        >
          {chip ? (
            <div style={{ display: "flex", marginBottom: g.chipGap }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  height: g.chipHeight,
                  padding: "0 28px",
                  fontSize: g.chipFont,
                  lineHeight: 1,
                  borderRadius: 999,
                  background: TAG_CARD_COLORS.soft,
                  color: TAG_CARD_COLORS.ground,
                }}
              >
                {chip}
              </div>
            </div>
          ) : null}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontFamily: DISPLAY_STACK,
              fontWeight: 700,
              fontSize: layout.fontSize,
              lineHeight: TAG_LINE_HEIGHT,
              // A touch tighter, and the "#" pulled back so its strokes, not its side bearing, line up with the text.
              letterSpacing: "-0.01em",
              marginLeft: "-0.03em",
              color: TAG_CARD_COLORS.text,
            }}
          >
            {layout.lines.map((text, i) => (
              <div key={i} style={{ display: "flex", whiteSpace: "nowrap" }}>
                {text}
              </div>
            ))}
          </div>
        </div>
        <div style={{ display: "flex", fontSize: g.lineFont, lineHeight: TAGLINE_LINE_HEIGHT }}>{line}</div>
      </div>
    </div>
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
