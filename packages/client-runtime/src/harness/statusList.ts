import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  type HarnessChatStep,
  type HarnessNextStep,
  isOwnersStep,
} from "@t3tools/contracts/harnessSessions";
import { HARNESS_UNIT_WS_METHODS, type HarnessUnitRow } from "@t3tools/contracts/harnessUnits";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { ownerText } from "@t3tools/shared/ownerText";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { type M, msg, part, plural } from "gt-i18n";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import { scopeThreadRef } from "../environment/scoped.ts";
import { threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { createEnvironmentRpcQueryAtomFamily } from "../state/runtime.ts";
import { type Computer, lastAnswer } from "./computers.ts";
import { type ChatSteps, keyOf } from "./nextSteps.ts";
import { isLiveBroken, liveRank, stepCopy } from "./stepCopy.ts";
import { ticketCodeOf, titleWithoutCode } from "./ticketCode.ts";
import { stageParts } from "./ticketDetail.ts";
import { isSubSession } from "./ticketGroups.ts";

type Shell = EnvironmentThreadShell;

/** In the order the rows stand in. `lost`: it worked when its computer was last heard. */
const STATES = [
  "needsYou",
  "failed",
  "parked",
  "stopped",
  "working",
  "lost",
  "done",
  "merged",
] as const;
export type StatusState = (typeof STATES)[number];

/** One session, without a word of the app's own: `rowCopy` puts it in the owner's language. */
export interface StatusRow {
  readonly key: string;
  readonly threadRef: ScopedThreadRef;
  /** The agents' words here are plain text on one line; "" says nothing. */
  readonly name: string;
  readonly state: StatusState;
  readonly now: string | HarnessNextStep;
  readonly tasks: { readonly done: number; readonly of: number } | null;
  /** The parked questions still open. */
  readonly questions: number;
  /** When it began the work it does now; null while it does none. */
  readonly workingSince: string | null;
  /** The thread whose approval card stands in the ticket's chat for it. */
  readonly card: string | null;
}

export interface TicketStatus {
  readonly key: string;
  /** The chat the ticket's sub-sessions ask in. */
  readonly chat: ScopedThreadRef;
  readonly code: string | null;
  readonly title: string;
  readonly rows: ReadonlyArray<StatusRow>;
  /** What the chat itself does or asks, or that all of it is live; null while it has nothing to tell. */
  readonly own: StatusRow | null;
  /** 1 Brainstorm, 2 Coding, 3 Testing; null before the stage is read, blocked, or live. */
  readonly part: 1 | 2 | 3 | null;
  readonly lost: boolean;
}

const CHARS = 140;
const clip = (text: string) => {
  const all = Array.from(text);
  return all.length <= CHARS ? text : `${all.slice(0, CHARS - 1).join("")}…`;
};

/** A text as one line without Markdown, or anything that turns or hides text. */
const oneLine = (text: string): string =>
  text
    .replace(/\p{Cc}+/gu, " ")
    // A joined emoji keeps what joins it.
    .replace(/(?!\u200D)\p{Cf}/gu, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\*\*|__|`+/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/^(?: ?(?:#{1,6}|[-*•>]|\d+[.)]) )+/u, "")
    .trim();
/** Its code and commands are told by what `oneLine` takes away, so the words come first. */
const plain = (text: string): string => oneLine(ownerText(text));

/** The engine's words for a child that left none, which the row's state says better. */
const NO_REPORT = /^Child task (?:ended with status|completed without)\b/u;

const firstSentence = (text: string | null | undefined): string => {
  if (text != null && NO_REPORT.test(text)) return "";
  for (const line of text?.split(/[\r\n]+/u) ?? []) {
    const said = plain(line);
    if (said !== "")
      return clip((/^.*?[.!?](?=\s|$)/u.exec(said)?.[0] ?? said).replace(/\.$/u, ""));
  }
  return "";
};

/** What a session is busy with; null for one that is not. */
function busyWith({ step }: HarnessChatStep): StatusRow["now"] | null {
  const isAtWork =
    step.kind === "working" ||
    step.kind === "held" ||
    step.kind === "units" ||
    (step.kind === "none" && step.waitsFor?.running === true);
  return isAtWork ? step : null;
}

const RUN_ENDS: Readonly<Record<string, StatusState>> = {
  completed: "done",
  failed: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
};

/** The board decides the column; only its "done" does not say whether the run ended well. */
function endOf(unit: HarnessUnitRow): StatusState {
  if (unit.column === "merged" || unit.column === "working") return unit.column;
  if (unit.end === "failed") return "failed";
  if (unit.column === "parked") {
    // Answered, its questions are no longer open, but it has not gone on yet.
    return unit.parked.length > 0 || unit.note.startsWith("Parked:") ? "parked" : "stopped";
  }
  return RUN_ENDS[unit.end ?? "completed"]!;
}

/** What a sub-session asks the owner. An older server lets it ask in its own chat. */
const asksOf = (chat: HarnessChatStep | undefined) =>
  chat?.asks ??
  (chat !== undefined && isOwnersStep(chat.step) ? { step: chat.step, text: null } : null);

type Entry = Pick<HarnessUnitRow, "title" | "threadId" | "note">;

/**
 * The board's entry of each chat of a ticket. On its first run the board does not know a unit's
 * chat yet, only its title: that is the newest chat of the name, and an older one has had its run.
 * One that waits for its folder has no chat at all. `units` stand as they were asked for.
 */
function unitsByChat<Unit extends Entry>(
  subs: ReadonlyArray<Pick<Shell, "id" | "title" | "createdAt">>,
  units: ReadonlyArray<Unit>,
): ReadonlyMap<string, Unit> {
  const found = new Map<string, Unit>();
  for (const unit of units) if (unit.threadId != null) found.set(unit.threadId, unit);
  const newestFirst = [...subs].sort((a, b) => byCreation(b, a));
  for (const unit of [...units].reverse()) {
    if (unit.threadId != null || unit.note.startsWith("queued:")) continue;
    const name = plain(unit.title);
    const sub = newestFirst.find(({ id, title }) => !found.has(id) && plain(title) === name);
    if (sub !== undefined) found.set(sub.id, unit);
  }
  return found;
}

const byCreation = (
  a: Pick<Shell, "id" | "createdAt">,
  b: Pick<Shell, "id" | "createdAt">,
): number => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * What the units of a ticket ask the owner, by unit id. The board only knows that they run, so it
 * is their chats that tell, in the words of every other list.
 */
export function askingUnits(
  board: {
    readonly coordinatorThreadId: string | null;
    readonly units: ReadonlyArray<Entry & Pick<HarnessUnitRow, "id">>;
  },
  environmentId: EnvironmentId | null,
  { shells, steps }: Pick<StatusSources, "shells" | "steps">,
): ReadonlyMap<string, HarnessNextStep> {
  const subs = shells.filter(
    (shell) =>
      shell.environmentId === environmentId && shell.archivedAt === null && isSubSession(shell),
  );
  // Other tickets can have a unit of the same title.
  const its = subs.filter((shell) =>
    [steps.get(keyOf(shell))?.asksIn, shell.lineage.parentThreadId].includes(
      board.coordinatorThreadId as ThreadId,
    ),
  );
  const unitOf = unitsByChat(its, board.units);
  const asking = new Map<string, HarnessNextStep>();
  for (const shell of subs) {
    const asks = asksOf(steps.get(keyOf(shell)));
    const unit = unitOf.get(shell.id);
    if (asks !== null && unit !== undefined) asking.set(unit.id, asks.step);
  }
  return asking;
}

/** A sub-session with what the client knows of it: one at rest or archived has no shell. */
interface SubSession {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly shell: Shell | null;
  readonly chat: HarnessChatStep | undefined;
  readonly unit: HarnessUnitRow | undefined;
}

function subSessionRow(
  { threadRef, title, shell, chat, unit }: SubSession,
  code: string | null,
  card: string | null,
  lost: boolean,
): StatusRow {
  const row = {
    key: threadKey(threadRef),
    threadRef,
    name: clip(plain(titleWithoutCode(title, code))),
    tasks: chat?.tasks ?? null,
    questions: 0,
    workingSince: null,
    card,
  };
  const working = (now: StatusRow["now"], workingSince: string | null): StatusRow => ({
    ...row,
    state: lost ? "lost" : "working",
    now,
    workingSince: lost ? null : workingSince,
  });
  const asks = asksOf(chat);
  if (asks !== null) {
    return { ...row, state: "needsYou", now: clip(plain(asks.text ?? "")) || asks.step };
  }
  const busy = chat === undefined ? null : busyWith(chat);
  if (busy !== null) return working(busy, chat!.since);

  const status = shell?.latestRun?.status;
  const state = unit === undefined ? status !== undefined && RUN_ENDS[status] : endOf(unit);
  // Its run ended, but the board has not heard of it yet; or nobody has said a thing about it.
  if (!state || state === "working") return working({ kind: "working", plan: null }, null);
  const last = shell?.source.latestVisibleMessage;
  return {
    ...row,
    state,
    questions: unit?.parked.length ?? 0,
    now:
      (state === "parked" && clip(plain(unit?.parked[0] ?? ""))) ||
      firstSentence(unit === undefined && last?.role === "assistant" ? last.text : unit?.report) ||
      (state === "failed" ? firstSentence(shell?.runtime?.lastError) : ""),
  };
}

/** Within one state the first that began is on top, so a row moves only when its state changes. */
const inOrder = (rows: ReadonlyArray<StatusRow>): ReadonlyArray<StatusRow> =>
  STATES.flatMap((state) => rows.filter((row) => row.state === state));

function ownRow(
  threadRef: ScopedThreadRef,
  title: string,
  chat: HarnessChatStep,
  lost: boolean,
): StatusRow | null {
  const { step } = chat;
  const asks =
    step.liveStopped !== undefined ||
    (isOwnersStep(step) && !("from" in step && step.from !== undefined));
  const isDone = step.kind === "done";
  const busy = asks || isDone ? step : busyWith(chat);
  if (busy === null) return null;
  return {
    key: threadKey(threadRef),
    threadRef,
    name: title,
    state: asks
      ? "needsYou"
      : isDone
        ? isLiveBroken(step)
          ? "failed"
          : "done"
        : lost
          ? "lost"
          : "working",
    // Which of its tasks it does says less than that the live version is broken.
    now: isLiveBroken(step) ? step : busy,
    tasks: chat.tasks ?? null,
    questions: 0,
    workingSince: asks || isDone || lost ? null : chat.since,
    card: null,
  };
}

const AT_WORK: ReadonlySet<StatusState> = new Set(["needsYou", "working", "lost"]);
/** What the lists are made of. */
export interface StatusSources {
  readonly shells: ReadonlyArray<Shell>;
  readonly steps: ChatSteps;
  /** A ticket's units on that computer, in the order they were asked for. */
  readonly unitsOf: (environmentId: EnvironmentId, code: string) => ReadonlyArray<HarnessUnitRow>;
  /** The computers that are not connected: what they told is old. */
  readonly lost: ReadonlySet<EnvironmentId>;
  /** The key of the one chat that is asked for, so nothing is read for the others. */
  readonly only?: string;
}

/**
 * Every open chat with its sub-sessions: a broken live version first, then those that need the
 * owner, the longest wait on top,
 * then the newest. Which chat a sub-session belongs to is the server's word (`asksIn`).
 */
export function ticketStatuses({
  shells,
  steps,
  unitsOf,
  lost: lostOnes,
  only,
}: StatusSources): ReadonlyArray<TicketStatus> {
  const open = shells.filter((shell) => shell.archivedAt === null);
  const loaded = new Set(open.map((shell) => keyOf(shell)));
  const roots = new Map(
    open.flatMap((shell) =>
      isListedThreadLineage(shell.lineage) ? [[keyOf(shell), shell] as const] : [],
    ),
  );
  const subSessions = new Map<string, Array<Shell>>();
  for (const shell of open) {
    if (!isSubSession(shell)) continue;
    const { environmentId } = shell;
    const home = (steps.get(keyOf(shell))?.asksIn ?? shell.lineage.parentThreadId) as ThreadId;
    const key = threadKey({ environmentId, threadId: home });
    subSessions.set(key, [...(subSessions.get(key) ?? []), shell]);
  }
  for (const subs of subSessions.values()) subs.sort(byCreation);

  /** A ticket's sub-sessions over all its chats: another coordinator can have started some. */
  const subsOf = (environmentId: EnvironmentId, code: string) =>
    [...subSessions].flatMap(([key, subs]) =>
      subs[0]!.environmentId === environmentId && ticketCodeOf(roots.get(key) ?? subs[0]!) === code
        ? subs
        : [],
    );

  const listOf = (chatRef: ScopedThreadRef, shell: Shell | null) => {
    const { environmentId } = chatRef;
    const key = threadKey(chatRef);
    const mine = subSessions.get(key) ?? [];
    const linked = shell ?? mine[0];
    const code = linked === undefined ? null : ticketCodeOf(linked);
    const chat = steps.get(key);
    const lost = lostOnes.has(environmentId);
    const title = shell === null ? "" : clip(oneLine(titleWithoutCode(shell.title, code)));
    // Of several chats on a ticket only the one that carries it has the board's units.
    const units =
      code === null || (mine.length === 0 && chat?.stage === undefined)
        ? []
        : unitsOf(environmentId, code);
    const unitOf = unitsByChat(
      code === null || units.length === 0 ? [] : subsOf(environmentId, code),
      units,
    );
    const atRest = units.flatMap((unit): ReadonlyArray<SubSession> => {
      if (unit.threadId == null) return [];
      const threadRef = scopeThreadRef(environmentId, unit.threadId as ThreadId);
      const sub = steps.get(threadKey(threadRef));
      if (loaded.has(threadKey(threadRef))) return [];
      if (sub === undefined) {
        // An archived one is merged or done, until its ticket has started newer ones.
        const state = endOf(unit);
        if (unit.past !== false || (state !== "done" && state !== "merged")) return [];
      } else if (sub.asksIn !== undefined && sub.asksIn !== chatRef.threadId) return [];
      return [{ threadRef, title: unit.title, shell: null, chat: sub, unit }];
    });
    const rows = [
      ...atRest,
      ...mine.map((sub): SubSession => ({
        threadRef: scopeThreadRef(environmentId, sub.id),
        title: sub.title,
        shell: sub,
        chat: steps.get(keyOf(sub)),
        unit: unitOf.get(sub.id),
      })),
    ].map((sub) => {
      const { threadId } = sub.threadRef;
      const card = chat?.approvals?.find(({ session }) => session.threadId === threadId);
      return subSessionRow(sub, code, card?.threadId ?? null, lost);
    });
    const own =
      shell === null || chat === undefined || chat.asideUntil !== null
        ? null
        : ownRow(chatRef, title, chat, lost);
    const stagePart =
      chat?.stage === undefined
        ? null
        : (stageParts(chat.stage, null).find(({ state }) => state === "current")?.part ?? null);
    const list: TicketStatus = {
      key,
      chat: chatRef,
      code,
      title,
      rows: inOrder(rows),
      own,
      part: stagePart,
      lost,
    };
    const waits = [own, ...rows].some((row) => row?.state === "needsYou");
    const createdAt = linked?.createdAt ?? "";
    const rank = chat === undefined ? 2 : liveRank(chat.step);
    return { list, rank, since: waits ? (chat?.since ?? createdAt) : null, createdAt };
  };

  const lists = [...roots.values()]
    .filter((shell) => only === undefined || keyOf(shell) === only)
    .map((shell) => listOf(scopeThreadRef(shell.environmentId, shell.id), shell));
  // A chat that is archived, or at rest and not loaded, can still have sub-sessions at work.
  for (const [key, [first]] of subSessions) {
    if (only !== undefined || roots.has(key)) continue;
    const home = steps.get(keyOf(first!))?.asksIn ?? first!.lineage.parentThreadId;
    const left = listOf(scopeThreadRef(first!.environmentId, home as ThreadId), null);
    if (left.list.rows.some(({ state }) => AT_WORK.has(state))) lists.push(left);
  }
  return lists
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.since === null || b.since === null
          ? Number(a.since === null) - Number(b.since === null) ||
            b.createdAt.localeCompare(a.createdAt)
          : a.since.localeCompare(b.since)),
    )
    .map(({ list }) => list);
}

export interface StatusRowCopy {
  readonly name: string;
  readonly now: string;
  /** "3 of 6", or "" without a task list. */
  readonly tasks: string;
  readonly state: string;
  /** All of it, for a screen reader. */
  readonly spoken: string;
}

function workingCopy(since: string | null, nowMs: number, resolve: M): string {
  const minutes = since === null ? 0 : Math.floor((nowMs - Date.parse(since)) / 60_000);
  if (!(minutes >= 1)) return resolve(msg`Working`);
  if (minutes < 60) return resolve(msg`Working, ${{ minutes }} min`);
  return resolve(
    msg`Working, ${{ hours: Math.floor(minutes / 60) }} h ${{ minutes: minutes % 60 }} min`,
  );
}

function stateCopy(row: StatusRow, nowMs: number, resolve: M): string {
  switch (row.state) {
    case "needsYou":
      return resolve(msg`Needs you`);
    case "failed":
      return resolve(msg`Failed`);
    case "parked": {
      const count = row.questions;
      if (count === 0) return resolve(msg({ context: "a session waits for answers" })`Parked`);
      return resolve(
        msg`${plural({ count }, { one: part`Parked, ${{ count }} question`, other: part`Parked, ${{ count }} questions` })}`,
      );
    }
    case "stopped":
      return resolve(msg({ context: "state of a session" })`Stopped`);
    case "working":
      return workingCopy(row.workingSince, nowMs, resolve);
    case "lost":
      return resolve(msg({ context: "its computer is not connected" })`Was working`);
    case "done":
      return resolve(msg({ context: "state of a session" })`Done`);
    case "merged":
      return resolve(msg({ context: "state of a session" })`Merged`);
  }
}

export function rowCopy(row: StatusRow, nowMs: number, resolve: M): StatusRowCopy {
  const name = row.name || resolve(msg`Sub-session`);
  const now =
    typeof row.now === "string"
      ? row.now
      : isLiveBroken(row.now)
        ? stepCopy(row.now, resolve).title
        : row.now.kind === "working"
          ? // Its state says that it works. What follows from the owner's OK is old once it is lost.
            row.state === "lost" && row.now.why !== undefined
            ? ""
            : clip(plain(stepCopy(row.now, resolve).detail ?? ""))
          : row.now.kind === "stuck"
            ? clip(plain(row.now.reason))
            : stepCopy(row.now, resolve).title;
  const tasks =
    row.tasks === null ? "" : resolve(msg`${{ done: row.tasks.done }} of ${{ of: row.tasks.of }}`);
  const state = stateCopy(row, nowMs, resolve);
  return { name, now, tasks, state, spoken: [name, now, tasks, state].filter(Boolean).join(", ") };
}

const countStates = (rows: ReadonlyArray<StatusRow>) =>
  STATES.flatMap((state) => {
    const count = rows.filter((row) => row.state === state).length;
    return count === 0 ? [] : [{ state, count }];
  });

const needYou = (count: number, resolve: M) =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} needs you`, other: part`${{ count }} need you` })}`,
  );

/** "4 sub-sessions", "1 needs you", and "2 working", "1 done". */
export function statesCopy(
  rows: ReadonlyArray<StatusRow>,
  resolve: M,
): {
  readonly total: string;
  readonly needsYou: string | null;
  readonly others: ReadonlyArray<string>;
} {
  const counts = countStates(rows);
  const asking = counts.find(({ state }) => state === "needsYou")?.count;
  return {
    total: resolve(
      msg`${plural({ count: rows.length }, { one: part`${{ count: rows.length }} sub-session`, other: part`${{ count: rows.length }} sub-sessions` })}`,
    ),
    needsYou: asking === undefined ? null : needYou(asking, resolve),
    others: counts.flatMap(({ state, count }) => {
      switch (state) {
        case "needsYou":
          return [];
        case "failed":
          return [resolve(msg`${{ count }} failed`)];
        case "parked":
          return [resolve(msg`${{ count }} parked`)];
        case "stopped":
          return [resolve(msg`${{ count }} stopped`)];
        case "working":
          return [resolve(msg`${{ count }} working`)];
        case "lost":
          return [resolve(msg`${{ count }} not connected`)];
        case "done":
          return [resolve(msg`${{ count }} done`)];
        case "merged":
          return [resolve(msg`${{ count }} merged`)];
      }
    }),
  };
}

function sentencePart(state: StatusState, count: number, resolve: M): string {
  switch (state) {
    case "needsYou":
      return needYou(count, resolve);
    case "failed":
      return resolve(msg`${{ count }} failed`);
    case "parked":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} is parked`, other: part`${{ count }} are parked` })}`,
      );
    case "stopped":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} has stopped`, other: part`${{ count }} have stopped` })}`,
      );
    case "working":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} is working`, other: part`${{ count }} are working` })}`,
      );
    case "lost":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} is not connected`, other: part`${{ count }} are not connected` })}`,
      );
    case "done":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} is done`, other: part`${{ count }} are done` })}`,
      );
    case "merged":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} is merged`, other: part`${{ count }} are merged` })}`,
      );
  }
}

/** "1 needs you, 6 are working, 1 is done", over all the rows of a page. */
export function statesSentence(rows: ReadonlyArray<StatusRow>, resolve: M): string {
  const said = countStates(rows).map(({ state, count }) => sentencePart(state, count, resolve));
  return said.length === 0 ? resolve(msg`No session is running.`) : said.join(", ");
}

function partCopy(stagePart: 1 | 2 | 3, resolve: M): string {
  return stagePart === 1
    ? resolve(msg`Scoping`)
    : stagePart === 2
      ? resolve(msg`Coding`)
      : resolve(msg`Testing`);
}

/** The ticket's part, and its computer where that is another one. */
export function ticketLine(
  list: TicketStatus,
  {
    computer,
    lastSeen,
  }: {
    readonly computer: string | null;
    /** When a lost computer was last heard, ready to read; null when that is not known. */
    readonly lastSeen: string | null;
  },
  resolve: M,
): string {
  const at = list.part === null ? null : partCopy(list.part, resolve);
  const place =
    computer === null
      ? at
      : at === null
        ? resolve(msg`On ${{ computer }}`)
        : resolve(msg`${{ part: at }} on ${{ computer }}`);
  if (list.lost) {
    const seen =
      lastSeen === null
        ? resolve(msg`not connected`)
        : resolve(msg`last seen ${{ time: lastSeen }}`);
    return place === null ? seen : `${place}, ${seen}`;
  }
  return place ?? "";
}

const ROWS_SHOWN = 6;

/** The rows a list shows: the first six, and what is merged only when the owner asks for it. */
export function shownRows(
  rows: ReadonlyArray<StatusRow>,
  open: { readonly all: boolean; readonly merged: boolean },
): {
  readonly rows: ReadonlyArray<StatusRow>;
  /** How many a click on "Show more" adds; 0 when it offers nothing. */
  readonly more: number;
  readonly merged: number;
} {
  const merged = rows.filter(({ state }) => state === "merged");
  const others = rows.filter(({ state }) => state !== "merged");
  return {
    rows: [...(open.all ? others : others.slice(0, ROWS_SHOWN)), ...(open.merged ? merged : [])],
    more: Math.max(0, others.length - ROWS_SHOWN),
    merged: merged.length,
  };
}

const NO_UNITS: ReadonlyArray<HarnessUnitRow> = [];

/** The status lists of all computers. They change with a step or a state, never with a token. */
export function createStatusAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  from: {
    readonly computersAtom: Atom.Atom<ReadonlyArray<Computer>>;
    /** Without their streaming timestamps. */
    readonly shellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
    /** With them: read only for a computer that is lost, which streams nothing. */
    readonly liveShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
    readonly chatStepsAtom: Atom.Atom<ChatSteps>;
  },
) {
  /** Changes when a chat of the ticket starts or ends a turn: its unit may stand elsewhere then. */
  const turnsSignal = Atom.family((target: string) => {
    const [environmentId, ticket] = JSON.parse(target) as [EnvironmentId, string];
    return Atom.make((get) => {
      const steps = get(from.chatStepsAtom);
      const chats = new Set<string>();
      for (const shell of get(from.shellsAtom)) {
        if (shell.environmentId === environmentId && ticketCodeOf(shell) === ticket) {
          chats.add(shell.id);
        }
      }
      return [...steps]
        .flatMap(([key, { threadId, asksIn, step, since }]) =>
          (chats.has(threadId) || (asksIn !== undefined && chats.has(asksIn))) &&
          key === threadKey({ environmentId, threadId: threadId as ThreadId })
            ? [`${threadId} ${step.kind} ${since}`]
            : [],
        )
        .sort()
        .join();
    }).pipe(Atom.withLabel(`harness:status:turns:${target}`));
  });
  const units = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:harness-units:status",
    tag: HARNESS_UNIT_WS_METHODS.ticket,
    // Only that a unit is merged can become known without a turn, and that can wait.
    refreshIntervalMs: 5 * 60_000,
    refreshTrigger: ({ environmentId, input }) =>
      turnsSignal(JSON.stringify([environmentId, input.ticket])),
  });
  const lostAtom = Atom.make(
    (get): ReadonlySet<EnvironmentId> =>
      new Set(
        get(from.computersAtom).flatMap(({ environmentId, connected }) =>
          connected ? [] : [environmentId],
        ),
      ),
  ).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("harness:status:lost"));

  const read = (get: Atom.AtomContext, only?: string) => {
    return ticketStatuses({
      shells: get(from.shellsAtom),
      steps: get(from.chatStepsAtom),
      unitsOf: (environmentId, ticket) =>
        Option.getOrNull(lastAnswer(get(units({ environmentId, input: { ticket } }))))?.units ??
        NO_UNITS,
      lost: get(lostAtom),
      ...(only === undefined ? {} : { only }),
    });
  };
  const ticketStatusesAtom = Atom.make((get) => read(get)).pipe(
    Atom.withEquality(Equal.equals),
    Atom.withLabel("harness:status:tickets"),
  );
  /** One chat's own list; null when the thread has none, as a sub-session. */
  const statusOfChat = Atom.family((key: string) =>
    Atom.make((get) => read(get, key)[0] ?? null).pipe(
      Atom.withEquality(Equal.equals),
      Atom.withLabel(`harness:status:chat:${key}`),
    ),
  );
  /** When a lost computer last told anything about its chats; null while it is connected. */
  const lastSeenAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get): string | null =>
      get(lostAtom).has(environmentId)
        ? (get(from.liveShellsAtom)
            .flatMap((shell) => (shell.environmentId === environmentId ? [shell.updatedAt] : []))
            .sort()
            .at(-1) ?? null)
        : null,
    ).pipe(Atom.withLabel(`harness:status:last-seen:${environmentId}`)),
  );
  return {
    units,
    ticketStatusesAtom,
    lastSeenAtom,
    statusOfChatAtom: (threadRef: ScopedThreadRef) => statusOfChat(threadKey(threadRef)),
  };
}
