// oxlint-disable effecttsgo/global-date -- days are the calendar days of the owner's clock.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type HarnessChatStep,
  isLiveStepChat,
  isSubSession as isDelegated,
} from "@t3tools/contracts/harnessSessions";
import { ticketPart as routedPart } from "@t3tools/contracts/harnessTools";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { TICKET_STAGE_VERIFIED_LIVE, type TicketSummary } from "@t3tools/contracts/tickets";

import { scopeThreadRef } from "../environment/scoped.ts";
import { threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { resolveThreadListStatus, type ThreadListStatus } from "../state/threadStatus.ts";
import type { ChatSteps } from "./nextSteps.ts";
import { isLiveBroken, liveRank, waitsForOwner } from "./stepCopy.ts";
import { sessionCodeOf, titleWithoutCode } from "./ticketCode.ts";

type Shell = EnvironmentThreadShell;
type Shells = ReadonlyArray<Shell>;

const keyOf = (shell: Shell, threadId: ThreadId = shell.id) =>
  threadKey({ environmentId: shell.environmentId, threadId });

/** `shell`, then the open sessions above it. */
function chain(shell: Shell, open: ReadonlyMap<string, Shell>): ReadonlyArray<Shell> {
  const found = new Set<Shell>();
  let at: Shell | undefined = shell;
  while (at !== undefined && !found.has(at)) {
    found.add(at);
    const parentId: ThreadId | null = at.lineage.parentThreadId;
    at = parentId === null ? undefined : open.get(keyOf(at, parentId));
  }
  return [...found];
}

const openShells = (shells: Shells): ReadonlyMap<string, Shell> =>
  new Map(
    shells.filter((shell) => shell.archivedAt === null).map((shell) => [keyOf(shell), shell]),
  );

/**
 * What the session does itself, without the request it repeats for a sub-session. Its step also
 * knows of a command left running that wakes it, which the thread's own status leaves out.
 */
export const ownListStatus = (shell: Shell, steps: ChatSteps): ThreadListStatus => {
  const status = resolveThreadListStatus({ ...shell, pendingSubagentRequest: null });
  return status === "ready" && steps.get(keyOf(shell))?.step.kind === "working"
    ? "working"
    : status;
};

export interface SidebarSession {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly state: ThreadListStatus;
  /** What comes next in it; null until the server has said. */
  readonly chat: HarnessChatStep | null;
  /** It waits on the owner itself; a coordinator does not repeat its sub-sessions here. */
  readonly waiting: boolean;
}

export interface SidebarCoordinator extends SidebarSession {
  readonly ticketCode: string | null;
  readonly children: ReadonlyArray<SidebarSession>;
}

/** A live step's chat stands under its ticket's, like a sub-session of a chat on another computer. */
const isRoot = (shell: Shell) => isListedThreadLineage(shell.lineage) && !isLiveStepChat(shell);

export const isSubSession = (shell: Shell) =>
  isDelegated({ lineage: shell.lineage, creationSource: shell.source.creationSource });

/** A session of its own, in the sidebar and in Archived. */
export const isSession = (shell: Shell) =>
  isListedThreadLineage(shell.lineage) || isSubSession(shell);

const byCreation = (a: Shell, b: Shell) => a.createdAt.localeCompare(b.createdAt);

/**
 * Open coordinators with their sub-sessions, one group per ticket, so a coordinator that moved to
 * another account keeps its sub-sessions. A live version that is broken comes first, then the
 * groups that wait on the owner, the longest wait at the top; the others by creation, so rows never
 * jump while work runs.
 */
export function sidebarSessions(
  shells: Shells,
  steps: ChatSteps,
  /** The computers whose chats are the owner's: another's never stands under their ticket. */
  computers: ReadonlySet<EnvironmentId>,
): ReadonlyArray<SidebarCoordinator> {
  const open = openShells(shells.filter(({ environmentId }) => computers.has(environmentId)));
  const nearest = (shell: Shell, is: (candidate: Shell) => boolean) =>
    chain(shell, open).find(is) ?? null;

  const chatOf = (shell: Shell) => steps.get(keyOf(shell)) ?? null;
  const waits = (shell: Shell) => {
    const chat = chatOf(shell);
    return chat !== null && waitsForOwner(chat);
  };

  const groups = new Map<string, { readonly code: string | null; readonly rows: Array<Shell> }>();
  for (const shell of open.values()) {
    if (!isSession(shell)) continue;
    // A sub-session runs under its coordinator's ticket; its own link is for when that one is gone.
    const root = nearest(shell, isRoot) ?? shell;
    const code = sessionCodeOf(root);
    const key = code ?? keyOf(root);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { code, rows: [shell] });
    else group.rows.push(shell);
  }

  return [...groups.values()]
    .flatMap(({ code, rows }) => {
      const roots = rows.filter(isRoot);
      // Archiving a coordinator leaves its sub-sessions open: idle ones have nothing to show here.
      const listed =
        roots.length > 0
          ? rows
          : rows.filter((row) => waits(row) || ownListStatus(row, steps) !== "ready");
      const coordinators = roots.filter((root) => root.lineage.parentThreadId === null);
      const left = listed.filter((row) => !isLiveStepChat(row));
      const candidates = [coordinators, roots, left, listed].find((some) => some.length > 0) ?? [];
      const head = [...candidates].sort(byCreation).at(-1);
      if (head === undefined) return [];
      const ticketCode = isLiveStepChat(head) ? null : code;
      const row = (shell: Shell): SidebarSession => ({
        threadRef: scopeThreadRef(shell.environmentId, shell.id),
        // Only the head's row shows the code, so a sub-session named by it alone keeps its name.
        title: titleWithoutCode(shell.title, code) || (shell === head ? "" : shell.title),
        state: ownListStatus(shell, steps),
        chat: chatOf(shell),
        waiting: waits(shell),
      });
      const children = listed
        .filter((shell) => shell !== head)
        .sort((a, b) => Number(waits(b)) - Number(waits(a)) || byCreation(a, b));
      const since = listed
        .flatMap((shell) => (waits(shell) ? [chatOf(shell)!.since] : []))
        .sort()[0];
      const rank = Math.min(
        ...listed.map((shell) => {
          const chat = chatOf(shell);
          return chat === null ? 2 : liveRank(chat.step);
        }),
      );
      const group = { ...row(head), ticketCode, children: children.map(row) };
      return [{ head, since, rank, group }];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.since === undefined || b.since === undefined
          ? Number(a.since === undefined) - Number(b.since === undefined) ||
            byCreation(b.head, a.head)
          : a.since.localeCompare(b.since)),
    )
    .map(({ group }) => group);
}

