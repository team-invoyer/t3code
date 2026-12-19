import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { handleMessage } from "./background.js";
import { MAX_FRAME_CHARS, MIN_INTERVAL_MS, createMirror, pageAddress } from "./mirror.js";

interface Tab {
  id: number;
  windowId: number;
  active: boolean;
  url?: string;
  title?: string;
}

function fakeChrome() {
  const tabs = new Map<number, Tab>([
    [
      7,
      {
        id: 7,
        windowId: 1,
        active: true,
        url: "https://shop.test/orders/1?token=abc#x",
        title: "Order",
      },
    ],
    [8, { id: 8, windowId: 1, active: false, url: "https://mail.test/inbox", title: "Mail" }],
  ]);
  const windows = new Map([[1, { id: 1, state: "normal" }]]);
  let image = "AAAA";
  const captures: number[] = [];
  const api = {
    tabs: {
      get: vi.fn(async (id: number) => {
        const tab = tabs.get(id);
        if (!tab) throw new Error(`No tab with id: ${id}`);
        return { ...tab };
      }),
      // Like Chrome: captures whichever tab is active in the window.
      captureVisibleTab: vi.fn(async (windowId: number) => {
        const active = [...tabs.values()].find((tab) => tab.windowId === windowId && tab.active);
        captures.push(active?.id ?? -1);
        return `data:image/jpeg;base64,${image}-${active?.id}`;
      }),
    },
    windows: { get: vi.fn(async (id: number) => windows.get(id)) },
  };
  return {
    api,
    tabs,
    windows,
    captures,
    setImage: (next: string) => (image = next),
  };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createMirror", () => {
  it("captures nothing until started", async () => {
    const chrome = fakeChrome();
    const posted: unknown[] = [];
    createMirror({ api: chrome.api, post: (m: unknown) => posted.push(m) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(chrome.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it("throttles captures to at most two per second", async () => {
    const chrome = fakeChrome();
    let n = 0;
    chrome.api.tabs.captureVisibleTab.mockImplementation(
      async () => `data:image/jpeg;base64,frame-${n++}`,
    );
    const mirror = createMirror({ api: chrome.api, post: () => {} });
    mirror.start(7);
    await vi.advanceTimersByTimeAsync(5_000);
    const calls = chrome.api.tabs.captureVisibleTab.mock.calls.length;
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThanOrEqual(5_000 / MIN_INTERVAL_MS + 1);
  });

  it("sends only image, tabId, origin + path and title", async () => {
    const chrome = fakeChrome();
    const posted: Array<Record<string, unknown>> = [];
    const mirror = createMirror({
      api: chrome.api,
      post: (m: Record<string, unknown>) => posted.push(m),
    });
    mirror.start(7);
    await flush();
    expect(posted).toEqual([
      {
        type: "mirror_frame",
        tabId: 7,
        jpeg: "AAAA-7",
        url: "https://shop.test/orders/1",
        title: "Order",
      },
    ]);
    expect(JSON.stringify(posted)).not.toContain("token");
  });

  it("skips a frame identical to the last one", async () => {
    const chrome = fakeChrome();
    const posted: unknown[] = [];
    const mirror = createMirror({ api: chrome.api, post: (m: unknown) => posted.push(m) });
    mirror.start(7);
    await vi.advanceTimersByTimeAsync(MIN_INTERVAL_MS * 3);
    expect(posted).toHaveLength(1);
    chrome.setImage("BBBB");
    await vi.advanceTimersByTimeAsync(MIN_INTERVAL_MS);
    expect(posted).toHaveLength(2);
  });

  it("drops a frame too big for the server line cap", async () => {
    const chrome = fakeChrome();
    chrome.setImage("x".repeat(MAX_FRAME_CHARS + 1));
    const posted: unknown[] = [];
    createMirror({ api: chrome.api, post: (m: unknown) => posted.push(m) }).start(7);
    await flush();
    expect(posted).toEqual([]);
  });

  it("never captures when the smoke tab is not the active one, and says paused", async () => {
    const chrome = fakeChrome();
    const posted: Array<Record<string, unknown>> = [];
    createMirror({ api: chrome.api, post: (m: Record<string, unknown>) => posted.push(m) }).start(
      8,
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(chrome.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
    expect(posted).toEqual([{ type: "mirror_state", tabId: 8, state: "paused" }]);
  });

  it("pauses while the window is minimized", async () => {
    const chrome = fakeChrome();
    chrome.windows.set(1, { id: 1, state: "minimized" });
    const posted: Array<Record<string, unknown>> = [];
    createMirror({ api: chrome.api, post: (m: Record<string, unknown>) => posted.push(m) }).start(
      7,
    );
    await flush();
    expect(chrome.api.tabs.captureVisibleTab).not.toHaveBeenCalled();
    expect(posted).toEqual([{ type: "mirror_state", tabId: 7, state: "paused" }]);
  });

  it("drops a capture when the owner switched tabs during it", async () => {
    const chrome = fakeChrome();
    chrome.api.tabs.captureVisibleTab.mockImplementationOnce(async () => {
      chrome.tabs.get(7)!.active = false;
      chrome.tabs.get(8)!.active = true;
      return "data:image/jpeg;base64,MAIL";
    });
    const posted: unknown[] = [];
    createMirror({ api: chrome.api, post: (m: unknown) => posted.push(m) }).start(7);
    await flush();
    expect(JSON.stringify(posted)).not.toContain("MAIL");
  });

  it("reports a closed tab and stops", async () => {
    const chrome = fakeChrome();
    chrome.tabs.delete(7);
    const posted: unknown[] = [];
    const mirror = createMirror({ api: chrome.api, post: (m: unknown) => posted.push(m) });
    mirror.start(7);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(posted).toEqual([{ type: "mirror_state", tabId: 7, state: "closed" }]);
    expect(mirror.tabId).toBeNull();
  });

  it("stops capturing on stop", async () => {
    const chrome = fakeChrome();
    const mirror = createMirror({ api: chrome.api, post: () => {} });
    mirror.start(7);
    await flush();
    mirror.stop();
    const calls = chrome.api.tabs.captureVisibleTab.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(chrome.api.tabs.captureVisibleTab.mock.calls.length).toBe(calls);
  });

  it("only ever captures the started tab", async () => {
    const chrome = fakeChrome();
    const mirror = createMirror({ api: chrome.api, post: () => {} });
    mirror.start(7);
    await vi.advanceTimersByTimeAsync(1_000);
    chrome.tabs.get(7)!.active = false;
    chrome.tabs.get(8)!.active = true;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(new Set(chrome.captures)).toEqual(new Set([7]));
  });
});

describe("pageAddress", () => {
  it("keeps origin and path only", () => {
    expect(pageAddress("https://a.test:8443/x/y?session=1#frag")).toBe("https://a.test:8443/x/y");
    expect(pageAddress("about:blank")).toBe("about:blank");
    expect(pageAddress("not a url")).toBe("");
  });
});

describe("handleMessage", () => {
  it("routes mirror start/stop and ignores unknown messages", () => {
    const mirror = { start: vi.fn(), stop: vi.fn() };
    const onFill = vi.fn();
    expect(handleMessage({ type: "mirror_start", tabId: 7 }, { mirror, onFill })).toBe(true);
    expect(mirror.start).toHaveBeenCalledWith(7);
    expect(handleMessage({ type: "mirror_start", tabId: "7" }, { mirror, onFill })).toBe(false);
    expect(handleMessage({ type: "mirror_stop" }, { mirror, onFill })).toBe(true);
    expect(mirror.stop).toHaveBeenCalled();
    expect(handleMessage({ type: "eval", code: "x" }, { mirror, onFill })).toBe(false);
    expect(onFill).not.toHaveBeenCalled();
  });
});
