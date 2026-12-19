// Contract: U22-contract.md v3 mirror. View-only frames of the one tab the smoke run uses, sent
// only between `mirror_start` and `mirror_stop` (the server sends those as viewers come and go).

/** Chrome allows 2 captureVisibleTab calls per second; captures start at least this far apart. */
export const MIN_INTERVAL_MS = 500;
/** Above this a frame line would outgrow the server's 1 MiB line cap; it is dropped. */
export const MAX_FRAME_CHARS = 900_000;
const JPEG_QUALITY = 50;
const JPEG_PREFIX = "data:image/jpeg;base64,";

/** Origin + path only: query strings and fragments carry tokens. */
export const pageAddress = (url) => {
  try {
    const parsed = new URL(url);
    return parsed.origin === "null"
      ? `${parsed.protocol}${parsed.pathname}`
      : `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "";
  }
};

export function createMirror({ api, post, intervalMs = MIN_INTERVAL_MS }) {
  let tabId = null;
  let timer = null;
  let lastFrame = null;
  let lastState = null;

  const stop = () => {
    tabId = null;
    clearTimeout(timer);
    timer = null;
  };

  const state = (id, value) => {
    lastFrame = null;
    if (lastState === value) return;
    lastState = value;
    post({ type: "mirror_state", tabId: id, state: value });
  };

  const schedule = (id) => {
    if (tabId === id) timer = setTimeout(() => tick(id), intervalMs);
  };

  const tick = async (id) => {
    if (tabId !== id) return;
    const tab = await api.tabs.get(id).catch(() => null);
    if (tabId !== id) return;
    if (!tab) {
      state(id, "closed");
      stop();
      return;
    }
    const win = await api.windows.get(tab.windowId).catch(() => null);
    if (tabId !== id) return;
    // captureVisibleTab captures whatever tab is active in the window, so only an active tab in
    // a visible window is ours to capture.
    if (!tab.active || !win || win.state === "minimized") {
      state(id, "paused");
      schedule(id);
      return;
    }
    const dataUrl = await api.tabs
      .captureVisibleTab(tab.windowId, { format: "jpeg", quality: JPEG_QUALITY })
      .catch(() => null);
    // Re-read: the owner may have switched tabs while the capture ran.
    const after = await api.tabs.get(id).catch(() => null);
    if (tabId !== id) return;
    const stillOurs =
      after?.active === true && after.windowId === tab.windowId && after.url === tab.url;
    if (typeof dataUrl === "string" && dataUrl.startsWith(JPEG_PREFIX) && stillOurs) {
      const frame = {
        type: "mirror_frame",
        tabId: id,
        jpeg: dataUrl.slice(JPEG_PREFIX.length),
        url: pageAddress(tab.url ?? ""),
        title: typeof tab.title === "string" ? tab.title : "",
      };
      const key = `${frame.url}\n${frame.title}\n${frame.jpeg}`;
      if (key !== lastFrame && frame.jpeg.length <= MAX_FRAME_CHARS) {
        lastFrame = key;
        lastState = "live";
        post(frame);
      }
    }
    schedule(id);
  };

  return {
    start: (id) => {
      if (tabId === id) return;
      stop();
      tabId = id;
      lastFrame = null;
      lastState = null;
      void tick(id);
    },
    stop,
    get tabId() {
      return tabId;
    },
  };
}