/**
 * The groups that still are somebody's work. A ticket that is verified live and has nothing going on
 * is not; the Sessions page keeps it until the owner archives its chat.
 */
export const openSessions = (
  groups: ReadonlyArray<SidebarCoordinator>,
): ReadonlyArray<SidebarCoordinator> =>
  groups.filter(
    ({ chat, children, state }) =>
      chat?.step.kind !== "done" ||
      isLiveBroken(chat.step) ||
      [{ state, waiting: false }, ...children].some((row) => row.waiting || row.state !== "ready"),
  );

export type TicketDayState = "open" | "done" | "failed";

/** Nothing is left to do in it, whatever the day's plan says of it. */
export const isVerifiedLive = ({ stage }: Pick<TicketSummary, "stage">): boolean =>
  stage === TICKET_STAGE_VERIFIED_LIVE;

/** Failed is a daily status, not a flag, so it is read from Invoyer's label. */
export function ticketDayState(ticket: TicketSummary): TicketDayState {
  if (ticket.dailyStatusLabel?.trim().toLowerCase() === "failed") return "failed";
  return ticket.finished || isVerifiedLive(ticket) ? "done" : "open";
}

export interface SeverityGroup {
  readonly label: string | null;
  readonly tickets: ReadonlyArray<TicketSummary>;
}

const URGENCY = ["urgent", "critical", "high", "medium", "normal", "low"];
/** Where a label that is a word stands; "Sev 1" to "Sev E" go by their names. */
const urgencyOf = (label: string) => URGENCY.indexOf(label.trim().toLowerCase());

/** The most urgent first, "High" to "Low" and "Sev 1" to "Sev E"; tickets without a label last. */
export function groupBySeverity(tickets: ReadonlyArray<TicketSummary>): SeverityGroup[] {
  const groups = new Map<string | null, TicketSummary[]>();
  for (const ticket of tickets) {
    const list = groups.get(ticket.severityLabel);
    if (list) list.push(ticket);
    else groups.set(ticket.severityLabel, [ticket]);
  }
  return [...groups.entries()]
    .map(([label, list]) => ({ label, tickets: list }))
    .sort((a, b) => {
      if (a.label === null) return b.label === null ? 0 : 1;
      if (b.label === null) return -1;
      return (
        urgencyOf(a.label) - urgencyOf(b.label) ||
        a.label.localeCompare(b.label, "en", { numeric: true })
      );
    });
}

