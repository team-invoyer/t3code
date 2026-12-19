import type { HarnessArchivedSession } from "@t3tools/contracts/harnessArchive";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  ErrorLine,
  HarnessPage,
  ListBox,
  Muted,
  PillButton,
  ROW,
  SectionHeading,
} from "./HarnessPage";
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
      <OldHarnessSection />
    </HarnessPage>
  );
}

/** Sessions imported once from old Harness: view only, loaded a page at a time. */
function OldHarnessSection() {
  const gt = useGT();
  const source = useHarnessSource();
  const [first] = useHarnessRead("oldHarnessArchive", (read) => read.oldHarnessArchive(null));
  const [more, setMore] = useState<{
    readonly sessions: ReadonlyArray<HarnessArchivedSession>;
    readonly nextCursor: number | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const page = first.status === "ready" ? first.data : null;
  const sessions = [...(page?.sessions ?? []), ...(more?.sessions ?? [])];
  const nextCursor = more ? more.nextCursor : (page?.nextCursor ?? null);

  const showMore = () => {
    if (nextCursor === null) return;
    setError(null);
    setLoading(true);
    source.oldHarnessArchive(nextCursor).then(
      (next) => {
        setMore({
          sessions: [...(more?.sessions ?? []), ...next.sessions],
          nextCursor: next.nextCursor,
        });
        setLoading(false);
      },
      (failure: Error) => {
        setError(failure.message);
        setLoading(false);
      },
    );
  };

  return (
    <section aria-label={gt`Old Harness`} className="mt-2 flex flex-col gap-2">
      <SectionHeading
        title={gt`Old Harness`}
        note={page ? gt`${{ total: page.total }} sessions imported once · read-only` : null}
      />
      {first.status === "failed" ? <ErrorLine>{first.error.message}</ErrorLine> : null}
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {page && sessions.length === 0 ? (
        <Muted>{gt`Nothing was imported from old Harness.`}</Muted>
      ) : null}
      {sessions.length > 0 ? (
        <ListBox>
          {sessions.map((session) => (
            <div key={session.oldId} className={ROW}>
              <span className="w-20 shrink-0 truncate font-mono text-xs font-medium text-accent-text">
                {session.ticketCode ?? ""}
              </span>
              <span className="grow truncate text-harness-nav text-label-primary">
                {session.title}
              </span>
              <span className="w-21 shrink-0 font-mono text-2xs leading-3.5 text-label-tertiary">
                {session.createdAt?.slice(0, 10) ?? ""}
              </span>
            </div>
          ))}
        </ListBox>
      ) : null}
      {nextCursor !== null ? (
        <div>
          <PillButton disabled={loading} onClick={showMore}>
            {gt`Show more`}
          </PillButton>
        </div>
      ) : null}
    </section>
  );
}
