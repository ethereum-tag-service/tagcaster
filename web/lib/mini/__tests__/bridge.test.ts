import { describe, expect, it, vi } from "vitest";
import { farcasterCastUrl } from "@/lib/links";
import { DETECT_TIMEOUT_MS, handleMiniClick, miniLinkAction, safeAreaPadding, startMiniApp, type MiniSdk } from "@/lib/mini/bridge";

const ORIGIN = "https://tagcaster.app";
const HASH = "0x6a112e2d35e2d2008e25dd29811e8769d1edd9ca";

function mockSdk({ inMiniApp = true, context = {} as unknown, detectFails = false } = {}) {
  return {
    isInMiniApp: vi.fn<(timeoutMs?: number) => Promise<boolean>>(() =>
      detectFails ? Promise.reject(new Error("no host")) : Promise.resolve(inMiniApp),
    ),
    context: Promise.resolve(context) as MiniSdk["context"],
    actions: {
      ready: vi.fn<() => Promise<void>>(() => Promise.resolve()),
      openUrl: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
      viewCast: vi.fn<(options: { hash: string }) => Promise<void>>(() => Promise.resolve()),
    },
  };
}

function click(href: string | null, overrides: Partial<{ button: number; metaKey: boolean; defaultPrevented: boolean; download: boolean }> = {}) {
  const anchor = href === null ? null : { href, hasAttribute: (name: string) => name === "download" && Boolean(overrides.download) };
  return {
    defaultPrevented: overrides.defaultPrevented ?? false,
    button: overrides.button ?? 0,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: { closest: () => anchor } as unknown as EventTarget,
    preventDefault: vi.fn(),
  };
}

function fakeDoc() {
  const listeners = new Set<(event: ReturnType<typeof click>) => void>();
  return {
    listeners,
    location: { origin: ORIGIN },
    body: { style: { paddingTop: "", paddingBottom: "", paddingLeft: "", paddingRight: "" } },
    addEventListener: (_type: "click", l: (event: ReturnType<typeof click>) => void) => void listeners.add(l),
    removeEventListener: (_type: "click", l: (event: ReturnType<typeof click>) => void) => void listeners.delete(l),
    dispatch(event: ReturnType<typeof click>) {
      for (const l of listeners) l(event);
    },
  };
}

describe("miniLinkAction", () => {
  it("slim pages on this origin navigate as usual", () => {
    expect(miniLinkAction("/mini", ORIGIN)).toEqual({ kind: "navigate" });
    expect(miniLinkAction("/mini/tag/farcaster?cursor=abc", ORIGIN)).toEqual({ kind: "navigate" });
    expect(miniLinkAction(`${ORIGIN}/mini/about`, ORIGIN)).toEqual({ kind: "navigate" });
  });

  it("site pages (taggers, full feed) open with openUrl, also on this origin", () => {
    expect(miniLinkAction(`${ORIGIN}/tagger/0xabc`, ORIGIN)).toEqual({ kind: "openUrl", url: `${ORIGIN}/tagger/0xabc` });
    expect(miniLinkAction(`${ORIGIN}/`, ORIGIN)).toEqual({ kind: "openUrl", url: `${ORIGIN}/` });
    expect(miniLinkAction("/minimal", ORIGIN)).toEqual({ kind: "openUrl", url: `${ORIGIN}/minimal` });
    // A /mini path on another origin is not one of our slim pages.
    expect(miniLinkAction("https://example.com/mini", ORIGIN)).toEqual({ kind: "openUrl", url: "https://example.com/mini" });
  });

  it("a farcaster.xyz cast link by full hash opens with viewCast", () => {
    expect(miniLinkAction(`https://farcaster.xyz/~/conversations/${HASH.toUpperCase().replace("0X", "0x")}`, ORIGIN)).toEqual({
      kind: "viewCast",
      hash: HASH,
    });
  });

  it("the cast cards' Farcaster links (farcasterCastUrl) open with viewCast", () => {
    expect(miniLinkAction(farcasterCastUrl(HASH) ?? "", ORIGIN)).toEqual({ kind: "viewCast", hash: HASH });
  });

  it("other Farcaster URLs and external links open with openUrl", () => {
    expect(miniLinkAction("https://farcaster.xyz/alice", ORIGIN)).toEqual({ kind: "openUrl", url: "https://farcaster.xyz/alice" });
    expect(miniLinkAction("https://farcaster.xyz/alice/0x6a112e2d", ORIGIN).kind).toBe("openUrl");
    expect(miniLinkAction(`http://farcaster.xyz/~/conversations/${HASH}`, ORIGIN).kind).toBe("openUrl");
    expect(miniLinkAction("https://sepolia.basescan.org/tx/0x1", ORIGIN).kind).toBe("openUrl");
  });

  it("non-http links are left to the browser", () => {
    expect(miniLinkAction("mailto:feedback@tagcaster.app", ORIGIN)).toEqual({ kind: "navigate" });
    expect(miniLinkAction("javascript:alert(1)", ORIGIN)).toEqual({ kind: "navigate" });
  });
});

