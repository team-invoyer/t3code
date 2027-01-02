import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { HarnessScheduledRow, HarnessScheduledState } from "@t3tools/contracts/harnessTools";

import { SWITCHED_OFF } from "../scheduled/sealLedger.ts";

interface SealEntry {
  readonly code: string;
  readonly digest: string | null;
  readonly note: string | null;
}

/** Only a sealed digest makes a task `on`; an edit after approval shows as `switchedOff`. */
export function scheduledState(
  task: Pick<ScheduledTask, "enabled">,
  entry: SealEntry | null,
): HarnessScheduledState {
  if (entry === null || entry.code === "") return "needsCode";
  if (entry.digest !== null) return task.enabled ? "on" : "off";
  return entry.note === SWITCHED_OFF ? "switchedOff" : "waiting";
}

export function scheduledRow(
  task: ScheduledTask,
  entry: SealEntry | null,
  seen: string | null,
): HarnessScheduledRow {
  return {
    taskId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    code: entry === null || entry.code === "" ? null : entry.code,
    state: scheduledState(task, entry),
    note: entry?.note ?? null,
    seen,
    nextRunAt: task.nextRunAt,
    lastRunError: task.lastRunError,
    ...(task.blockedByPolicy === undefined ? {} : { cannotRun: task.blockedByPolicy }),
  };
}
