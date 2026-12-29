"use client";

import { useEffect } from "react";
import { startMiniApp } from "@/lib/mini/bridge";

/** Not definitely outside a client: in an iframe (web clients) or a React Native webview (mobile clients). */
function isFramed(): boolean {
  try {
    return window.parent !== window || Boolean((window as { ReactNativeWebView?: unknown }).ReactNativeWebView);
  } catch {
    return true;
  }
}

/**
 * Loads @farcaster/miniapp-sdk on the slim pages only (this is the one module that imports it; see
 * app/mini/__tests__/sdk-boundary.test.ts) and hands it to startMiniApp. Renders nothing. Outside a Farcaster client,
 * or if the SDK fails to load, the page keeps its plain links.
 */
export function MiniAppSdk() {
  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | null = null;
    import("@farcaster/miniapp-sdk")
      .then(({ sdk }) => startMiniApp(sdk, document, isFramed()))
      .then((stop) => {
        if (cancelled) stop?.();
        else cleanup = stop;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, []);
  return null;
}
