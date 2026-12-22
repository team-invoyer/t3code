import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  type HarnessOwnerCard,
  type HarnessSettingsCard,
  type HarnessWaitingServerItem,
  isNoticeWithoutDecision,
} from "@t3tools/contracts/harnessWaiting";
import { part, plural, useGT } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

import { ticketCodeOf } from "../shell/sidebarSessions";
import type { ChatAtStep } from "../steps/nextSteps";
import { type HarnessWaitingServerData, WAITING_GROUPS, type WaitingItem } from "./waitingModel";

type GT = ReturnType<typeof useGT>;

export function cardWaitingItems(
  cards: ReadonlyArray<HarnessOwnerCard>,
  gt: GT,
): Array<WaitingItem> {
  return cards.map((card): WaitingItem => {
    // A write Invoyer did not confirm: the owner checks there before acting, never on one click.
    const unconfirmed =
      card.unconfirmedAt === null
        ? null
        : gt`Invoyer did not confirm the last write. Check Invoyer first.`;
    const base = {
      id: `card:${card.id}`,
      group: "bookkeeping",
      ticket: card.ticketCode,
      since: card.createdAt,
    } as const;
    const proposal = card.proposal;
    switch (proposal.kind) {
      case "timeEntry":
        return {
          ...base,
          icon: "clock",
          title: gt`Time entry proposed`,
          detail:
            unconfirmed ??
            [`${proposal.hours}h`, proposal.runningTotal].filter(Boolean).join(" · "),
          action: {
            type: unconfirmed === null ? "book" : "card",
            label: gt`Book ${{ hours: proposal.hours }}h`,
            card,
          },
        };
      case "clientDraft":
        return {
          ...base,
          icon: "draft",
          title: gt`Client reply drafted`,
          detail: unconfirmed ?? proposal.label,
          action: { type: "card", label: gt`Review draft`, card },
        };
      case "task":
        return {
          ...base,
          icon: "task",
          title: gt`New task proposed`,
          detail: unconfirmed ?? proposal.title,
          action: { type: "card", label: gt`Review task`, card },
        };
    }
  });
}

/** Folders whose settings wait with no chat behind them; a chat they hold shows them as its step. */
function settingsWaitingItems(
  cards: ReadonlyArray<HarnessSettingsCard>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId | null,
  gt: GT,
): Array<WaitingItem> {
  const open = new Set<string>(
    shells.flatMap((shell) =>
      shell.environmentId === environmentId && shell.archivedAt === null ? [shell.id] : [],
    ),
  );
  return cards
    .filter((card) => !card.threadIds.some((id) => open.has(id)))
    .map((card) => ({
      id: `settings:${card.folder}`,
      group: "setup",
      icon: "folder",
      ticket: null,
      title: gt`Approve the folder's hooks and permissions`,
      detail: card.folder,
      since: null,
      action: { type: "settings", label: gt`Review settings`, card },
    }));
}

/** The server's board, notices and connection items, opened in their chats. */
export function serverWaitingItems(
  items: ReadonlyArray<HarnessWaitingServerItem>,
  /** The chats that wait on the owner: each is listed once, by its own next step. */
  waiting: ReadonlyArray<ChatAtStep>,
  shells: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "issues">>,
  environmentId: EnvironmentId,
  gt: GT,
): Array<WaitingItem> {
  const thread = (threadId: string) =>
    scopeThreadRef(environmentId, threadId as EnvironmentThreadShell["id"]);
  const ticketOf = (threadId: string) => {
    const session = shells.find(
      (shell) => shell.environmentId === environmentId && shell.id === threadId,
    );
    return session === undefined ? null : ticketCodeOf(session);
  };
  const listed = new Set(
    waiting.flatMap(({ shell }) =>
      shell.environmentId === environmentId ? [shell.id, ticketCodeOf(shell)] : [],
    ),
  );
  const branches = new Map<string, Array<string>>();
  for (const item of items) {
    if (item.kind !== "mergedBranch") continue;
    branches.set(item.ticket, [...(branches.get(item.ticket) ?? []), item.branch]);
  }
  return items.flatMap((item): ReadonlyArray<WaitingItem> => {
    switch (item.kind) {
      case "parked":
        if (listed.has(item.ticket)) return [];
        return [
          {
            id: `parked:${item.ticket}`,
            group: "bookkeeping",
            icon: "question",
            ticket: item.ticket,
            title: gt`${{ count: item.questions }} parked questions`,
            detail: item.units.join(", "),
            since: null,
            action: { type: "thread", label: gt`Open chat`, thread: thread(item.threadId) },
          },
        ];
      case "invoyerDisconnected":
        return [
          {
            id: "setup:invoyer",
            group: "setup",
            icon: "lock",
            ticket: null,
            title: gt`Invoyer is not connected`,
            detail: gt`Tickets, stages and time entries wait for it`,
            since: null,
            action: { type: "route", label: gt`Open settings`, to: "/harness/settings" },
          },
        ];
      case "chromeDisconnected":
        return [
          {
            id: "setup:chrome",
            group: "setup",
            icon: "lock",
            ticket: null,
            title: gt`Chrome not connected`,
            detail: gt`Testing runs and 1Password fills wait for the Resolver extension`,
            since: null,
            action: { type: "route", label: gt`Open settings`, to: "/harness/settings" },
          },
        ];
      case "notice":
        if (item.threadId !== null && listed.has(item.threadId as EnvironmentThreadShell["id"])) {
          return [];
        }
        return [
          {
            id: `notice:${item.id}`,
            group: isNoticeWithoutDecision(item.id) ? "setup" : "bookkeeping",
            icon: "question",
            ticket: item.threadId === null ? null : ticketOf(item.threadId),
            title: item.title,
            detail: item.body,
            since: item.since,
            ...(item.threadId === null
              ? { action: { type: "notice", label: gt`Dismiss`, id: item.id } }
              : {
                  action: { type: "thread", label: gt`Open chat`, thread: thread(item.threadId) },
                  dismissNotice: item.id,
                }),
          },
        ];
      case "mergedBranch": {
        const names = branches.get(item.ticket)!;
        if (names[0] !== item.branch) return [];
        const count = names.length;
        return [
          {
            id: `branches:${item.ticket}`,
            group: "setup",
            icon: "branch",
            ticket: item.ticket,
            title: gt`${plural({ count }, { one: part`${{ count }} merged branch can be deleted`, other: part`${{ count }} merged branches can be deleted` })}`,
            detail: [gt`deleting asks you first`, names.join(", ")].join(" · "),
            since: null,
            action: { type: "thread", label: gt`Ask in chat`, thread: thread(item.threadId) },
          },
        ];
      }
    }
  });
}

/** What waits beside the chats' own next steps. */
export function useWaitingItems(
  server: HarnessWaitingServerData,
  waiting: ReadonlyArray<ChatAtStep>,
  environmentId: EnvironmentId | null,
): ReadonlyArray<WaitingItem> {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const items = [
    ...(environmentId === null
      ? []
      : serverWaitingItems(server.items, waiting, shells, environmentId, gt)),
    ...cardWaitingItems(server.cards, gt),
    ...settingsWaitingItems(server.settings, shells, environmentId, gt),
  ];
  return WAITING_GROUPS.flatMap((group) => items.filter((item) => item.group === group));
}
