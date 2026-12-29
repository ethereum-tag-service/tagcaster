"use client";

import { useEffect } from "react";
import { startMiniApp } from "@/lib/mini/bridge";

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
      .then(({ sdk }) => startMiniApp(sdk, document))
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
