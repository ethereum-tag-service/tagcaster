"use client";

import { track } from "@vercel/analytics";
import { useEffect } from "react";
import { type MiniAppEntryType, type MiniAppOpen, sendMiniAppOpen } from "@/lib/mini/analytics";
import { type MiniAuth, setMiniAuth } from "@/lib/mini/api-client";
import { contextFid, hostIsWeb, startMiniApp } from "@/lib/mini/bridge";

// MINIAPP_ENTRIES must list exactly the installed SDK's location types: typecheck fails when they drift apart.
type SdkLocationType = NonNullable<Awaited<(typeof import("@farcaster/miniapp-sdk"))["sdk"]["context"]>["location"]>["type"];
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const entriesMatchSdk: Same<SdkLocationType, MiniAppEntryType> = true;
void entriesMatchSdk;

function inReactNative(): boolean {
  try {
    return Boolean((window as { ReactNativeWebView?: unknown }).ReactNativeWebView);
  } catch {
    return false;
  }
}

/** Not definitely outside a client: in an iframe (web clients) or a React Native webview (mobile clients). */
function isFramed(): boolean {
  try {
    return window.parent !== window || inReactNative();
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
 * confirmed client, null otherwise, so the follow button can tell "outside Farcaster" from "not known yet". The handle
 * says whether the client is Farcaster web (`web`, from hostIsWeb in lib/mini/bridge.ts), where sign-in is asked for
 * only after a tap (tagcaster-88r.51), and reads the token Quick Auth already holds (`token`) without asking.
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
        if (!stop) {
          setMiniAuth(null);
          return stop;
        }
        // Quick Auth for our API (lib/mini/api-client.ts) only inside a confirmed client; null elsewhere. On Farcaster
        // web the client asks for sign-in only after a tap (tagcaster-88r.51); the context only picks web or mobile.
        // Awaited in a try, never `.catch`: sdk.context is a comlink proxy, on which `.catch` is a call to the host.
        let context: unknown;
        try {
          context = await sdk.context;
        } catch {
          context = undefined;
        }
        const quickAuth = sdk.quickAuth;
        // `fid`: the account the client reports, untrusted; only a stored session for that same fid is used
        // (tagcaster-88r.52).
        const auth: MiniAuth = {
          getToken: () => quickAuth.getToken(),
          get token() {
            return quickAuth.token;
          },
          web: hostIsWeb(context, inReactNative()),
          fid: contextFid(context),
        };
        setMiniAuth(auth);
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
