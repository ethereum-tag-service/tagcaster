// The mini app's one analytics event: "miniapp_open", sent once per page load to Vercel Web Analytics with two fields
// and nothing else.
//
//   surface: "farcaster" when detection confirmed a Farcaster client (lib/mini/bridge.ts), else "web".
//   entry:   sdk.context.location.type when it is one of MINIAPP_ENTRIES, "other" for any other value, "web" off Farcaster.
//
// Nothing else from sdk.context (fid, username, cast, notification, channel, referrer domain) is read here: the bridge
// passes location.type only, and sendMiniAppOpen builds the payload from these two values. Page views from /mini stay
// off (gaConfigScript and vercelBeforeSend in lib/site.ts), so query strings never reach either service.
//
// GA receives nothing from /mini: gtag is not configured there. The GA container has enhanced measurement on (history
// page views with the full URL, outbound clicks with the link URL, form and scroll events, user-data auto-collection),
// and code cannot turn that off for some pages.
//
// Vercel: track() through the Analytics component in the root layout; vercelBeforeSend lets this event through with
// the URL cut to origin and path. The Vercel script also sends document.referrer with events, so the mini app's
// document has it blanked first (blankReferrer).

/** Values of sdk.context.location.type in @farcaster/miniapp-core (LocationContext). app/mini/MiniAppSdk.tsx checks this list against the installed types. */
export const MINIAPP_ENTRIES = ["cast_embed", "cast_share", "notification", "launcher", "channel", "open_miniapp"] as const;

export type MiniAppEntryType = (typeof MINIAPP_ENTRIES)[number];
export type MiniAppOpen =
  | { surface: "farcaster"; entry: MiniAppEntryType | "other" }
  | { surface: "web"; entry: "web" };

export const MINIAPP_OPEN_EVENT = "miniapp_open";

export const WEB_OPEN: MiniAppOpen = { surface: "web", entry: "web" };

/** The open event for a confirmed Farcaster client. Reads `location.type` and nothing else. */
export function farcasterOpen(location: unknown): MiniAppOpen {
  const type = location && typeof location === "object" ? (location as { type?: unknown }).type : undefined;
  const entry = (MINIAPP_ENTRIES as readonly unknown[]).includes(type) ? (type as MiniAppEntryType) : "other";
  return { surface: "farcaster", entry };
}

/** True when `data` is exactly { surface, entry } with allowed values: the only event /mini may send. */
export function isMiniAppOpen(data: unknown): data is MiniAppOpen {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const keys = Object.keys(data).sort();
  if (keys.length !== 2 || keys[0] !== "entry" || keys[1] !== "surface") return false;
  const { surface, entry } = data as Record<string, unknown>;
  if (surface === "web") return entry === "web";
  if (surface === "farcaster") return entry === "other" || (MINIAPP_ENTRIES as readonly unknown[]).includes(entry);
  return false;
}

/** A URL without its query string and fragment; null when it does not parse. */
export function withoutQuery(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
}

const MINI_PATH_RE = /^\/mini(\/|$)/;

/**
 * Blanks `document.referrer` on this document only, and only on a mini app path: an own property on the document
 * object shadows the prototype getter. Site pages, other documents and Document.prototype are untouched. It stays
 * blank for the life of the document, because the Vercel script may send a queued event after track() returns.
 * Returns whether it blanked it.
 */
export function blankReferrer(doc: { referrer: string; location: { pathname: string } }): boolean {
  if (!MINI_PATH_RE.test(doc.location.pathname)) return false;
  Object.defineProperty(doc, "referrer", { configurable: true, get: () => "" });
  return true;
}

let openSent = false;

/**
 * Sends the open event through `track` (@vercel/analytics track, or a stand-in), once per page load, after blanking
 * the document's referrer. Re-checks the payload; failures are ignored.
 */
export function sendMiniAppOpen(
  open: MiniAppOpen,
  track: (name: string, data: MiniAppOpen) => void,
  doc: { referrer: string; location: { pathname: string } },
): boolean {
  if (openSent || !isMiniAppOpen(open)) return false;
  openSent = true;
  // A fresh object with exactly the two fields: whatever else the caller's object carries is not sent.
  const data = { surface: open.surface, entry: open.entry } as MiniAppOpen;
  try {
    // Off a mini app path (it should not happen), send nothing rather than a referrer.
    if (!blankReferrer(doc)) return false;
    // If the Analytics component has not mounted yet (no window.va), track() drops the event and this load's open is
    // lost. Acceptable: it is a count, and creating the queue here could put the event ahead of beforeSend in it.
    track(MINIAPP_OPEN_EVENT, data);
  } catch {
    // Ignored: the page works without it.
  }
  return true;
}

/** Tests only: forget that this page load already sent its open event. */
export function resetMiniAppOpenForTests(): void {
  openSent = false;
}
