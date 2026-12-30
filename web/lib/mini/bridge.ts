// The mini app's side of the Farcaster client: ready(), safe areas and link handling. Pure apart from the document it
// is given; the SDK is passed in (app/mini/MiniAppSdk.tsx loads it), so this file never imports it and site pages
// never load it.
//
// sdk.context comes from the client and is untrusted (Farcaster's docs): it is used for the safe-area padding and,
// through farcasterOpen (lib/mini/analytics.ts), for location.type only. Nothing else in it is logged, stored or sent.

import { farcasterOpen, type MiniAppOpen, WEB_OPEN } from "@/lib/mini/analytics";
import { MINI_BASE } from "@/lib/site";

/** The part of the Farcaster mini app SDK used here. Its `sdk` object satisfies it (typechecked in MiniAppSdk.tsx). */
export type MiniSdk = {
  isInMiniApp: (timeoutMs?: number) => Promise<boolean>;
  context: Promise<{ client?: { safeAreaInsets?: SafeAreaInsets }; location?: unknown } | undefined>;
  actions: {
    ready: () => Promise<void>;
    openUrl: (url: string) => Promise<void>;
    viewCast: (options: { hash: string }) => Promise<void>;
  };
};

export type SafeAreaInsets = { top: number; bottom: number; left: number; right: number };

/** What a click on a link does inside the Farcaster client. */
export type MiniLinkAction =
  | { kind: "navigate" }
  | { kind: "viewCast"; hash: string }
  | { kind: "openUrl"; url: string };

const MINI_PATH_RE = new RegExp(`^${MINI_BASE}(/|$)`);
// A cast by full hash on farcaster.xyz (lib/links.ts farcasterCastUrl). Other cast URL shapes open with openUrl.
const CAST_URL_RE = /^\/~\/conversations\/(0x[0-9a-fA-F]{40})\/?$/;
const FARCASTER_HOSTS = new Set(["farcaster.xyz", "www.farcaster.xyz"]);

/**
 * Slim pages on this origin navigate as usual; a cast link opens the cast in the client (viewCast); every other
 * http(s) link (tagcaster.app taggers and feed, Tagscan, Basescan, cast content) opens with openUrl. Anything else
 * (mailto:, a URL that does not parse) is left to the browser.
 */
export function miniLinkAction(href: string, origin: string): MiniLinkAction {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return { kind: "navigate" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { kind: "navigate" };
  if (url.origin === origin && MINI_PATH_RE.test(url.pathname)) return { kind: "navigate" };
  if (url.protocol === "https:" && FARCASTER_HOSTS.has(url.hostname)) {
    const cast = CAST_URL_RE.exec(url.pathname);
    if (cast) return { kind: "viewCast", hash: cast[1].toLowerCase() };
  }
  return { kind: "openUrl", url: url.toString() };
}

type ClickLike = {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
  preventDefault: () => void;
};

type AnchorLike = { href: string; hasAttribute: (name: string) => boolean };

function closestAnchor(target: EventTarget | null): AnchorLike | null {
  const el = target as { closest?: (selector: string) => AnchorLike | null } | null;
  return typeof el?.closest === "function" ? el.closest("a[href]") : null;
}

/** Handles one click inside the client: returns the action taken, after preventing the default when it is not "navigate". */
export function handleMiniClick(event: ClickLike, sdk: MiniSdk, origin: string): MiniLinkAction | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const anchor = closestAnchor(event.target);
  if (!anchor || anchor.hasAttribute("download")) return null;
  const action = miniLinkAction(anchor.href, origin);
  if (action.kind === "navigate") return action;
  event.preventDefault();
  // A rejected action leaves the user where they were; nothing about it is logged.
  if (action.kind === "viewCast") sdk.actions.viewCast({ hash: action.hash }).catch(() => {});
  else sdk.actions.openUrl(action.url).catch(() => {});
  return action;
}

/**
 * Farcaster web (a browser tab on farcaster.xyz) rather than a mobile client, for a page already confirmed inside a
 * client: the context's client.platformType when it says "web" or "mobile"; when it is missing, an iframe without a
 * React Native webview is web. The context is untrusted: this chooses only when sign-in may be asked for
 * (lib/mini/api-client.ts), never who the person is.
 */
export function hostIsWeb(context: unknown, reactNative: boolean): boolean {
  let platform: unknown;
  try {
    platform = (context as { client?: { platformType?: unknown } } | null | undefined)?.client?.platformType;
  } catch {
    platform = undefined;
  }
  if (platform === "web") return true;
  if (platform === "mobile") return false;
  return !reactNative;
}