describe("handleMiniClick", () => {
  it("routes a cast link to viewCast and prevents the default", () => {
    const sdk = mockSdk();
    const event = click(`https://farcaster.xyz/~/conversations/${HASH}`);
    expect(handleMiniClick(event, sdk, ORIGIN)).toEqual({ kind: "viewCast", hash: HASH });
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(sdk.actions.viewCast).toHaveBeenCalledWith({ hash: HASH });
    expect(sdk.actions.openUrl).not.toHaveBeenCalled();
  });

  it("routes an outside link to openUrl", () => {
    const sdk = mockSdk();
    const event = click("https://tagcaster.app/tagger/0xabc");
    handleMiniClick(event, sdk, ORIGIN);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(sdk.actions.openUrl).toHaveBeenCalledWith("https://tagcaster.app/tagger/0xabc");
  });

  it("leaves slim-page links, modified clicks, prevented clicks and non-links alone", () => {
    const sdk = mockSdk();
    for (const event of [
      click(`${ORIGIN}/mini/tag/farcaster`),
      click("https://example.com", { metaKey: true }),
      click("https://example.com", { button: 1 }),
      click("https://example.com", { defaultPrevented: true }),
      click("https://example.com/file", { download: true }),
      click(null),
    ]) {
      handleMiniClick(event, sdk, ORIGIN);
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(sdk.actions.openUrl).not.toHaveBeenCalled();
    expect(sdk.actions.viewCast).not.toHaveBeenCalled();
  });

  it("a rejected SDK action does not throw", async () => {
    const sdk = mockSdk();
    sdk.actions.openUrl.mockImplementation(() => Promise.reject(new Error("denied")));
    expect(() => handleMiniClick(click("https://example.com"), sdk, ORIGIN)).not.toThrow();
    await Promise.resolve();
  });
});

describe("safeAreaPadding", () => {
  it("clamps each side to 0–200 px and fills missing sides with 0", () => {
    expect(safeAreaPadding({ top: 47, bottom: 34, left: 0, right: 0 })).toEqual({ top: 47, bottom: 34, left: 0, right: 0 });
    expect(safeAreaPadding({ top: -5, bottom: 1e6, left: Number.NaN, right: "8" })).toEqual({ top: 0, bottom: 200, left: 0, right: 0 });
  });

  it("is null without insets", () => {
    expect(safeAreaPadding(undefined)).toBeNull();
    expect(safeAreaPadding("10px")).toBeNull();
  });
});

describe("startMiniApp", () => {
  it("inside a client: pads by the safe areas, calls ready() once, routes clicks; cleanup undoes it", async () => {
    const sdk = mockSdk({ context: { client: { safeAreaInsets: { top: 47, bottom: 34, left: 0, right: 0 } } } });
    const doc = fakeDoc();
    const stop = await startMiniApp(sdk, doc, true);
    expect(stop).toBeTypeOf("function");
    expect(sdk.isInMiniApp).toHaveBeenCalledWith(DETECT_TIMEOUT_MS);
    expect(sdk.actions.ready).toHaveBeenCalledOnce();
    expect(doc.body.style).toEqual({ paddingTop: "47px", paddingBottom: "34px", paddingLeft: "0px", paddingRight: "0px" });

    doc.dispatch(click("https://sepolia.scan.ets.xyz/records/1"));
    expect(sdk.actions.openUrl).toHaveBeenCalledWith("https://sepolia.scan.ets.xyz/records/1");

    stop?.();
    expect(doc.listeners.size).toBe(0);
    expect(doc.body.style).toEqual({ paddingTop: "", paddingBottom: "", paddingLeft: "", paddingRight: "" });

    // A second start (Strict Mode, remount) does not call ready() again.
    const again = await startMiniApp(sdk, doc, true);
    expect(sdk.actions.ready).toHaveBeenCalledOnce();
    again?.();
  });

  it("without safe-area insets, leaves the body padding alone", async () => {
    const sdk = mockSdk({ context: { client: {} } });
    const doc = fakeDoc();
    await startMiniApp(sdk, doc, true);
    expect(doc.body.style.paddingTop).toBe("");
    expect(sdk.actions.ready).toHaveBeenCalledOnce();
  });

  it("a plain top-level browser page: nothing changes, not even ready(), and no detection", async () => {
    const sdk = mockSdk();
    const doc = fakeDoc();
    expect(await startMiniApp(sdk, doc, false)).toBeNull();
    expect(doc.listeners.size).toBe(0);
    expect(doc.body.style.paddingTop).toBe("");
    expect(sdk.actions.ready).not.toHaveBeenCalled();
    expect(sdk.isInMiniApp).not.toHaveBeenCalled();
  });

  it("framed but detection says no or fails (slow host context): ready() is still called, links stay plain", async () => {
    for (const sdk of [mockSdk({ inMiniApp: false }), mockSdk({ detectFails: true })]) {
      const doc = fakeDoc();
      expect(await startMiniApp(sdk, doc, true)).toBeNull();
      expect(sdk.actions.ready).toHaveBeenCalledOnce();
      expect(doc.listeners.size).toBe(0);
      expect(doc.body.style.paddingTop).toBe("");
    }
  });

  it("ready() is sent before detection settles, and the cleanup is returned even if ready() never settles", async () => {
    const sdk = mockSdk({ context: { client: { safeAreaInsets: { top: 10, bottom: 0, left: 0, right: 0 } } } });
    sdk.actions.ready.mockImplementation(() => new Promise<void>(() => {}));
    let answer: (v: boolean) => void = () => {};
    sdk.isInMiniApp.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const doc = fakeDoc();
    const started = startMiniApp(sdk, doc, true);
    expect(sdk.actions.ready).toHaveBeenCalledOnce();
    answer(true);
    const stop = await started;
    expect(stop).toBeTypeOf("function");
    expect(doc.body.style.paddingTop).toBe("10px");
    stop?.();
    expect(doc.listeners.size).toBe(0);
    expect(doc.body.style.paddingTop).toBe("");
  });

  it("a ready() that throws synchronously does not break the start", async () => {
    const sdk = mockSdk();
    sdk.actions.ready.mockImplementation(() => {
      throw new Error("no host");
    });
    expect(await startMiniApp(sdk, fakeDoc(), true)).toBeTypeOf("function");
  });

  it("never logs (sdk.context is untrusted and stays out of logs)", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    const sdk = mockSdk({ context: { user: { fid: 1, username: "alice" }, client: { safeAreaInsets: { top: 1, bottom: 1, left: 1, right: 1 } } } });
    sdk.actions.ready.mockImplementation(() => Promise.reject(new Error("ready failed")));
    const doc = fakeDoc();
    const stop = await startMiniApp(sdk, doc, true);
    doc.dispatch(click("https://example.com"));
    stop?.();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

describe("startMiniApp open event (onOpen)", () => {
  const fullContext = {
    user: { fid: 977233, username: "alice", displayName: "Alice", pfpUrl: "https://i.example/a.png" },
    client: { clientFid: 9152, added: true, notificationDetails: { url: "https://api.example/notify", token: "secret-token" } },
    location: { type: "notification", notification: { notificationId: "n-1", title: "New #farcaster", body: "@alice tagged" } },
  };

  it("in a confirmed client: surface farcaster and the location type, nothing else", async () => {
    const onOpen = vi.fn();
    await startMiniApp(mockSdk({ context: fullContext }), fakeDoc(), true, onOpen);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen.mock.calls[0][0]).toEqual({ surface: "farcaster", entry: "notification" });
  });

  it("a plain browser page, or a frame detection does not confirm: surface web", async () => {
    for (const [sdk, framed] of [
      [mockSdk(), false],
      [mockSdk({ inMiniApp: false }), true],
      [mockSdk({ detectFails: true }), true],
    ] as const) {
      const onOpen = vi.fn();
      await startMiniApp(sdk, fakeDoc(), framed, onOpen);
      expect(onOpen.mock.calls).toEqual([[{ surface: "web", entry: "web" }]]);
    }
  });

  it("context that fails or has no location: entry other", async () => {
    const failing = mockSdk();
    failing.context = Promise.reject(new Error("no context"));
    for (const sdk of [failing, mockSdk({ context: { client: {} } })]) {
      const onOpen = vi.fn();
      await startMiniApp(sdk, fakeDoc(), true, onOpen);
      expect(onOpen.mock.calls).toEqual([[{ surface: "farcaster", entry: "other" }]]);
    }
  });

  it("a throwing onOpen does not break the page", async () => {
    const stop = await startMiniApp(mockSdk(), fakeDoc(), true, () => {
      throw new Error("analytics down");
    });
    expect(stop).toBeTypeOf("function");
  });
});
