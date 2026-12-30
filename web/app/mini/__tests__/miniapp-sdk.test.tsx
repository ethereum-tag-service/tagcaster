// @vitest-environment happy-dom
//
// MiniAppSdk hands Quick Auth to the API client with the web or mobile choice (tagcaster-88r.51). The SDK's context
// is a comlink proxy: only `then` is local, every other property is a call to the host. A host whose proxy has no
// `catch` must still give a handle, never null (null would read as outside Farcaster).

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MiniAuth } from "@/lib/mini/api-client";

const handed = vi.hoisted(() => ({ auth: [] as (MiniAuth | null)[] }));
vi.mock("@/lib/mini/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mini/api-client")>();
  return { ...actual, setMiniAuth: (auth: MiniAuth | null) => handed.auth.push(auth) };
});

const host = vi.hoisted(() => ({ context: undefined as unknown, getToken: undefined as unknown, token: undefined as string | undefined }));
/** Like comlink: `then` resolves with the host's value; anything else is a remote call that fails. */
function proxyOf(value: unknown) {
  return new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === "then" ? (resolve: (v: unknown) => void) => resolve(value) : () => Promise.reject(new TypeError(`host has no ${String(prop)}`)),
    },
  );
}
vi.mock("@farcaster/miniapp-sdk", () => ({
  sdk: {
    isInMiniApp: () => Promise.resolve(true),
    get context() {
      return proxyOf(host.context);
    },
    actions: { ready: () => Promise.resolve(), openUrl: () => Promise.resolve(), viewCast: () => Promise.resolve() },
    quickAuth: {
      getToken: () => (host.getToken as () => Promise<{ token: string }>)(),
      get token() {
        return host.token;
      },
    },
  },
}));

import { MiniAppSdk } from "@/app/mini/MiniAppSdk";

const parent = Object.getOwnPropertyDescriptor(window, "parent");
afterEach(() => {
  cleanup();
  handed.auth = [];
  delete (window as { ReactNativeWebView?: unknown }).ReactNativeWebView;
  if (parent) Object.defineProperty(window, "parent", parent);
});

/** In an iframe: a parent window that is not this one. */
function inIframe() {
  Object.defineProperty(window, "parent", { value: {}, configurable: true });
}

describe("MiniAppSdk: Quick Auth with web or mobile", () => {
  it("Farcaster web (platformType 'web', iframe): a handle marked web; nothing asks for a token", async () => {
    inIframe();
    host.context = { client: { platformType: "web" } };
    const getToken = vi.fn(() => Promise.resolve({ token: "t" }));
    host.getToken = getToken;
    host.token = undefined;
    render(<MiniAppSdk />);
    await waitFor(() => expect(handed.auth).toHaveLength(1));
    const auth = handed.auth[0];
    expect(auth).not.toBeNull();
    expect(auth?.web).toBe(true);
    expect(auth?.token).toBeUndefined();
    host.token = "kept";
    expect(auth?.token).toBe("kept");
    expect(getToken).not.toHaveBeenCalled();
  });

  it("a mobile client (React Native webview): a handle not marked web", async () => {
    (window as { ReactNativeWebView?: unknown }).ReactNativeWebView = { postMessage: () => {} };
    host.context = { client: { platformType: "mobile" } };
    render(<MiniAppSdk />);
    await waitFor(() => expect(handed.auth).toHaveLength(1));
    expect(handed.auth[0]).not.toBeNull();
    expect(handed.auth[0]?.web).toBe(false);
  });

  it("the context decides over the guess: platformType 'mobile' in an iframe is not web", async () => {
    inIframe();
    host.context = { client: { platformType: "mobile" } };
    render(<MiniAppSdk />);
    await waitFor(() => expect(handed.auth).toHaveLength(1));
    expect(handed.auth[0]).not.toBeNull();
    expect(handed.auth[0]?.web).toBe(false);
  });

  it("no platformType: an iframe is web, a React Native webview is not", async () => {
    inIframe();
    host.context = { client: {} };
    render(<MiniAppSdk />);
    await waitFor(() => expect(handed.auth).toHaveLength(1));
    expect(handed.auth[0]?.web).toBe(true);
  });

  it("outside a client (no iframe, no webview): null", async () => {
    render(<MiniAppSdk />);
    await waitFor(() => expect(handed.auth).toHaveLength(1));
    expect(handed.auth[0]).toBeNull();
  });

  it("hands over the fid the context reports (tagcaster-88r.52), and none when it is missing or not a fid", async () => {
    inIframe();
    const cases: [unknown, number | undefined][] = [
      [{ client: { platformType: "web" }, user: { fid: 42 } }, 42],
      [{ client: { platformType: "web" } }, undefined],
      [{ client: { platformType: "web" }, user: { fid: "42" } }, undefined],
      [{ client: { platformType: "web" }, user: { fid: 0 } }, undefined],
      [{ client: { platformType: "web" }, user: { fid: 1.5 } }, undefined],
    ];
    for (const [context, fid] of cases) {
      handed.auth = [];
      host.context = context;
      const { unmount } = render(<MiniAppSdk />);
      await waitFor(() => expect(handed.auth).toHaveLength(1));
      expect(handed.auth[0]?.fid).toBe(fid);
      unmount();
    }
  });
});
