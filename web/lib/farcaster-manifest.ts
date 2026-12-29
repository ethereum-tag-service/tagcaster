/**
 * The Farcaster mini app manifest served at `/.well-known/farcaster.json` (`app/.well-known/farcaster.json/route.ts`).
 * Spec: https://miniapps.farcaster.xyz/docs/specification#manifest. Field limits: `domainManifestSchema` in
 * `@farcaster/miniapp-core` (lib/__tests__/farcaster-manifest.test.ts validates against it).
 */

import { MINI_BASE, SITE_DESCRIPTION, SITE_TAGLINE, SITE_TITLE } from "./site";
import { SITE_IMAGE_PATH, SITE_URL } from "./site-metadata";

/**
 * The production origin. Any other origin (dev.tagcaster.app, a Vercel preview) is named "Tagcaster Dev" and asks
 * hosts not to index the app.
 */
const PRODUCTION_SITE_URL = "https://tagcaster.app";

/** Icon (1024x1024, RGB, no alpha) and splash image (200x200), rendered by `assets/app-icons/render.sh`. */
export const APP_ICON_PATH = "/app-icon.png";
export const SPLASH_IMAGE_PATH = "/splash.png";
/** Brand ground (`--tc-ground` in app/globals.css): the splash image's own background. */
export const SPLASH_BACKGROUND_COLOR = "#f7f6f3";

/** `Cache-Control` for the manifest: hosts re-read it within minutes of a change. */
export const MANIFEST_CACHE_CONTROL = "public, max-age=300, s-maxage=300";

export type AccountAssociation = { header: string; payload: string; signature: string };

/** `process.env` or a test stand-in. Reads FARCASTER_ACCOUNT_ASSOCIATION_{HEADER,PAYLOAD,SIGNATURE} and NEYNAR_CLIENT_ID. */
export type ManifestEnv = Readonly<Record<string, string | undefined>>;

/** The `domain` the association payload signs (base64url JSON `{"domain": "…"}`), or undefined if it does not decode. */
export function associationDomain(payload: string): string | undefined {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const domain = (decoded as { domain?: unknown } | null)?.domain;
    return typeof domain === "string" && domain ? domain : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The signed domain association, or undefined unless all three parts are set and the payload signs the domain of
 * `siteUrl`. It is signed for one exact domain, so it comes from the environment of the deployment that serves that
 * domain, never from code. An association for another domain (say production's, copied to dev) is left out with a
 * warning naming both domains; hosts would reject it anyway. The header, payload and signature are never logged.
 */
export function accountAssociation(env: ManifestEnv, siteUrl: string = SITE_URL): AccountAssociation | undefined {
  const header = env.FARCASTER_ACCOUNT_ASSOCIATION_HEADER?.trim();
  const payload = env.FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD?.trim();
  const signature = env.FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE?.trim();
  if (!header || !payload || !signature) return undefined;
  const signed = associationDomain(payload);
  const serving = new URL(siteUrl).hostname;
  if (signed?.toLowerCase() !== serving) {
    console.warn(
      `[farcaster-manifest] accountAssociation left out: it signs ${signed ? `domain ${signed}` : "no readable domain"}, this deployment serves ${serving}`,
    );
    return undefined;
  }
  return { header, payload, signature };
}

/** Neynar's event endpoint for the app (it stores notification tokens and sends notifications), or undefined. */
export function neynarWebhookUrl(clientId: string | undefined): string | undefined {
  const id = clientId?.trim();
  return id ? `https://api.neynar.com/f/app/${encodeURIComponent(id)}/event` : undefined;
}

/**
 * The manifest. Without the association it is still served, minus `accountAssociation`: preview tools read the
 * `miniapp` fields, but hosts do not treat the domain as verified (no adding the app, no notifications) until it is
 * set. Without `NEYNAR_CLIENT_ID` there is no `webhookUrl`.
 */
export function farcasterManifest(env: ManifestEnv, siteUrl: string = SITE_URL) {
  const url = (path: string) => new URL(path, siteUrl).toString();
  const association = accountAssociation(env, siteUrl);
  const webhookUrl = neynarWebhookUrl(env.NEYNAR_CLIENT_ID);
  // dev.tagcaster.app (and any preview) is a separate Farcaster app; its name tells it apart in the client.
  const production = new URL(siteUrl).origin === PRODUCTION_SITE_URL;
  return {
    ...(association ? { accountAssociation: association } : {}),
    miniapp: {
      version: "1" as const,
      name: production ? SITE_TITLE : `${SITE_TITLE} Dev`,
      homeUrl: url(MINI_BASE),
      iconUrl: url(APP_ICON_PATH),
      splashImageUrl: url(SPLASH_IMAGE_PATH),
      splashBackgroundColor: SPLASH_BACKGROUND_COLOR,
      ...(webhookUrl ? { webhookUrl } : {}),
      subtitle: "Hashtags on Farcaster",
      description: SITE_DESCRIPTION,
      primaryCategory: "social" as const,
      tags: ["hashtags", "farcaster", "ets", "onchain"],
      tagline: "Hashtags on Farcaster",
      heroImageUrl: url(SITE_IMAGE_PATH),
      ogTitle: SITE_TITLE,
      ogDescription: SITE_TAGLINE,
      ogImageUrl: url(SITE_IMAGE_PATH),
      noindex: !production,
    },
  };
}