/**
 * The Farcaster ID the client says is signed in (context.user.fid), or undefined. Untrusted: lib/mini/api-client.ts
 * uses it only to refuse a stored session for another account (tagcaster-88r.52), never as proof of who the person
 * is, and never sends it.
 */
export function contextFid(context: unknown): number | undefined {
  let fid: unknown;
  try {
    fid = (context as { user?: { fid?: unknown } } | null | undefined)?.user?.fid;
  } catch {
    fid = undefined;
  }
  return typeof fid === "number" && Number.isSafeInteger(fid) && fid > 0 ? fid : undefined;
}

const MAX_INSET_PX = 200;

/** Insets as CSS padding, each a finite number clamped to 0–200 px; null when the client sent none. */
export function safeAreaPadding(insets: unknown): SafeAreaInsets | null {
  if (!insets || typeof insets !== "object") return null;
  const raw = insets as Record<string, unknown>;
  const side = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, 0), MAX_INSET_PX) : 0);
  return { top: side(raw.top), bottom: side(raw.bottom), left: side(raw.left), right: side(raw.right) };
}

type DocLike = {
  location: { origin: string };
  body: { style: Record<"paddingTop" | "paddingBottom" | "paddingLeft" | "paddingRight", string> };
  addEventListener: (type: "click", listener: (event: ClickLike) => void) => void;
  removeEventListener: (type: "click", listener: (event: ClickLike) => void) => void;
};

// One ready() per SDK instance, also when React runs the effect twice (dev Strict Mode) or the layout remounts.
const readySent = new WeakSet<MiniSdk>();

/** How long detection waits for the client's context. The SDK's default (1 s) is too short for a cold mobile webview. */
export const DETECT_TIMEOUT_MS = 5000;

async function detect(sdk: MiniSdk): Promise<boolean> {
  try {
    return await sdk.isInMiniApp(DETECT_TIMEOUT_MS);
  } catch {
    return false;
  }
}

/** Fires ready() once per SDK instance, without waiting: a host that never answers must not hold anything up. */
function sendReady(sdk: MiniSdk): void {
  if (readySent.has(sdk)) return;
  readySent.add(sdk);
  try {
    void sdk.actions.ready().catch(() => {});
  } catch {
    // Ignored: the page works without it.
  }
}

/**
 * `framed`: the page is not definitely outside a client (it runs in an iframe or a React Native webview). A plain
 * top-level browser page (`framed` false) changes nothing and returns null: links stay plain.
 *
 * A framed page calls ready() once right away (the slim pages are server-rendered, so their content already shows),
 * whether or not detection confirms the client: the splash screen must clear even if the client's context is slow, and
 * ready() is harmless elsewhere. Only after detection confirms the client does it route link clicks through the SDK
 * and pad the body by the client's safe-area insets; it then returns a cleanup. Unconfirmed: null.
 *
 * `onOpen` (optional) is called once with the page's open event: surface "web" when the page is not framed or
 * detection does not confirm a client, else surface "farcaster" with the context's location.type (farcasterOpen).
 */
export async function startMiniApp(
  sdk: MiniSdk,
  doc: DocLike,
  framed: boolean,
  onOpen: (open: MiniAppOpen) => void = () => {},
): Promise<(() => void) | null> {
  const reportOpen = (open: MiniAppOpen) => {
    try {
      onOpen(open);
    } catch {
      // Ignored: analytics never break the page.
    }
  };
  if (!framed) {
    reportOpen(WEB_OPEN);
    return null;
  }
  sendReady(sdk);
  if (!(await detect(sdk))) {
    reportOpen(WEB_OPEN);
    return null;
  }

  const origin = doc.location.origin;
  const onClick = (event: ClickLike) => {
    handleMiniClick(event, sdk, origin);
  };
  doc.addEventListener("click", onClick);

  let context: Awaited<MiniSdk["context"]> = undefined;
  try {
    context = await sdk.context;
  } catch {
    context = undefined;
  }
  reportOpen(farcasterOpen(context?.location));
  const padding = safeAreaPadding(context?.client?.safeAreaInsets);
  const style = doc.body.style;
  const before = { top: style.paddingTop, bottom: style.paddingBottom, left: style.paddingLeft, right: style.paddingRight };
  if (padding) {
    style.paddingTop = `${padding.top}px`;
    style.paddingBottom = `${padding.bottom}px`;
    style.paddingLeft = `${padding.left}px`;
    style.paddingRight = `${padding.right}px`;
  }

  return () => {
    doc.removeEventListener("click", onClick);
    if (padding) {
      style.paddingTop = before.top;
      style.paddingBottom = before.bottom;
      style.paddingLeft = before.left;
      style.paddingRight = before.right;
    }
  };
}
