import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type HarnessOwnerCard,
  type HarnessSettingsCard,
  type HarnessWaitingServerItem,
  isNoticeWithoutDecision,
} from "@t3tools/contracts/harnessWaiting";
import { ownerText } from "@t3tools/shared/ownerText";
import { type M, msg, part, plural } from "gt-i18n";

import { scopeThreadRef } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { type ChatAtStep, keyOf } from "./nextSteps.ts";
import { ticketCodeOf } from "./ticketCode.ts";

/** What waits beside the chats; none of it holds a chat up, so none is in the badge. */
const WAITING_GROUPS = ["bookkeeping", "setup"] as const;
export type WaitingGroup = (typeof WAITING_GROUPS)[number];

export const WAITING_FILTERS = ["all", "chats", "suggested", "bookkeeping", "setup"] as const;
export type WaitingFilter = (typeof WAITING_FILTERS)[number];

export type WaitingIcon =
  | "question"
  | "play"
  | "shield"
  | "pullRequest"
  | "clock"
  | "draft"
  | "task"
  | "lock"
  | "folder"
  | "branch";

/** Each item has one action; the owner's click is the only thing that runs it. */
export type WaitingAction =
  | { readonly type: "thread"; readonly label: string; readonly thread: ScopedThreadRef }
  | { readonly type: "route"; readonly label: string; readonly to: string }
  | { readonly type: "card"; readonly label: string; readonly card: HarnessOwnerCard }
  | { readonly type: "settings"; readonly label: string; readonly card: HarnessSettingsCard }
  /** Dismisses an owner notice. */
  | { readonly type: "notice"; readonly label: string; readonly id: string };

/** One thing as its computer lists it. */
export interface WaitingEntry {
  readonly id: string;
  readonly group: WaitingGroup;
  readonly icon: WaitingIcon;
  readonly ticket: string | null;
  readonly title: string;
  readonly detail: string | null;
  /** ISO time it started waiting; null when the source does not say. */
  readonly since: string | null;
  readonly action: WaitingAction;
  /** A notice whose main action opens its chat: its own Dismiss button removes it. */
  readonly dismissNotice?: string;
}

/** The same in the list over all computers. Every write goes to `environmentId`. */
export interface WaitingItem extends WaitingEntry {
  /** Two computers can have entries of the same `id`. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly computer: string;
}

/** What one computer holds beside its chats' next steps. */
export interface WaitingSource {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly items: ReadonlyArray<HarnessWaitingServerItem>;
  readonly cards: ReadonlyArray<HarnessOwnerCard>;
  readonly settings: ReadonlyArray<HarnessSettingsCard>;
}

/** What the agent called its draft; the server's stand-in for no name says nothing. */
export const draftLabel = (label: string): string | null =>
  label === "client comment" ? null : label;

export function cardWaitingItems(
  cards: ReadonlyArray<HarnessOwnerCard>,
  resolve: M,
): Array<WaitingEntry> {
  return cards.flatMap((card): WaitingEntry | ReadonlyArray<WaitingEntry> => {
    // A write Invoyer did not confirm: the owner checks there before acting.
    const unconfirmed =
      card.unconfirmedAt === null
        ? null
        : resolve(msg`Invoyer did not confirm the last write. Check Invoyer first.`);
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
          title: resolve(msg`Time entry proposed`),
          detail:
            unconfirmed ??
            [`${proposal.hours}h`, proposal.runningTotal].filter(Boolean).join(" · "),
          action: { type: "card", label: resolve(msg`Review entry`), card },
        };
      case "clientDraft":
        return {
          ...base,
          icon: "draft",
          title: resolve(msg`Client reply drafted`),
          detail: unconfirmed ?? draftLabel(proposal.label),
          action: { type: "card", label: resolve(msg`Review draft`), card },
        };
      case "task":
        return {
          ...base,
          icon: "task",
          title: resolve(msg`New task proposed`),
          detail: unconfirmed ?? proposal.title,
          action: { type: "card", label: resolve(msg`Review task`), card },
        };
      case "session":
        // Listed by `suggestions`: it has three answers of its own and is never counted.
        return [];
    }
  });
}

/** Folders whose settings wait with no chat behind them; a chat they hold shows them as its step. */
function settingsWaitingItems(
  cards: ReadonlyArray<HarnessSettingsCard>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
  environmentId: EnvironmentId | null,
  resolve: M,
): Array<WaitingEntry> {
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
      title: resolve(msg`Approve the folder's hooks and permissions`),
      detail: card.folder,
      since: null,
      action: { type: "settings", label: resolve(msg`Review settings`), card },
    }));
}

