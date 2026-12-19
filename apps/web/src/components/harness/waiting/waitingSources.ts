import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import type { HarnessOwnerCard, HarnessSettingsCard } from "@t3tools/contracts/harnessWaiting";
import { useGT } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

import type { HarnessWaitingServerData } from "./harnessWaitingMock";
import type { WaitingItem } from "./waitingModel";

type GT = ReturnType<typeof useGT>;

/**
 * Sessions stopped on the owner: T3 approvals (the Harness gate's command asks arrive as these)
 * and questions. Each opens its chat, where the request is answered.
 */
export function threadWaitingItems(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  gt: GT,
): Array<WaitingItem> {
  const items: Array<WaitingItem> = [];
  for (const shell of shells) {
    const request = resolveThreadRequest(shell);
    if (request === null || shell.archivedAt !== null) continue;
    const approval = request === "approval";
    items.push({
      id: `thread:${shell.environmentId}:${shell.id}`,
      group: "coding",
      filter: approval ? "gates" : "questions",
      icon: approval ? "shield" : "question",
      ticket: shell.issues?.[0]?.displayKey ?? null,
      title: approval
        ? gt`Approve a command`
        : request === "request"
          ? gt`A guest message waits`
          : gt`Answer a question`,
      detail: shell.title,
      since: shell.updatedAt,
      urgent: true,
      action: {
        type: "thread",
        label: gt`Open in chat`,
        thread: scopeThreadRef(shell.environmentId, shell.id),
      },
    });
  }
  return items;
}

export function cardWaitingItems(
  cards: ReadonlyArray<HarnessOwnerCard>,
  gt: GT,
): Array<WaitingItem> {
  return cards.map((card): WaitingItem => {
    const base = {
      id: `card:${card.id}`,
      group: "bookkeeping",
      ticket: card.ticketCode,
      since: card.createdAt,
      urgent: false,
    } as const;
    const proposal = card.proposal;
    switch (proposal.kind) {
      case "timeEntry":
        return {
          ...base,
          filter: "hours",
          icon: "clock",
          title: gt`Time entry proposed`,
          detail: [`${proposal.hours}h`, proposal.runningTotal].filter(Boolean).join(" · "),
          action: { type: "book", label: gt`Book ${{ hours: proposal.hours }}h`, card },
        };
      case "clientDraft":
        return {
          ...base,
          filter: null,
          icon: "draft",
          title: gt`Client reply drafted`,
          detail: proposal.label,
          action: { type: "card", label: gt`Review draft`, card },
        };
      case "task":
        return {
          ...base,
          filter: null,
          icon: "task",
          title: gt`Task proposed`,
          detail: proposal.title,
          action: { type: "card", label: gt`Review task`, card },
        };
    }
  });
}

export function settingsWaitingItems(
  cards: ReadonlyArray<HarnessSettingsCard>,
  gt: GT,
): Array<WaitingItem> {
  return cards.map((card) => ({
    id: `settings:${card.folder}`,
    group: "setup",
    filter: "setup",
    icon: "folder",
    ticket: null,
    title: gt`Approve the folder's hooks and permissions`,
    detail: card.folder,
    since: null,
    urgent: false,
    action: { type: "settings", label: gt`Review settings`, card },
  }));
}

export function useWaitingItems(server: HarnessWaitingServerData): ReadonlyArray<WaitingItem> {
  const gt = useGT();
  const shells = useQuietThreadShells();
  return [
    ...threadWaitingItems(shells, gt),
    ...server.items,
    ...cardWaitingItems(server.cards, gt),
    ...settingsWaitingItems(server.settings, gt),
  ];
}
