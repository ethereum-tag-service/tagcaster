"use client";

import { track } from "@vercel/analytics";
import { useEffect } from "react";
import { type MiniAppEntryType, type MiniAppOpen, sendMiniAppOpen } from "@/lib/mini/analytics";
import { type MiniAuth, setMiniAuth } from "@/lib/mini/api-client";
import { startMiniApp } from "@/lib/mini/bridge";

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

/** Sends the open event (lib/mini/analytics.ts) to Vercel Web Analytics. */
function sendOpen(open: MiniAppOpen): void {
  sendMiniAppOpen(open, (name, data) => track(name, data), document);
}

/**
 * Loads @farcaster/miniapp-sdk on the slim pages only (this is the one module that imports it; see
 * app/mini/__tests__/sdk-boundary.test.ts) and hands it to startMiniApp. Renders nothing. Outside a Farcaster client,
 * or if the SDK fails to load, the page keeps its plain links.
 *
 * Once startMiniApp has decided, it hands the SDK's Quick Auth to lib/mini/api-client.ts (setMiniAuth): the handle in a
 * confirmed client, null otherwise, so the follow button can tell "outside Farcaster" from "not known yet".
 *
 * `analytics` (analyticsEnabled(), production only): send the page's one open event. Off: nothing is sent.
 */
export function MiniAppSdk({ analytics = false }: { analytics?: boolean } = {}) {
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    const onOpen = analytics ? sendOpen : undefined;
    import("@farcaster/miniapp-sdk")
      .then(async ({ sdk }) => {
        const stop = await startMiniApp(sdk, document, isFramed(), onOpen);
        // Quick Auth for our API (lib/mini/api-client.ts) only inside a confirmed client; null elsewhere.
        const auth: MiniAuth = sdk.quickAuth;
        setMiniAuth(stop ? auth : null);
        return stop;
      })
      .then((stop) => {
        if (cancelled) stop?.();
        else cleanup = stop;
      })
      .catch(() => setMiniAuth(null));
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [analytics]);
  return null;
}
