/**
 * The Farcaster mini app embed (`fc:miniapp` meta tag): a shared tag link shows the tag's 3:2 card and a button that
 * opens the tag's slim page in the mini app. Spec: https://miniapps.farcaster.xyz/docs/specification
 *
 * Shape from `@farcaster/miniapp-core` 0.7.0 (`src/schemas/embeds.ts`, `miniAppEmbedNextSchema`): version "1",
 * an https `imageUrl`, `button.title` of at most 32 characters (zod `max(32)`: UTF-16 code units), and an action of
 * type `launch_miniapp` (`launch_frame` is kept there only for a compatibility period). New apps use `fc:miniapp`
 * only, not `fc:frame`.
 */

import type { Metadata } from "next";
import { SPLASH_BACKGROUND_COLOR, SPLASH_IMAGE_PATH } from "./farcaster-manifest";
import { SITE_TITLE } from "./site";
import { SITE_URL, tagMiniAppImagePath } from "./site-metadata";
import { miniTagHref } from "./view/link-scheme";
import { hashtag } from "./view/format";

export type MiniAppEmbed = {
  version: "1";
  imageUrl: string;
  button: {
    title: string;
    action: {
      type: "launch_miniapp";
      name: string;
      url: string;
      splashImageUrl: string;
      splashBackgroundColor: string;
    };
  };
};

/** Farcaster's limit on `button.title`, counted as JavaScript string length. */
export const BUTTON_TITLE_MAX = 32;

/**
 * Splash screen while the mini app loads: the manifest's own (`lib/farcaster-manifest.ts`), `/splash.png` (200x200)
 * on the site's ground colour, so a launch from a cast and a launch from the app look the same.
 */
export { SPLASH_BACKGROUND_COLOR, SPLASH_IMAGE_PATH };

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * "Open #tag", cut with "…" at a grapheme boundary when longer than 32 characters, so an emoji or a combined
 * character is never split.
 */
export function openTagButtonTitle(name: string): string {
  const full = `Open ${hashtag(name)}`;
  if (full.length <= BUTTON_TITLE_MAX) return full;
  let title = "";
  for (const { segment } of segmenter.segment(full)) {
    if (title.length + segment.length + 1 > BUTTON_TITLE_MAX) break;
    title += segment;
  }
  return `${title.trimEnd()}…`;
}

function absolute(path: string): string {
  return new URL(path, SITE_URL).toString();
}

/** miniapp-core's `secureUrlSchema` limit (zod `max(1024)`) on `imageUrl` and the action's `url`. */
export const EMBED_URL_MAX = 1024;

/**
 * The embed for a tag page, or undefined when its image or launch URL would pass 1024 characters (a long non-Latin
 * machine name, percent-encoded): hosts reject such an embed, so the page carries none. `name` is the tag as the URL
 * gives it, without or with "#".
 */
export function tagMiniAppEmbed(machineName: string, name: string): MiniAppEmbed | undefined {
  const imageUrl = absolute(tagMiniAppImagePath(machineName));
  const url = absolute(miniTagHref(machineName));
  if (imageUrl.length > EMBED_URL_MAX || url.length > EMBED_URL_MAX) return undefined;
  return {
    version: "1",
    imageUrl,
    button: {
      title: openTagButtonTitle(name),
      action: {
        type: "launch_miniapp",
        name: SITE_TITLE,
        url,
        splashImageUrl: absolute(SPLASH_IMAGE_PATH),
        splashBackgroundColor: SPLASH_BACKGROUND_COLOR,
      },
    },
  };
}

/** The `other` metadata field that writes `<meta name="fc:miniapp" content="…">`; nothing without an embed. */
export function miniAppEmbedMetadata(embed: MiniAppEmbed | undefined): Pick<Metadata, "other"> {
  return embed ? { other: { "fc:miniapp": JSON.stringify(embed) } } : {};
}
