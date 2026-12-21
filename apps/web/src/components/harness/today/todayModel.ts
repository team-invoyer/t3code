import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";
import { ticketPart as routedPart } from "@t3tools/contracts/harnessTools";
import type { TicketSummary } from "@t3tools/contracts/tickets";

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

export type WaitKind = NonNullable<ReturnType<typeof resolveThreadRequest>>;

export interface TodayWait {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
  readonly title: string;
  readonly branch: string | null;
  readonly kind: WaitKind;
  readonly since: string;
}

export interface TodaySession {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
  readonly title: string;
  readonly branch: string | null;
  readonly activeAt: string;
}

/** Threads that wait on the owner (oldest first) and threads at work (latest first). */
export function todayThreads(shells: ReadonlyArray<EnvironmentThreadShell>) {
  const waits: TodayWait[] = [];
  const sessions: TodaySession[] = [];
  for (const shell of shells) {
    const base = {
      environmentId: shell.environmentId,
      threadId: shell.id,
      title: shell.title,
      branch: shell.branch,
    };
    const kind = resolveThreadRequest(shell);
    if (kind !== null) {
      waits.push({ ...base, kind, since: shell.pendingUserInputAt ?? shell.updatedAt });
    } else if (resolveThreadListStatus(shell) === "working") {
      sessions.push({ ...base, activeAt: shell.updatedAt });
    }
  }
  return {
    waits: waits.toSorted((a, b) => a.since.localeCompare(b.since)),
    sessions: sessions.toSorted((a, b) => b.activeAt.localeCompare(a.activeAt)),
  };
}
