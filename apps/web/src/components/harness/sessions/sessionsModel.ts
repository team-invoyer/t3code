import type { StatusRow, TicketStatus } from "@t3tools/client-runtime/harness/status-list";
import { MAIN_ACCOUNT_ID } from "@t3tools/client-runtime/harness/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  HarnessReadyToArchive,
  HarnessSessionAccounts,
} from "@t3tools/contracts/harnessSessions";

/** What a computer tells beside its chats' steps. */
export interface ComputerSessions {
  readonly accounts: HarnessSessionAccounts | null;
  readonly ready: ReadonlyArray<HarnessReadyToArchive>;
}
export type SessionsOf = (environmentId: EnvironmentId) => ComputerSessions | undefined;

export interface TicketSessions {
  readonly list: TicketStatus;
  /** The accounts its chat and its sub-sessions run on. */
  readonly accounts: ReadonlyArray<string>;
  /** Its merged, idle sub-sessions: archived only when the owner clicks. */
  readonly ready: HarnessReadyToArchive | null;
}

export interface SessionsOverview {
  readonly tickets: ReadonlyArray<TicketSessions>;
  /** Chats without a ticket or without sub-sessions. */
  readonly others: ReadonlyArray<TicketSessions>;
  /** Merged sub-sessions of tickets whose chat is not in the list. */
  readonly left: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly ready: HarnessReadyToArchive;
  }>;
  /** Every session the sentence on top counts. */
  readonly counted: ReadonlyArray<StatusRow>;
}

function accountsOf(list: TicketStatus, told: ComputerSessions | undefined): ReadonlyArray<string> {
  const { accounts = [], placements = [] } = told?.accounts ?? {};
  // With one account there is nothing to tell apart.
  if (accounts.length < 2) return [];
  const labels = new Map(accounts.map(({ id, label }) => [id, label]));
  const placed = new Map(placements.map(({ threadId, accountId }) => [threadId, accountId]));
  const used = [list.chat, ...list.rows.map(({ threadRef }) => threadRef)].flatMap(
    ({ threadId }) => labels.get(placed.get(threadId) ?? MAIN_ACCOUNT_ID) ?? [],
  );
  return [...new Set(used)];
}

/** Whether something of the ticket is still to be seen: all merged and nothing to do is not. */
const isOver = ({ list, ready }: TicketSessions) =>
  ready === null && list.own === null && list.rows.every(({ state }) => state === "merged");

export function sessionsOverview(
  lists: ReadonlyArray<TicketStatus>,
  sessionsOf: SessionsOf,
  computers: ReadonlyArray<EnvironmentId>,
): SessionsOverview {
  const all = lists.map((list): TicketSessions => {
    const told = sessionsOf(list.chat.environmentId);
    const own =
      list.rows.length > 0 ? told?.ready.find(({ ticket }) => ticket === list.code) : null;
    return { list, accounts: accountsOf(list, told), ready: own ?? null };
  });
  const shown = all.filter((entry) => !isOver(entry));
  const isTicket = ({ list }: TicketSessions) => list.code !== null && list.rows.length > 0;
  const tickets = shown.filter(isTicket);
  const others = shown.filter((entry) => !isTicket(entry));
  const taken = new Set(tickets.flatMap(({ ready }) => ready ?? []));
  return {
    tickets,
    others,
    left: computers.flatMap((environmentId) =>
      (sessionsOf(environmentId)?.ready ?? []).flatMap((ready) =>
        taken.has(ready) ? [] : [{ environmentId, ready }],
      ),
    ),
    counted: [
      // A chat that waits for its sub-sessions is not one more that works.
      ...tickets.flatMap(({ list }) => [
        ...(list.own?.state === "needsYou" ? [list.own] : []),
        ...list.rows,
      ]),
      ...others.flatMap(({ list }) => [...(list.own === null ? [] : [list.own]), ...list.rows]),
    ],
  };
}

/** Why some of them stayed, the sessions with the same reason together. */
export function keptReasons(
  { ticket, units, threadIds }: HarnessReadyToArchive,
  kept: ReadonlyMap<string, string>,
): string {
  return [...new Set(kept.values())]
    .map((reason) => {
      const same = threadIds.flatMap((threadId, index) =>
        kept.get(threadId) === reason ? [`${ticket} ${units[index]}`] : [],
      );
      return `${same.join(", ")}: ${reason}`;
    })
    .join(" · ");
}
