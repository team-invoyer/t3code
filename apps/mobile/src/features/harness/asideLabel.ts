import { isIndefiniteSnooze } from "@t3tools/client-runtime/state/thread-settled";
import { msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Later, until 09:00" for a chat that is put aside; with the day from 24 hours on. */
export function asideLabel(
  until: string,
  nowMs: number,
  /** Leaves the day out for a time on the day of `nowMs`. */
  formatTime: (iso: string, nowMs: number) => string,
  resolve: MessageResolver,
): string {
  const untilMs = Date.parse(until);
  if (!(untilMs > nowMs) || isIndefiniteSnooze(until)) return resolve(msg("Later"));
  const time = formatTime(until, untilMs - nowMs < DAY_MS ? untilMs : nowMs);
  return resolve(msg`Later, until ${{ time }}`);
}
