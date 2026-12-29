import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  HarnessReadyToArchive,
  HarnessSessionAccount,
  HarnessSessionPlacement,
} from "@t3tools/contracts/harnessSessions";

import { ticketCodeOf } from "../shell/sidebarSessions";

/** The account of the shared ~/.claude; threads with no placement run on it. */
export const MAIN_ACCOUNT_ID = "main";

export interface SessionRow {
  readonly key: string;
  readonly thread: ScopedThreadRef;
  readonly ticket: string | null;
  readonly title: string;
  /** A unit session works for a coordinator; coordinators and plain chats have no parent. */
  readonly unit: boolean;
  readonly status: ThreadListStatus;
  readonly since: string;
}

export interface SessionGroup {
  readonly account: HarnessSessionAccount;
  readonly rows: ReadonlyArray<SessionRow>;
}

/** Live = anything but a settled, idle chat: working, waiting on the owner, failing. */
export function buildSessionGroups(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  accounts: ReadonlyArray<HarnessSessionAccount>,
  placements: ReadonlyArray<HarnessSessionPlacement>,
): ReadonlyArray<SessionGroup> {
  const placed = new Map(placements.map((entry) => [entry.threadId, entry.accountId]));
  const known = new Set(accounts.map((account) => account.id));
  const rows = new Map<string, Array<SessionRow>>();
  for (const shell of shells) {
    if (shell.archivedAt !== null) continue;
    const status = resolveThreadListStatus(shell);
    if (status === "ready") continue;
    const placement = placed.get(shell.id);
    const accountId = placement !== undefined && known.has(placement) ? placement : MAIN_ACCOUNT_ID;
    const row: SessionRow = {
      key: `${shell.environmentId}:${shell.id}`,
      thread: scopeThreadRef(shell.environmentId, shell.id),
      ticket: ticketCodeOf(shell),
      title: shell.title,
      unit: shell.lineage.parentThreadId !== null,
      status,
      since: shell.updatedAt,
    };
    rows.set(accountId, [...(rows.get(accountId) ?? []), row]);
  }
  return accounts.flatMap((account) => {
    const list = rows.get(account.id);
    return list === undefined ? [] : [{ account, rows: list }];
  });
}

/** One ticket's merged, idle unit threads: archived only when the owner clicks. */
export interface ReadyToArchive {
  readonly label: string;
  readonly threads: ReadonlyArray<ScopedThreadRef>;
}

/** Why some of them stayed, the sessions with the same reason together. */
export function keptReasons(
  rows: ReadonlyArray<HarnessReadyToArchive>,
  kept: ReadonlyMap<string, string>,
): string {
  const names = rows.flatMap((row) =>
    row.threadIds.map((threadId, index) => ({
      reason: kept.get(threadId),
      name: `${row.ticket} ${row.units[index]}`,
    })),
  );
  return [...new Set(kept.values())]
    .map((reason) => {
      const same = names.filter((entry) => entry.reason === reason).map(({ name }) => name);
      return `${same.join(", ")}: ${reason}`;
    })
    .join(" · ");
}

export function readyToArchiveRows(
  rows: ReadonlyArray<HarnessReadyToArchive>,
  environmentId: EnvironmentId,
): ReadonlyArray<ReadyToArchive> {
  return rows.map((row) => ({
    label: `${row.ticket} ${row.units.join(", ")}`,
    threads: row.threadIds.map((threadId) =>
      scopeThreadRef(environmentId, threadId as ScopedThreadRef["threadId"]),
    ),
  }));
}
