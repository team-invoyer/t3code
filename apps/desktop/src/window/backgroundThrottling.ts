import type * as Electron from "electron";

const holds = new WeakMap<Electron.WebContents, Set<string>>();

/**
 * Keeps a hidden page running while `reason` needs it. Chromium has one throttling switch per
 * page, so each feature holds it by name and throttling returns when the last hold is released.
 */
export function holdBackgroundThrottlingOff(
  contents: Electron.WebContents,
  reason: "frame-capture" | "thread-popouts" | "runs-when-closed",
  held: boolean,
): void {
  const reasons = holds.get(contents) ?? new Set<string>();
  holds.set(contents, reasons);
  if (held) reasons.add(reason);
  else reasons.delete(reason);
  restoreBackgroundThrottling(contents);
}

/** Throttles a page again, unless something still needs it running. */
export function restoreBackgroundThrottling(contents: Electron.WebContents): void {
  contents.setBackgroundThrottling((holds.get(contents)?.size ?? 0) === 0);
}