export interface TicketTotals {
  readonly scheduled: number;
  readonly open: number;
  readonly done: number;
  readonly failed: number;
}

export function ticketTotals(tickets: ReadonlyArray<TicketSummary>): TicketTotals {
  const totals = { scheduled: tickets.length, open: 0, done: 0, failed: 0 };
  for (const ticket of tickets) totals[ticketDayState(ticket)] += 1;
  return totals;
}

export type StageTone = "info" | "accent" | "success" | "destructive";

/** 1–4 Brainstorm, 5–6 Coding, 7–12 Testing & shipping, 13 Blocked. */
export function stageTone(stage: number): StageTone {
  if (stage >= 13) return "destructive";
  if (stage >= 7) return "success";
  if (stage >= 5) return "accent";
  return "info";
}

/** `YYYY-MM-DD` in local time, the form Invoyer's schedule takes. */
export function localIsoDate(at: Date | number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function shiftIsoDate(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  return localIsoDate(new Date(year!, month! - 1, day! + days));
}

export function isoDateToLocal(iso: string): Date {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
}

export type TicketPart = "brainstorm" | "coding" | "testing" | "blocked";

const PART_ORDER: ReadonlyArray<TicketPart> = ["brainstorm", "coding", "testing", "blocked"];

/** The Part CLAUDE.md routes a ticket to; `confirmed` = its handoff records the coding-start confirmation. */
function ticketPartOf(stage: number, confirmed: boolean): TicketPart {
  const routed = routedPart(stage, confirmed);
  if (routed === "blocked") return "blocked";
  return routed === 1 ? "brainstorm" : routed === 2 ? "coding" : "testing";
}

/**
 * Why a ticket at stage 5–8 shows in Part 1: its handoff records no coding start, or could not be
 * read. Null for one that stands where its stage says.
 */
export const missingStart = (ticket: TicketSummary): "none" | "unknown" | null =>
  ticket.stage < 5 || ticket.stage > 8 || ticket.authorizationConfirmed === true
    ? null
    : ticket.authorizationConfirmed === undefined
      ? "unknown"
      : "none";

export interface PartGroup {
  readonly part: TicketPart;
  readonly tickets: ReadonlyArray<TicketSummary>;
}

/**
 * Today's tickets by part. What the day's plan calls finished or failed is the Tickets screen's
 * history; one that is verified live stays until then.
 */
export function groupByPart(tickets: ReadonlyArray<TicketSummary>): PartGroup[] {
  const listed = tickets.filter(
    (ticket) => !ticket.finished && ticketDayState(ticket) !== "failed",
  );
  return PART_ORDER.map((part) => ({
    part,
    tickets: listed.filter(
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
  /** What comes next in it; null until the server has said. */
  readonly chat: HarnessChatStep | null;
}

/** The sessions at work, the one that started last first. */
export const todaySessions = (
  shells: ReadonlyArray<EnvironmentThreadShell>,
  steps: ChatSteps,
  computers: ReadonlySet<EnvironmentId>,
): ReadonlyArray<TodaySession> =>
  shells
    .filter(
      (shell) => computers.has(shell.environmentId) && ownListStatus(shell, steps) === "working",
    )
    .map((shell) => ({
      environmentId: shell.environmentId,
      threadId: shell.id,
      title: shell.title,
      branch: shell.branch,
      activeAt: shell.updatedAt,
      chat: steps.get(keyOf(shell)) ?? null,
    }))
    .sort((a, b) => b.activeAt.localeCompare(a.activeAt));

/** Each ticket's chat: the one of its sessions that waits on the owner, else its coordinator. */
function ticketSteps(
  groups: ReadonlyArray<SidebarCoordinator>,
): ReadonlyMap<string, HarnessChatStep> {
  const found = new Map<string, HarnessChatStep>();
  for (const { ticketCode, children, ...head } of groups) {
    // The page opens the head's chat: what waits on another computer doesn't speak for it.
    const { environmentId } = head.threadRef;
    const rows = children.filter(({ threadRef }) => threadRef.environmentId === environmentId);
    const chat = [head, ...rows].find((row) => row.waiting)?.chat ?? head.chat;
    if (ticketCode !== null && chat !== null) found.set(ticketCode, chat);
  }
  return found;
}

/** The same from the chats of these computers alone: the one a page opens, or the owner's own. */
export const ticketStepsOn = (
  computers: ReadonlySet<EnvironmentId>,
  shells: Shells,
  steps: ChatSteps,
): ReadonlyMap<string, HarnessChatStep> => ticketSteps(sidebarSessions(shells, steps, computers));
