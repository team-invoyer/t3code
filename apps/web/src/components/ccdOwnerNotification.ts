import { ownerText } from "@t3tools/shared/ownerText";
import type { NotificationMode } from "@t3tools/contracts/settings";

import { hasDesktopNotifications } from "../threadNotifications";

const seenByThread = new Map<string, Set<string>>();

/**
 * Calls `show` once for each `PushNotification` a thread makes while it is open here. The
 * notices already in the thread when it is first seen are history and stay quiet.
 */
export function notifyNewOwnerNotices(
  threadKey: string,
  notices: ReadonlyArray<{ readonly itemId: string; readonly message: string }>,
  show: (message: string) => void,
): void {
  const seen = seenByThread.get(threadKey);
  if (seen === undefined) {
    seenByThread.set(threadKey, new Set(notices.map((notice) => notice.itemId)));
    return;
  }
  for (const notice of notices) {
    if (seen.has(notice.itemId)) continue;
    seen.add(notice.itemId);
    show(notice.message);
  }
}

/** A desktop notification, as the thread notifications show them; false when none was shown. */
export function showOwnerNotification(input: {
  readonly mode: NotificationMode;
  readonly title: string;
  readonly body: string;
  /** The thread is the route this window shows. */
  readonly threadOnScreen: boolean;
  readonly onClick: () => void;
}): boolean {
  if (
    !hasDesktopNotifications(input.mode) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted" ||
    // The owner is looking at the thread: the message is on screen already.
    (input.threadOnScreen && document.visibilityState === "visible" && document.hasFocus())
  ) {
    return false;
  }
  try {
    const notification = new Notification(ownerText(input.title), {
      body: ownerText(input.body),
      silent: true,
    });
    notification.addEventListener("click", () => {
      notification.close();
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      input.onClick();
    });
    return true;
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
    return false;
  }
}
