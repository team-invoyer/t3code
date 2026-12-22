import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ticketPart as routedPart } from "@t3tools/contracts/harnessTools";
import type { TicketSummary } from "@t3tools/contracts/tickets";

import { ownerRequests, ownListStatus, type OwnerRequest } from "../shell/sidebarSessions";
import { ticketDayState } from "../tickets/ticketGroups";

export type TicketPart = "brainstorm" | "coding" | "testing" | "blocked";

const PART_ORDER: ReadonlyArray<TicketPart> = ["brainstorm", "coding", "testing", "blocked"];

/** The Part CLAUDE.md routes a ticket to; `confirmed` = its handoff records the coding-start confirmation. */
function ticketPartOf(stage: number, confirmed: boolean): TicketPart {
  const routed = routedPart(stage, confirmed);
  if (routed === "blocked") return "blocked";
  return routed === 1 ? "brainstorm" : routed === 2 ? "coding" : "testing";
}

/** Stage 5–8 routes by the confirmation, and its handoff could not be read; it shows in Part 1. */
export const confirmationUnknown = (ticket: TicketSummary): boolean =>
  ticket.stage >= 5 && ticket.stage <= 8 && ticket.authorizationConfirmed === undefined;

export interface PartGroup {
  readonly part: TicketPart;
  readonly tickets: ReadonlyArray<TicketSummary>;
}

/** Today's open tickets by part; finished and failed ones are the Tickets screen's history. */
export function groupByPart(tickets: ReadonlyArray<TicketSummary>): PartGroup[] {
  const open = tickets.filter((ticket) => ticketDayState(ticket) === "open");
  return PART_ORDER.map((part) => ({
    part,
    tickets: open.filter(
      (ticket) => ticketPartOf(ticket.stage, ticket.authorizationConfirmed === true) === part,
    ),
  })).filter((group) => group.tickets.length > 0);
}

export interface TodayWait {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
  readonly title: string;
  readonly branch: string | null;
  /** `settings`: it cannot start before the owner approves its folder's settings. */
  readonly kind: OwnerRequest | "settings";
  readonly since: string;
}

export interface TodaySession {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
  readonly title: string;
  readonly branch: string | null;
  readonly activeAt: string;
}

/**
 * Threads that wait on the owner (oldest first) and threads at work (latest first). `settingsHolds`
 * lists the sessions each folder's unapproved settings hold; a folder is one thing to decide.
 */
export function todayThreads(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  settingsHolds: ReadonlyArray<ReadonlyArray<EnvironmentThreadShell>> = [],
) {
  const waits: TodayWait[] = [];
  const sessions: TodaySession[] = [];
  const requests = ownerRequests(shells);
  const baseOf = (shell: EnvironmentThreadShell) => ({
    environmentId: shell.environmentId,
    threadId: shell.id,
    title: shell.title,
    branch: shell.branch,
  });
  for (const [shell] of settingsHolds) {
    if (shell !== undefined) {
      waits.push({ ...baseOf(shell), kind: "settings", since: shell.updatedAt });
    }
  }
  for (const shell of shells) {
    const base = baseOf(shell);
    const kind = requests.get(shell);
    if (kind !== undefined) {
      waits.push({ ...base, kind, since: shell.pendingUserInputAt ?? shell.updatedAt });
    } else if (ownListStatus(shell) === "working") {
      sessions.push({ ...base, activeAt: shell.updatedAt });
    }
  }
  return {
    waits: waits.toSorted((a, b) => a.since.localeCompare(b.since)),
    sessions: sessions.toSorted((a, b) => b.activeAt.localeCompare(a.activeAt)),
  };
}
