import {
  formatRelativeElapsed,
  relativeTimeElapsedMs,
} from "@t3tools/client-runtime/relative-time";
import type { M } from "gt-react";

/** A row's age: "just now", "5m", "3h", "2d"; "" for an unparseable date. */
export function formatAge(since: string, nowMs: number, m: M): string {
  const elapsedMs = relativeTimeElapsedMs(since, nowMs);
  return elapsedMs === null ? "" : formatRelativeElapsed(elapsedMs, m).value;
}
