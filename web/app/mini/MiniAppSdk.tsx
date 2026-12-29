"use client";

import { track } from "@vercel/analytics";
import { useEffect } from "react";
import { type MiniAppEntryType, type MiniAppOpen, sendMiniAppOpen } from "@/lib/mini/analytics";
import { startMiniApp } from "@/lib/mini/bridge";
import { GA_MEASUREMENT_ID, MINI_BASE } from "@/lib/site";

// MINIAPP_ENTRIES must list exactly the installed SDK's location types: typecheck fails when they drift apart.
type SdkLocationType = NonNullable<Awaited<(typeof import("@farcaster/miniapp-sdk"))["sdk"]["context"]>["location"]>["type"];
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const entriesMatchSdk: Same<SdkLocationType, MiniAppEntryType> = true;
void entriesMatchSdk;

/** Not definitely outside a client: in an iframe (web clients) or a React Native webview (mobile clients). */
function isFramed(): boolean {
  try {
    return window.parent !== window || Boolean((window as { ReactNativeWebView?: unknown }).ReactNativeWebView);
  } catch {
    return true;
  }
}

/** Sends the open event (lib/mini/analytics.ts) to GA and Vercel. */
function sendOpen(open: MiniAppOpen): void {
  sendMiniAppOpen(
    open,
    {
      beacon: (url) => {
        navigator.sendBeacon(url);
      },
      track: (name, data) => track(name, data),
      blankReferrer: () => Object.defineProperty(document, "referrer", { configurable: true, get: () => "" }),
    },
    // The mini app's base URL on this origin, the same for every page: no path detail, no query.
    { measurementId: GA_MEASUREMENT_ID, pageLocation: `${location.origin}${MINI_BASE}` },
  );
}

/**
 * Loads @farcaster/miniapp-sdk on the slim pages only (this is the one module that imports it; see
 * app/mini/__tests__/sdk-boundary.test.ts) and hands it to startMiniApp. Renders nothing. Outside a Farcaster client,
 * or if the SDK fails to load, the page keeps its plain links.
 *
 * `analytics` (analyticsEnabled(), production only): send the page's one open event. Off: nothing is sent.
 */
export function MiniAppSdk({ analytics = false }: { analytics?: boolean } = {}) {
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    const onOpen = analytics ? sendOpen : undefined;
    import("@farcaster/miniapp-sdk")
      .then(({ sdk }) => startMiniApp(sdk, document, isFramed(), onOpen))
      .then((stop) => {
        if (cancelled) stop?.();
        else cleanup = stop;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [analytics]);
  return null;
}