type Parked = Extract<HarnessWaitingServerItem, { readonly kind: "parked" }>;

const parkedText = (count: number, resolve: M) =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} parked question`, other: part`${{ count }} parked questions` })}`,
  );

/** The listed chat that a batch of parked questions belongs to: its coordinator, else its ticket's. */
function parkedIn(
  item: Parked,
  waiting: ReadonlyArray<ChatAtStep>,
  environmentId: EnvironmentId,
): ChatAtStep | null {
  const chats = waiting.filter(
    ({ shell }) =>
      shell.environmentId === environmentId &&
      (shell.id === item.threadId || ticketCodeOf(shell) === item.ticket),
  );
  return chats.find(({ shell }) => shell.id === item.threadId) ?? chats[0] ?? null;
}

/** Parked questions of chats that are listed for something else, by chat. */
export function parkedNotes(
  items: ReadonlyArray<HarnessWaitingServerItem>,
  waiting: ReadonlyArray<ChatAtStep>,
  environmentId: EnvironmentId | null,
  resolve: M,
): ReadonlyMap<string, string> {
  return new Map(
    items.flatMap((item) => {
      const chat =
        item.kind === "parked" && environmentId !== null
          ? parkedIn(item, waiting, environmentId)
          : null;
      return item.kind !== "parked" || chat === null
        ? []
        : [[keyOf(chat.shell), parkedText(item.questions, resolve)] as const];
    }),
  );
}

/** A notice can end with the name of its chat, which is a client's words more often than not. */
function noticeTitle(title: string, chat: Pick<EnvironmentThreadShell, "title"> | undefined) {
  const name = chat === undefined ? "" : `: ${chat.title}`;
  return name !== "" && title.endsWith(name)
    ? `${ownerText(title.slice(0, -name.length))}${name}`
    : ownerText(title);
}

