// The mini app's one analytics event: "miniapp_open", sent once per page load with two fields and nothing else.
//
//   surface: "farcaster" when detection confirmed a Farcaster client (lib/mini/bridge.ts), else "web".
//   entry:   sdk.context.location.type when it is one of MINIAPP_ENTRIES, "other" for any other value, "web" off Farcaster.
//
// Nothing else from sdk.context (fid, username, cast, notification, channel, referrer domain) is read here: the bridge
// passes location.type only, and the senders below build their payloads from these two values. Page views from /mini
// stay off (gaConfigScript and vercelBeforeSend in lib/site.ts), so query strings never reach either service.
//
// GA: gtag is not configured on /mini. The GA container has enhanced measurement on (history page views with the full
// URL, outbound clicks with the link URL, form and scroll events, user-data auto-collection), and code cannot turn that
// off for some pages. So the event goes as one hand-built GA4 hit with fixed fields (gaOpenHitUrl). No cookie: a random
// client id per page load.
//
// Vercel: track() through the Analytics component in the root layout; vercelBeforeSend lets this event through with
// the URL cut to origin and path. The Vercel script also sends document.referrer with events, so it is blanked first.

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

const GA_COLLECT_URL = "https://www.google-analytics.com/g/collect";

/** A random GA client id for this page load ("<random>.<seconds>", gtag's shape). Never stored. */
export function randomClientId(now: number = Date.now()): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return `${buf[0]}.${Math.floor(now / 1000)}`;
}

/**
 * The GA4 hit for one open. Every parameter is listed here: measurement id, a random per-load client and session,
 * the event name, the two event fields, and a fixed page location (`pageLocation`, the mini app's base URL, no query).
 */
export function gaOpenHitUrl(
  open: MiniAppOpen,
  opts: { measurementId: string; pageLocation: string; clientId: string; now?: number },
): string {
  const seconds = Math.floor((opts.now ?? Date.now()) / 1000);
  const params = new URLSearchParams({
    v: "2",
    tid: opts.measurementId,
    cid: opts.clientId,
    sid: String(seconds),
    sct: "1",
    seg: "0",
    _s: "1",
    _ss: "1",
    _fv: "1",
    _nsi: "1",
    en: MINIAPP_OPEN_EVENT,
    "ep.surface": open.surface,
    "ep.entry": open.entry,
    dl: opts.pageLocation,
  });
  return `${GA_COLLECT_URL}?${params.toString()}`;
}

export type OpenSenders = {
  /** navigator.sendBeacon (or a stand-in in tests). */
  beacon: (url: string) => void;
  /** @vercel/analytics track (or a stand-in). */
  track: (name: string, data: MiniAppOpen) => void;
  /** Blanks document.referrer before track(), which sends it. */
  blankReferrer: () => void;
};

let openSent = false;

/** Sends the open event to GA and Vercel, once per page load. Re-checks the payload; failures are ignored. */
export function sendMiniAppOpen(
  open: MiniAppOpen,
  senders: OpenSenders,
  ga: { measurementId: string; pageLocation: string },
): boolean {
  if (openSent || !isMiniAppOpen(open)) return false;
  openSent = true;
  // A fresh object with exactly the two fields: whatever else the caller's object carries is not sent.
  const data = { surface: open.surface, entry: open.entry } as MiniAppOpen;
  try {
    senders.beacon(gaOpenHitUrl(data, { ...ga, clientId: randomClientId() }));
  } catch {
    // Ignored: the page works without it.
  }
  try {
    senders.blankReferrer();
    senders.track(MINIAPP_OPEN_EVENT, data);
  } catch {
    // Ignored.
  }
  return true;
}

/** Tests only: forget that this page load already sent its open event. */
export function resetMiniAppOpenForTests(): void {
  openSent = false;
}
