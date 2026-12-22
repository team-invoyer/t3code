import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  HarnessOwnerCard,
  HarnessSettingsCard,
  HarnessWaitingServerItem,
} from "@t3tools/contracts/harnessWaiting";
import { useGT } from "gt-react";

import { useQuietThreadShells } from "~/state/entities";

import type { HarnessWaitingServerData, WaitingItem } from "./waitingModel";

type GT = ReturnType<typeof useGT>;

/**
 * Sessions stopped on the owner: T3 approvals (the Harness gate's command asks arrive as these)
 * and questions. Each opens its chat, where the request is answered.
 */
function threadWaitingItems(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  gt: GT,
  signedOff: ReadonlySet<string> = new Set(),
): Array<WaitingItem> {
  const items: Array<WaitingItem> = [];
  for (const shell of shells) {
    const request = resolveThreadRequest(shell);
    if (request === null || shell.archivedAt !== null || signedOff.has(shell.id)) continue;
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
          filter: null,
          icon: "draft",
          title: gt`Client reply drafted`,
          detail: unconfirmed ?? proposal.label,
          action: { type: "card", label: gt`Review draft`, card },
        };
      case "task":
        return {
          ...base,
          filter: null,
          icon: "task",
          title: gt`Task proposed`,
          detail: unconfirmed ?? proposal.title,
          action: { type: "card", label: gt`Review task`, card },
        };
    }
  });
}

function settingsWaitingItems(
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

/** Threads of the primary environment that wait on a request; the server reads only these. */
export function threadsWithRequests(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId,
): Array<string> {
  return shells
    .filter(
      (shell) =>
        shell.environmentId === environmentId &&
        shell.archivedAt === null &&
        resolveThreadRequest(shell) !== null,
    )
    .map((shell) => shell.id as string)
    .toSorted();
}

/** Open pull requests whose review waits on the owner. */
export function pullRequestWaitingItems(
  shells: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "archivedAt" | "pullRequests" | "issues">
  >,
  gt: GT,
): Array<WaitingItem> {
  return shells.flatMap((shell) =>
    shell.archivedAt !== null
      ? []
      : shell.pullRequests.flatMap((pullRequest): Array<WaitingItem> => {
          const snapshot = pullRequest.snapshot;
          if (
            snapshot === null ||
            snapshot.state !== "open" ||
            snapshot.isDraft ||
            snapshot.reviewDecision !== "review-required"
          ) {
            return [];
          }
          return [
            {
              id: `pr:${shell.environmentId}:${pullRequest.repository}#${pullRequest.number}`,
              group: "shipping",
              filter: "gates",
              icon: "pullRequest",
              ticket: shell.issues?.[0]?.displayKey ?? null,
              title: gt`Pull request waits for your review`,
              detail: [`#${pullRequest.number}`, snapshot.title].join(" · "),
              since: snapshot.updatedAt ?? pullRequest.linkedAt,
              urgent: false,
              action: {
                type: "thread",
                label: gt`Review PR`,
                thread: scopeThreadRef(shell.environmentId, shell.id),
              },
            },
          ];
        }),
  );
}

/** The server's board, sign-off and connection items, opened in their chats. */
export function serverWaitingItems(
  items: ReadonlyArray<HarnessWaitingServerItem>,
  shells: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "id" | "issues">>,
  environmentId: EnvironmentId,
  gt: GT,
): Array<WaitingItem> {
  const thread = (threadId: string) =>
    scopeThreadRef(environmentId, threadId as EnvironmentThreadShell["id"]);
  const ticketOf = (threadId: string) =>
    shells.find((shell) => shell.environmentId === environmentId && shell.id === threadId)
      ?.issues?.[0]?.displayKey ?? null;
  return items.map((item): WaitingItem => {
    switch (item.kind) {
      case "parked":
        return {
          id: `parked:${item.ticket}`,
          group: "coding",
          filter: "questions",
          icon: "question",
          ticket: item.ticket,
          title: gt`${{ count: item.questions }} parked questions`,
          detail: item.units.join(", "),
          since: null,
          urgent: true,
          action: { type: "thread", label: gt`Open in chat`, thread: thread(item.threadId) },
        };
      case "signoff":
        return {
          id: `signoff:${item.threadId}`,
          group: "shipping",
          filter: "gates",
          icon: "shield",
          ticket: ticketOf(item.threadId),
          title:
            item.signoff === "push-confirm"
              ? gt`Push waits for your click`
              : item.signoff === "prod-smoke-pass"
                ? gt`Production testing passed · confirm it`
                : gt`Testing passed · confirm to unlock push`,
          detail: item.token,
          since: item.since,
          urgent: true,
          action: { type: "thread", label: gt`Open to confirm`, thread: thread(item.threadId) },
        };
      case "invoyerDisconnected":
        return {
          id: "setup:invoyer",
          group: "setup",
          filter: "setup",
          icon: "lock",
          ticket: null,
          title: gt`Invoyer is not connected`,
          detail: gt`Tickets, stages and time entries wait for it`,
          since: null,
          urgent: false,
          action: { type: "route", label: gt`Open settings`, to: "/harness/settings" },
        };
      case "chromeDisconnected":
        return {
          id: "setup:chrome",
          group: "setup",
          filter: "setup",
          icon: "lock",
          ticket: null,
          title: gt`Chrome not connected`,
          detail: gt`Testing runs and 1Password fills wait for the Resolver extension`,
          since: null,
          urgent: false,
          action: { type: "route", label: gt`Open settings`, to: "/harness/settings" },
        };
      case "notice":
        return {
          id: `notice:${item.id}`,
          group: "coding",
          filter: "questions",
          icon: "question",
          ticket: item.threadId === null ? null : ticketOf(item.threadId),
          title: item.title,
          detail: item.body,
          since: item.since,
          urgent: false,
          ...(item.threadId === null
            ? { action: { type: "notice", label: gt`Dismiss`, id: item.id } }
            : {
                action: { type: "thread", label: gt`Open in chat`, thread: thread(item.threadId) },
                dismissNotice: item.id,
              }),
        };
      case "mergedBranch":
        return {
          id: `branch:${item.ticket}:${item.branch}`,
          group: "setup",
          filter: null,
          icon: "branch",
          ticket: item.ticket,
          title: gt`Merged branch can be deleted`,
          detail: item.branch,
          since: null,
          urgent: false,
          action: { type: "thread", label: gt`Ask in chat`, thread: thread(item.threadId) },
        };
    }
  });
}

export function useWaitingItems(
  server: HarnessWaitingServerData,
  environmentId: EnvironmentId | null,
): ReadonlyArray<WaitingItem> {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const signedOff = new Set(
    server.items.flatMap((item) => (item.kind === "signoff" ? [item.threadId] : [])),
  );
  return [
    ...threadWaitingItems(shells, gt, signedOff),
    ...(environmentId === null ? [] : serverWaitingItems(server.items, shells, environmentId, gt)),
    ...pullRequestWaitingItems(shells, gt),
    ...cardWaitingItems(server.cards, gt),
    ...settingsWaitingItems(server.settings, gt),
  ];
}
