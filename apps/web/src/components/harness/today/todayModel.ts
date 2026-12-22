import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { HarnessChatStep, HarnessNextStep } from "@t3tools/contracts/harnessSessions";
import { ticketPart as routedPart } from "@t3tools/contracts/harnessTools";
import type { TicketSummary } from "@t3tools/contracts/tickets";

import { ownListStatus, type SidebarCoordinator } from "../shell/sidebarSessions";
import { type ChatSteps, keyOf } from "../steps/nextSteps";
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

export interface TodaySession {
  readonly environmentId: EnvironmentThreadShell["environmentId"];
  readonly threadId: EnvironmentThreadShell["id"];
  readonly title: string;
  readonly branch: string | null;
  readonly activeAt: string;
  readonly step: HarnessNextStep | null;
}

/** The sessions at work, the one that started last first. */
export const todaySessions = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  steps: ChatSteps,
): ReadonlyArray<TodaySession> =>
  shells
    .filter((shell) => ownListStatus(shell) === "working")
    .map((shell) => ({
      environmentId: shell.environmentId,
      threadId: shell.id,
      title: shell.title,
      branch: shell.branch,
      activeAt: shell.updatedAt,
      step: steps.get(keyOf(shell))?.step ?? null,
    }))
    .toSorted((a, b) => b.activeAt.localeCompare(a.activeAt));

/** Each ticket's chat: the one of its sessions that waits on the owner, else its coordinator. */
export function ticketSteps(
  groups: ReadonlyArray<SidebarCoordinator>,
): ReadonlyMap<string, HarnessChatStep> {
  const found = new Map<string, HarnessChatStep>();
  for (const { ticketCode, children, ...head } of groups) {
    const chat = [head, ...children].find((row) => row.waiting)?.chat ?? head.chat;
    if (ticketCode !== null && chat !== null) found.set(ticketCode, chat);
  }
  return found;
}
