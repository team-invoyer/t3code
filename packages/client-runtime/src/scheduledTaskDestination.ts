import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { ScheduledTaskThreadMode } from "@t3tools/contracts/scheduledTask";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { filterSearchableThreads, threadTitleMatchesQuery } from "./state/threadSearch.ts";

/**
 * What a run can go to. A server that starts no thread for a task (`needsThread`) offers no new one:
 * a new task then takes another mode, and only a saved one still shows that it has it.
 */
export function scheduledTaskThreadModes(
  mode: ScheduledTaskThreadMode,
  { needsThread, saved }: { readonly needsThread: string | undefined; readonly saved: boolean },
): {
  readonly mode: ScheduledTaskThreadMode;
  readonly offered: ReadonlyArray<ScheduledTaskThreadMode>;
} {
  const all = ScheduledTaskThreadMode.literals;
  if (needsThread === undefined) return { mode, offered: all };
  return {
    mode: mode === "new_thread" && !saved ? "continue" : mode,
    offered: all.filter((one) => one !== "new_thread"),
  };
}

/** Picker rows for a task's destination: the current thread first, then the rest newest first. */
export function scheduledTaskDestinationRows(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  target: {
    readonly environmentId: EnvironmentId | null;
    readonly projectId: string | null;
    readonly current: { readonly id: ThreadId; readonly title: string } | null;
    readonly query: string;
    /** Shown for threads without a title; each client translates it. */
    readonly untitledTitle: string;
  },
): ReadonlyArray<{ readonly id: ThreadId; readonly title: string }> {
  const others = filterSearchableThreads(threads)
    .filter(
      (thread) =>
        thread.environmentId === target.environmentId &&
        thread.projectId === target.projectId &&
        thread.id !== target.current?.id &&
        threadTitleMatchesQuery(thread.title, target.query),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map((thread) => ({ id: thread.id, title: thread.title.trim() || target.untitledTitle }));
  return target.current !== null && threadTitleMatchesQuery(target.current.title, target.query)
    ? [target.current, ...others]
    : others;
}