/** The server's board, notices and connection items, opened in their chats. */
export function serverWaitingItems(
  items: ReadonlyArray<HarnessWaitingServerItem>,
  /** The chats that wait on the owner: each is listed once, by its own next step. */
  waiting: ReadonlyArray<ChatAtStep>,
  shells: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "issues" | "lineage" | "title">
  >,
  environmentId: EnvironmentId,
  resolve: M,
): Array<WaitingEntry> {
  const thread = (threadId: string) =>
    scopeThreadRef(environmentId, threadId as EnvironmentThreadShell["id"]);
  const chatOf = (threadId: string | null) =>
    shells.find((shell) => shell.environmentId === environmentId && shell.id === threadId);
  const ticketOf = (threadId: string) => {
    const session = chatOf(threadId);
    return session === undefined ? null : ticketCodeOf(session);
  };
  const listed = new Set<string>(
    waiting.flatMap(({ shell }) => (shell.environmentId === environmentId ? [shell.id] : [])),
  );
  const branches = new Map<string, Array<string>>();
  for (const item of items) {
    if (item.kind !== "mergedBranch") continue;
    branches.set(item.ticket, [...(branches.get(item.ticket) ?? []), item.branch]);
  }
  return items.flatMap((item): ReadonlyArray<WaitingEntry> => {
    switch (item.kind) {
      case "parked":
        // Its row says so then.
        if (parkedIn(item, waiting, environmentId) !== null) return [];
        return [
          {
            id: `parked:${item.ticket}`,
            group: "bookkeeping",
            icon: "question",
            ticket: item.ticket,
            title: parkedText(item.questions, resolve),
            detail: item.units.join(", "),
            since: null,
            action: {
              type: "thread",
              label: resolve(msg`Open chat`),
              thread: thread(item.threadId),
            },
          },
        ];
      case "invoyerDisconnected":
        return [
          {
            id: "setup:invoyer",
            group: "setup",
            icon: "lock",
            ticket: null,
            title: resolve(msg`Invoyer is not connected`),
            detail: null,
            since: null,
            action: { type: "route", label: resolve(msg`Open settings`), to: "/harness/settings" },
          },
        ];
      case "chromeDisconnected":
        return [
          {
            id: "setup:chrome",
            group: "setup",
            icon: "lock",
            ticket: null,
            title: resolve(msg`Chrome not connected`),
            detail: null,
            since: null,
            action: { type: "route", label: resolve(msg`Open settings`), to: "/harness/settings" },
          },
        ];
      case "notice":
        if (item.threadId !== null && listed.has(item.threadId)) return [];
        return [
          {
            id: `notice:${item.id}`,
            group: isNoticeWithoutDecision(item.id) ? "setup" : "bookkeeping",
            icon: "question",
            ticket: item.threadId === null ? null : ticketOf(item.threadId),
            title: noticeTitle(item.title, chatOf(item.threadId)),
            detail: item.body,
            since: item.since,
            ...(item.threadId === null
              ? { action: { type: "notice", label: resolve(msg`Dismiss`), id: item.id } }
              : {
                  action: {
                    type: "thread",
                    label: resolve(msg`Open chat`),
                    thread: thread(item.threadId),
                  },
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
            title: resolve(
              msg`${plural({ count }, { one: part`${{ count }} merged branch can be deleted`, other: part`${{ count }} merged branches can be deleted` })}`,
            ),
            detail: names.join(", "),
            since: null,
            action: {
              type: "thread",
              label: resolve(msg`Ask in chat`),
              thread: thread(item.threadId),
            },
          },
        ];
      }
    }
  });
}

/** What waits beside the chats' own next steps, over all computers. */
export function waitingItems(
  input: {
    readonly sources: ReadonlyArray<WaitingSource>;
    /** The chats that wait on the owner, of every computer. */
    readonly waiting: ReadonlyArray<ChatAtStep>;
    readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  },
  resolve: M,
): ReadonlyArray<WaitingItem> {
  const { waiting, shells } = input;
  const items = input.sources.flatMap(
    ({ environmentId, computer, items: listed, cards, settings }) =>
      [
        ...serverWaitingItems(listed, waiting, shells, environmentId, resolve),
        ...cardWaitingItems(cards, resolve),
        ...settingsWaitingItems(settings, shells, environmentId, resolve),
      ].map((entry): WaitingItem => ({
        ...entry,
        key: `${environmentId}:${entry.id}`,
        environmentId,
        computer,
      })),
  );
  return WAITING_GROUPS.flatMap((group) => items.filter((item) => item.group === group));
}

export type SessionCard = HarnessOwnerCard & {
  readonly proposal: Extract<HarnessOwnerCard["proposal"], { readonly kind: "session" }>;
};
const isSessionCard = (card: HarnessOwnerCard): card is SessionCard =>
  card.proposal.kind === "session";

/** What one turn of a chat suggested, which stands under its answer. */
export const suggestedInTurn = (
  cards: ReadonlyArray<HarnessOwnerCard>,
  threadId: string,
  runId: string,
): ReadonlyArray<SessionCard> =>
  cards.filter(isSessionCard).filter((card) => card.threadId === threadId && card.runId === runId);

/** A session an agent suggested. Every click on it goes to `environmentId`. */
export interface Suggestion {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  /** Empty while there is only one. */
  readonly computer: string;
  readonly card: SessionCard;
  /** `ticket`: its ticket was made, but no chat is open for it. */
  readonly state: "open" | "aside" | "ticket" | "started";
  /** The chat that runs it. */
  readonly chat: ScopedThreadRef | null;
}

/** What agents suggested on all these computers, newest first. */
export function suggestions(
  sources: ReadonlyArray<Pick<WaitingSource, "environmentId" | "computer" | "cards">>,
  shells: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "issues" | "archivedAt" | "lineage">
  >,
  now: number,
): ReadonlyArray<Suggestion> {
  return sources
    .flatMap(({ environmentId, computer, cards }) =>
      cards.filter(isSessionCard).map((card): Suggestion => {
        const { started, asideUntil } = card;
        // The owner may have opened the ticket's chat by hand since.
        const threadId =
          started === undefined
            ? null
            : (started.threadId ??
              shells.find(
                (shell) =>
                  shell.environmentId === environmentId &&
                  shell.archivedAt === null &&
                  shell.lineage.parentThreadId === null &&
                  ticketCodeOf(shell) === started.code,
              )?.id ??
              null);
        return {
          key: `${environmentId}:card:${card.id}`,
          environmentId,
          computer,
          card,
          state:
            threadId !== null
              ? "started"
              : started !== undefined
                ? "ticket"
                : asideUntil !== undefined && Date.parse(asideUntil) > now
                  ? "aside"
                  : "open",
          chat:
            threadId === null
              ? null
              : scopeThreadRef(environmentId, threadId as EnvironmentThreadShell["id"]),
        };
      }),
    )
    .sort((a, b) => b.card.createdAt.localeCompare(a.card.createdAt));
}
