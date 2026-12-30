import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { notifyNewOwnerNotices, showOwnerNotification } from "./ccdOwnerNotification";

function stubNotification(permission: NotificationPermission, focused = false) {
  const created: Array<{ title: string; body: string | undefined }> = [];
  class FakeNotification {
    static permission = permission;
    constructor(title: string, options?: NotificationOptions) {
      created.push({ title, body: options?.body });
    }
    addEventListener() {}
    close() {}
  }
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal(
    "document",
    focused
      ? { visibilityState: "visible", hasFocus: () => true }
      : { visibilityState: "hidden", hasFocus: () => false },
  );
  return created;
}

const mode = "notifications" as const;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("showOwnerNotification", () => {
  it("shows a desktop notification when permission is granted", () => {
    const created = stubNotification("granted");
    expect(
      showOwnerNotification({
        mode,
        title: "ABC-042",
        body: "Ready",
        threadOnScreen: false,
        onClick: () => {},
      }),
    ).toBe(true);
    expect(created).toEqual([{ title: "ABC-042", body: "Ready" }]);
  });

  it("tells the owner in their own words", () => {
    const created = stubNotification("granted");
    showOwnerNotification({
      mode,
      title: "ABC-042 Smoke test the cart",
      body: "Smoke NOT RUN",
      threadOnScreen: false,
      onClick: () => {},
    });
    expect(created).toEqual([{ title: "ABC-042 Test the cart", body: "Test NOT RUN" }]);
  });

  it("stays quiet only while the focused window shows that thread", () => {
    const created = stubNotification("granted", true);
    const show = (threadOnScreen: boolean) =>
      showOwnerNotification({
        mode,
        title: "ABC-042",
        body: "Ready",
        threadOnScreen,
        onClick: () => {},
      });
    expect(show(true)).toBe(false);
    // The window has focus, but on another route: the notice is not on screen.
    expect(show(false)).toBe(true);
    expect(created).toEqual([{ title: "ABC-042", body: "Ready" }]);
  });

  it("shows nothing when permission was denied", () => {
    const created = stubNotification("denied");
    expect(
      showOwnerNotification({
        mode,
        title: "ABC-042",
        body: "Ready",
        threadOnScreen: false,
        onClick: () => {},
      }),
    ).toBe(false);
    expect(created).toEqual([]);
  });
});

describe("notifyNewOwnerNotices", () => {
  it("stays quiet for notices already there and shows each new one once", () => {
    const shown: string[] = [];
    const show = (message: string) => shown.push(message);
    notifyNewOwnerNotices("env:t-1", [{ itemId: "a", message: "old" }], show);
    notifyNewOwnerNotices("env:t-1", [{ itemId: "a", message: "old" }], show);
    notifyNewOwnerNotices(
      "env:t-1",
      [
        { itemId: "a", message: "old" },
        { itemId: "b", message: "new" },
      ],
      show,
    );
    notifyNewOwnerNotices("env:t-1", [{ itemId: "b", message: "new" }], show);
    expect(shown).toEqual(["new"]);
  });
});
