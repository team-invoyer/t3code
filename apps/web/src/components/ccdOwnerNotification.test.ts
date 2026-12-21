import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { notifyNewOwnerNotices, showOwnerNotification } from "./ccdOwnerNotification";

function stubNotification(permission: NotificationPermission) {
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
  vi.stubGlobal("document", { visibilityState: "hidden", hasFocus: () => false });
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
      showOwnerNotification({ mode, title: "KAS-042", body: "Ready", onClick: () => {} }),
    ).toBe(true);
    expect(created).toEqual([{ title: "KAS-042", body: "Ready" }]);
  });

  it("shows nothing when permission was denied", () => {
    const created = stubNotification("denied");
    expect(
      showOwnerNotification({ mode, title: "KAS-042", body: "Ready", onClick: () => {} }),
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
