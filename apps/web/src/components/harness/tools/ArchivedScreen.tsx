import { useGT } from "gt-react";
import { useState } from "react";

import { ErrorLine, HarnessPage, ListBox, Muted, PillButton, ROW } from "./HarnessPage";
import { type HarnessArchivedThread, useHarnessRead, useHarnessSource } from "./harnessSource";

export interface ArchivedGroup {
  readonly ticketCode: string;
  readonly ticketTitle: string | null;
  readonly threads: ReadonlyArray<HarnessArchivedThread>;
}

/**
 * Groups by task code, newest archive first. Sessions without a code get no group: Harness
 * never shows a "No task" group, every session belongs to a task.
 */
export function groupArchivedByTicket(
  threads: ReadonlyArray<HarnessArchivedThread>,
): ReadonlyArray<ArchivedGroup> {
  const groups = new Map<string, HarnessArchivedThread[]>();
  for (const thread of threads) {
    if (thread.ticketCode === null) continue;
    const group = groups.get(thread.ticketCode);
    if (group) group.push(thread);
    else groups.set(thread.ticketCode, [thread]);
  }
  const latest = (list: ReadonlyArray<HarnessArchivedThread>) =>
    list.reduce((max, thread) => (thread.archivedAt > max ? thread.archivedAt : max), "");
  return [...groups.entries()]
    .map(([ticketCode, list]) => ({
      ticketCode,
      ticketTitle: list.find((thread) => thread.ticketTitle !== null)?.ticketTitle ?? null,
      threads: list.toSorted((a, b) => b.archivedAt.localeCompare(a.archivedAt)),
    }))
    .toSorted((a, b) => latest(b.threads).localeCompare(latest(a.threads)));
}

/** T8: tasks and sessions filed away, grouped by task. Nothing is deleted here. */
export function ArchivedScreen() {
  const gt = useGT();
  const source = useHarnessSource();
  const [archived, reload] = useHarnessRead("archived", (read) => read.archived());
  const [error, setError] = useState<string | null>(null);
  const groups = archived.status === "ready" ? groupArchivedByTicket(archived.data) : [];
  const sessions = groups.reduce((sum, group) => sum + group.threads.length, 0);

  const unarchive = (threadIds: ReadonlyArray<string>) => {
    setError(null);
    source.unarchive(threadIds).then(reload, (failure: Error) => setError(failure.message));
  };

  return (
    <HarnessPage
      title={gt`Archived`}
      subtitle={gt`${{ tasks: groups.length }} tasks · ${{ sessions }} sessions`}
    >
      <p className="text-xs text-label-secondary">
        {gt`Tasks and sessions you filed away. Nothing is deleted; bring any of them back.`}
      </p>
      {archived.status === "failed" ? <ErrorLine>{archived.error.message}</ErrorLine> : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {archived.status === "ready" && groups.length === 0 ? (
        <Muted>{gt`Nothing is archived.`}</Muted>
      ) : null}
      {groups.map((group) => (
        <section
          key={group.ticketCode}
          aria-label={group.ticketCode}
          className="flex flex-col gap-2"
        >
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-medium text-accent-text">
              {group.ticketCode}
            </span>
            {group.ticketTitle ? (
              <span className="text-harness-nav font-semibold text-label-primary">
                {group.ticketTitle}
              </span>
            ) : null}
            <span className="grow text-xs text-label-tertiary">{gt`${{ count: group.threads.length }} sessions`}</span>
            <PillButton onClick={() => unarchive(group.threads.map((thread) => thread.threadId))}>
              {gt`Unarchive task`}
            </PillButton>
          </div>
          <ListBox>
            {group.threads.map((thread) => (
              <div key={thread.threadId} className={ROW}>
                <span className="grow truncate text-harness-nav text-label-primary">
                  {thread.title}
                </span>
                <span className="w-21 shrink-0 font-mono text-2xs leading-3.5 text-label-tertiary">
                  {thread.archivedAt.slice(0, 10)}
                </span>
                <button
                  type="button"
                  className="w-18 shrink-0 cursor-pointer text-right text-xs text-label-secondary"
                  onClick={() => unarchive([thread.threadId])}
                >
                  {gt`Unarchive`}
                </button>
              </div>
            ))}
          </ListBox>
        </section>
      ))}
    </HarnessPage>
  );
}
