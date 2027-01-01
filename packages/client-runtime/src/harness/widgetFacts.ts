// oxlint-disable effecttsgo/global-date -- the news is dated on the owner's clock.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { HarnessAccountView } from "@t3tools/contracts/harnessAccounts";
import { type HarnessNextStep, isLiveStepChat } from "@t3tools/contracts/harnessSessions";
import type {
  HarnessTestCheckState,
  HarnessTestQuestionKind,
  HarnessTestRow,
} from "@t3tools/contracts/harnessTests";
import { type M, msg, part, plural } from "gt-i18n";

import { scopeThreadRef } from "../environment/scoped.ts";
import { threadKey } from "../state/entities.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { loginTrouble, percent, windowShare } from "./accounts.ts";
import { type ChatSteps, keyOf, ownersChats } from "./nextSteps.ts";
import { isLiveBroken, stepCopy } from "./stepCopy.ts";
import { type TestAt, testOfTicket } from "./tests.ts";
import { codeInTitle, ticketCodeOf, ticketLinkOf, titleWithoutCode } from "./ticketCode.ts";
import { type SidebarCoordinator, type SidebarSession, sidebarSessions } from "./ticketGroups.ts";

/** From here on a widget says from when its news is, and is no longer coloured. */
export const WIDGET_NEWS_OLD_MS = 15 * 60_000;

export interface WidgetComputer {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  /** What its silence or its answer is worth. */
  readonly answer: "told" | "partial" | "silent" | "off";
}

export interface WidgetInput {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly steps: ChatSteps;
  /** Those whose chats are listed (`listedComputerIds`): what goes on elsewhere is not the owner's. */
  readonly computers: ReadonlyArray<WidgetComputer>;
  readonly tests: ReadonlyArray<TestAt>;
  readonly accounts: ReadonlyArray<{
    readonly computer: Pick<WidgetComputer, "environmentId" | "name">;
    /** Null when it did not tell them. */
    readonly accounts: ReadonlyArray<HarnessAccountView> | null;
  }>;
  /** When all this was known. */
  readonly toldAt: number;
  /** When the widget shows it. */
  readonly at: number;
}

export type BarPart = "passed" | "now" | "fixing" | "open";

/** Shown while the phone is locked: a ticket code and fixed words, nothing else. */
export interface LockedRow {
  readonly code: string;
  readonly words: string;
  readonly waits: boolean;
}

export interface LockedFacts {
  readonly count: string;
  readonly label: string;
  /** Three lines together with the notes. */
  readonly rows: ReadonlyArray<LockedRow>;
  readonly notes: ReadonlyArray<string>;
  readonly stale: boolean;
}

/** How far a test is; all null without one. */
export interface TestProgress {
  readonly bar: ReadonlyArray<BarPart> | null;
  readonly progress: string | null;
  readonly tone: Exclude<BarPart, "open"> | null;
}

/** A test that a locked phone follows, in fixed words and numbers like its other rows. */
export interface FollowedTest extends TestProgress {
  readonly code: string;
  readonly words: string;
  /** What stands beside the words: how far it is, and for how long already. */
  readonly beside: string;
  /** Stands there instead once the news is old. */
  readonly asOf: string;
}

export interface HomeRow extends LockedRow, TestProgress {
  /** The words where there is room, with the minutes the owner's check takes. */
  readonly full: string;
  /** The same for a small widget. */
  readonly brief: string;
  /** Its live check failed: red. */
  readonly broken: boolean;
  readonly title: string;
  /** Null while there is only one. */
  readonly computer: string | null;
  readonly chat: ScopedThreadRef;
  /** The ticket whose test the words are about; null when they are about the chat. */
  readonly test: string | null;
}

export interface HomeFacts {
  readonly count: string;
  /** Under the count. */
  readonly label: string;
  /** The count and the label in one. */
  readonly heading: string;
  readonly rows: ReadonlyArray<HomeRow>;
  readonly note: string | null;
  /** The note beside a large count, which says itself that there may be more. */
  readonly short: string | null;
  /** The note under three rows, with what they leave out. */
  readonly foot: string | null;
  readonly stale: boolean;
}

export interface UsageFacts {
  /** Says so when no account is known. */
  readonly title: string;
  readonly accounts: ReadonlyArray<{
    readonly label: string;
    readonly percent: number | null;
    readonly value: string;
  }>;
  readonly note: string | null;
  readonly stale: boolean;
}

export interface WidgetFacts {
  /** Nothing a locked phone may not show ever goes in here. */
  readonly locked: LockedFacts;
  readonly home: HomeFacts;
  readonly usage: UsageFacts;
}

const LOCKED_LINES = 3;
const MEDIUM_ROWS = 3;
const LARGE_ROWS = 4;
const USAGE_ROWS = 2;
const FOLLOWED_TESTS = 2;
/** More blocks than this can't be told apart in a widget. */
const BAR_PARTS = 24;

/** The owner's step in fixed words: no question, no reason, no pull request number. */
function stepWords(step: HarnessNextStep, resolve: M): string {
  switch (step.kind) {
    case "ask":
      return resolve(msg`Your answer`);
    case "mergeBlocked":
      return resolve(msg`Can’t merge yet`);
    case "request":
      if (step.signoff === "push-confirm") return resolve(msg`Confirm the push`);
      if (step.signoff === "go-live") return questionWords("go-live", resolve);
      if (step.signoff !== null) return resolve(msg`Your check`);
      return step.request === "questions"
        ? resolve(msg`Your answer`)
        : stepCopy(step, resolve).short;
    case "stuck":
    case "merge":
    case "unblock":
    case "stage":
      return stepCopy(step, resolve).short;
    // Not the owner's.
    case "held":
    case "working":
    case "units":
    case "done":
    case "unread":
    case "none":
      return "";
  }
}

/** The words that a small widget and a locked phone would cut. */
function fewWords(step: HarnessNextStep, words: string, resolve: M): string {
  if (step.liveStopped !== undefined) return resolve(msg`Stopped`);
  if (isLiveBroken(step)) return resolve(msg`Live check failed`);
  if (step.kind === "stage") {
    if (step.test === "notRight") return resolve(msg`Not right`);
    if (step.stage <= 4) return resolve(msg`Brainstorm`);
    if (step.stage > 10 && step.look === undefined) return resolve(msg`Live check`);
  }
  if (step.kind === "request" && step.request === "guest") return resolve(msg`Guest message`);
  return words;
}

const BAR_PART = {
  waiting: "open",
  testing: "now",
  passed: "passed",
  fixing: "fixing",
} as const satisfies Record<HarnessTestCheckState, BarPart>;
/** What a block of several checks shows. */
const BAR_FIRST = ["fixing", "now", "open", "passed"] as const;

function barOf(parts: ReadonlyArray<BarPart>): ReadonlyArray<BarPart> {
  if (parts.length <= BAR_PARTS) return parts;
  const start = (block: number) => Math.floor((block * parts.length) / BAR_PARTS);
  return Array.from({ length: BAR_PARTS }, (_, block) => {
    const held = parts.slice(start(block), start(block + 1));
    return BAR_FIRST.find((part) => held.includes(part))!;
  });
}

/** A test at work, or one whose question waits for the owner; any other is over. */
const isOpen = ({ state, question }: HarnessTestRow) =>
  question !== null || state === "testing" || state === "fixing";

const NO_TEST: TestProgress = { bar: null, progress: null, tone: null };

/** The check a running test is at, counted as its page does, or how many passed. */
function stepOf({ state, record }: HarnessTestRow): { count: number; total: number } | null {
  const checks = record?.checks ?? [];
  const total = checks.length;
  if (total === 0) return null;
  const passed = checks.filter((check) => check.state === "passed").length;
  if (state !== "testing") return { count: passed, total };
  const running = checks.findIndex((check) => check.state === "testing");
  return { count: Math.min(total, (running === -1 ? passed : running) + 1), total };
}

function testProgress(test: HarnessTestRow | null, resolve: M): TestProgress {
  const step = test === null || !isOpen(test) ? null : stepOf(test);
  if (step === null) return NO_TEST;
  const parts = (test?.record?.checks ?? []).map(({ state }) => BAR_PART[state]);
  const { count, total } = step;
  return {
    bar: barOf(parts),
    progress: resolve(msg`${{ count }} of ${{ total }}`),
    tone: parts.includes("fixing")
      ? "fixing"
      : parts.every((part) => part === "passed")
        ? "passed"
        : "now",
  };
}

const triesOf = ({ record }: HarnessTestRow) =>
  Math.max(
    1,
    ...(record?.checks ?? []).flatMap((check) => (check.state === "fixing" ? [check.tries] : [])),
  );

/** What is done in a test at work. Nothing is known of one that a newer version recorded. */
function testWords(test: HarnessTestRow, resolve: M): string {
  if (test.record === null) return "";
  if (test.state !== "fixing") return resolve(msg`Testing`);
  return resolve(msg`Fixing, try ${{ tries: triesOf(test) }}`);
}

/** The same where there is little room: beside the bar, and alone on a locked phone. */
function shortTestWords(test: HarnessTestRow, resolve: M): { words: string; alone: string } {
  const step = stepOf(test);
  const words =
    test.record !== null && test.state === "fixing"
      ? resolve(
          msg({
            context: "a ticket on a widget, as short as it can be",
          })`Fixing, try ${{ tries: triesOf(test) }}`,
        )
      : testWords(test, resolve);
  const alone =
    step === null || test.state === "fixing"
      ? words
      : resolve(
          msg({
            context: "a ticket on a widget, as short as it can be",
          })`Testing ${{ now: step.count }} of ${{ count: step.total }}`,
        );
  return { words, alone };
}

const questionWords = (kind: HarnessTestQuestionKind, resolve: M) =>
  kind === "test-ok" ? resolve(msg`Your check`) : resolve(msg`Put it live`);

const withMinutes = (words: string, minutes: number | null | undefined, resolve: M) =>
  minutes == null || words !== resolve(msg`Your check`)
    ? words
    : resolve(msg`Your check, ${{ minutes }} min`);

const lines = (...texts: ReadonlyArray<string | null | undefined>) =>
  texts.filter(Boolean).join(" · ") || null;

/** Which computers the widget can't speak for; the names are for the home screen only. */
function missingText(computers: ReadonlyArray<WidgetComputer>, resolve: M) {
  const names = (answer: WidgetComputer["answer"]) =>
    computers.flatMap((computer) => (computer.answer === answer ? [computer.name] : []));
  const off = names("off");
  const silent = names("silent");
  const partial = names("partial").length > 0 ? resolve(msg`Not every ticket could be read`) : null;
  const named = lines(
    off.length === 0
      ? null
      : resolve(
          msg`${plural({ count: off.length }, { "=1": part`${{ computers: off.join(", ") }} is off`, other: part`${{ computers: off.join(", ") }} are off` })}`,
        ),
    silent.length === 0 ? null : resolve(msg`${{ computers: silent.join(", ") }} did not answer`),
  );
  if (named === null && partial === null) return null;
  return {
    /** In full, where nothing else says that there may be more. */
    home: lines(
      off.length === 0
        ? null
        : resolve(
            msg`${plural({ count: off.length }, { "=1": part`${{ computers: off.join(", ") }} is off, may be more`, other: part`${{ computers: off.join(", ") }} are off, may be more` })}`,
          ),
      silent.length === 0
        ? null
        : resolve(msg`${{ computers: silent.join(", ") }} did not answer, may be more`),
      partial,
    ),
    /** Beside a count that says so itself. */
    short: lines(named, partial),
    computers: named,
    locked: named === null ? partial! : resolve(msg`A computer is missing`),
  };
}

type Work = HomeRow & {
  readonly kind: "waits" | "fixing" | "testing" | "coding";
  /** The words on a locked phone. */
  readonly alone: string;
};
const WORK_ORDER = ["waits", "fixing", "testing", "coding"] as const;

function workRows({ shells, steps, computers, tests }: WidgetInput, resolve: M) {
  const shellOf = new Map(shells.map((shell) => [keyOf(shell), shell]));
  const testOf = (shell: EnvironmentThreadShell, code: string | null) =>
    code === null ? null : (testOfTicket(tests, shell.environmentId, code)?.test ?? null);
  const computerOf = new Map(computers.map((computer) => [computer.environmentId, computer]));
  const listed = new Set(computerOf.keys());
  const row = (
    shell: EnvironmentThreadShell,
    code: string | null,
    work: {
      readonly kind: Work["kind"];
      readonly words: string;
      readonly full?: string;
      readonly brief?: string;
      readonly alone?: string;
      readonly broken?: boolean;
      readonly about?: HarnessTestRow | null;
    },
  ): Work => ({
    kind: work.kind,
    code: code ?? resolve(msg({ context: "a chat without a ticket" })`Chat`),
    words: work.words,
    full: work.full ?? work.words,
    brief: work.brief ?? work.full ?? work.words,
    alone: work.alone ?? work.words,
    broken: work.broken ?? false,
    waits: work.kind === "waits",
    ...testProgress(testOf(shell, code), resolve),
    title:
      [ticketLinkOf(shell)?.title ?? "", shell.title]
        .map((title) => titleWithoutCode(title, code))
        .find((title) => title !== "") ?? "",
    computer: computers.length > 1 ? (computerOf.get(shell.environmentId)?.name ?? null) : null,
    chat: scopeThreadRef(shell.environmentId, shell.id),
    // Of a test that a newer version recorded its page can show nothing.
    test: work.about?.record ? work.about.ticket : null,
  });

  const waits = ownersChats(shells, steps, listed).waiting.map(({ shell, chat: { step } }) => {
    const code = ticketCodeOf(shell) ?? codeInTitle(shell.title);
    const test = testOf(shell, code);
    const asked = test?.question?.threadId === shell.id ? test : null;
    const broken = isLiveBroken(step);
    const words = broken
      ? step.liveStopped === undefined
        ? resolve(msg`The live check failed`)
        : resolve(msg`Stopped on the way live`)
      : asked?.question != null
        ? questionWords(asked.question.kind, resolve)
        : stepWords(step, resolve);
    const alone = fewWords(step, words, resolve);
    const minutes = (step.kind === "request" ? step.minutes : null) ?? test?.record?.minutes;
    return row(shell, code, {
      kind: "waits",
      words,
      full: withMinutes(words, minutes, resolve),
      brief: withMinutes(alone, minutes, resolve),
      alone,
      broken,
      about: asked,
    });
  });

  /** A live step at work is no coding. */
  const isLive = ({ threadRef }: SidebarSession) => {
    const shell = shellOf.get(threadKey(threadRef));
    return shell !== undefined && isLiveStepChat(shell);
  };
  const busySince = (group: SidebarCoordinator) =>
    [group, ...group.children]
      .flatMap((row) =>
        (row.chat?.step.kind === "working" || row.chat?.step.kind === "units") && !isLive(row)
          ? [row.chat.since]
          : [],
      )
      .sort()[0];
  const busy = sidebarSessions(shells, steps, listed)
    .flatMap((group) => {
      const since = busySince(group);
      return since === undefined ? [] : [{ group, since }];
    })
    .sort((a, b) => a.since.localeCompare(b.since));
  const atWork = busy.flatMap(({ group }): ReadonlyArray<Work> => {
    const shell = shellOf.get(threadKey(group.threadRef));
    if (
      shell === undefined ||
      // The ticket is listed for what waits in it.
      [group, ...group.children].some(({ waiting }) => waiting) ||
      // What a computer did before it went away is not what it does now.
      computerOf.get(shell.environmentId)?.answer === "off"
    ) {
      return [];
    }
    const code = group.ticketCode ?? codeInTitle(shell.title);
    const found = testOf(shell, code);
    const test = found !== null && isOpen(found) ? found : null;
    if (test === null) {
      const words = resolve(msg({ context: "what a chat does now" })`Coding`);
      return [row(shell, code, { kind: "coding", words })];
    }
    const kind = test.state === "fixing" ? "fixing" : "testing";
    const full = testWords(test, resolve);
    return [row(shell, code, { kind, ...shortTestWords(test, resolve), full, about: test })];
  });
  return {
    waiting: waits.length,
    rows: WORK_ORDER.flatMap((kind) => [...waits, ...atWork].filter((work) => work.kind === kind)),
  };
}

/** What a computer's list says of an account, under one key for the same login on two computers. */
function usageRows({ accounts, toldAt }: WidgetInput, resolve: M): UsageFacts["accounts"] {
  const found = new Map<
    string,
    { readonly account: HarnessAccountView; readonly computer: string }
  >();
  for (const { computer, accounts: listed } of accounts) {
    for (const account of listed ?? []) {
      if (loginTrouble(account) === "unconfirmed") continue;
      const email = (account.signedInAs ?? account.identity?.email)?.trim().toLowerCase();
      const key = email ?? `${computer.environmentId}:${account.id}`;
      const held = found.get(key);
      if (
        held === undefined ||
        (account.meter.updatedAt ?? 0) > (held.account.meter.updatedAt ?? 0)
      ) {
        found.set(key, { account, computer: held?.computer ?? computer.name });
      }
    }
  }
  const all = [...found.values()].map(({ account, computer }) => {
    const { fiveHour, sevenDay, status } = account.meter;
    const out = status === "needsSignIn" || loginTrouble(account) === "signedOut";
    const measured = !out && (fiveHour !== null || sevenDay !== null);
    const now = toldAt / 1000;
    const used = percent(Math.max(windowShare(fiveHour, now), windowShare(sevenDay, now)));
    const shared = [...found.values()].filter((other) => other.account.label === account.label);
    return {
      label: shared.length > 1 ? `${account.label}, ${computer}` : account.label,
      percent: measured ? used : null,
      value: out ? resolve(msg`Signed out`) : measured ? `${used}%` : "–",
      // One that is out stops work as a full one does.
      weight: out ? 101 : measured ? used : -1,
    };
  });
  const shown = new Set([...all].sort((a, b) => b.weight - a.weight).slice(0, USAGE_ROWS));
  return all.flatMap(({ weight: _, ...account }, index) =>
    shown.has(all[index]!) ? [account] : [],
  );
}

/** What the widgets show, from what the app knows. They only draw it. */
export function widgetFacts(
  input: WidgetInput,
  /** Leaves the day out for a time on the day of `nowMs`. */
  formatTime: (iso: string, nowMs: number) => string,
  resolve: M,
): WidgetFacts {
  const { toldAt, at, computers } = input;
  const { waiting, rows } = workRows(input, resolve);
  const accounts = usageRows(input, resolve);
  const missing = missingText(computers, resolve);
  const untold = new Set(
    input.accounts.flatMap((at) => (at.accounts === null ? [at.computer.environmentId] : [])),
  );
  const missingAccounts = missingText(
    computers.map((computer) =>
      computer.answer !== "off" && untold.has(computer.environmentId)
        ? { ...computer, answer: "silent" }
        : computer,
    ),
    resolve,
  );
  const stale = at - toldAt >= WIDGET_NEWS_OLD_MS;
  const time = stale ? formatTime(new Date(toldAt).toISOString(), at) : null;
  const asOf = time === null ? null : resolve(msg`as of ${{ time }}`);

  const count = missing === null ? String(waiting) : waiting === 0 ? "?" : `${waiting}+`;
  const heading =
    waiting > 0
      ? resolve(
          msg`${plural({ count: waiting }, { one: part`${{ count: waiting }} waits on you`, other: part`${{ count: waiting }} wait on you` })}`,
        )
      : (missing?.home ?? resolve(msg`Nothing waits on you`));
  const label =
    waiting > 0
      ? resolve(
          msg({
            context: "under a large count",
          })`${plural({ count: waiting }, { one: "waits on you", other: "wait on you" })}`,
        )
      : (missing?.home ?? resolve(msg({ context: "under a large zero" })`nothing waits`));

  const left = rows.slice(MEDIUM_ROWS);
  const more =
    left.length === 0
      ? null
      : left.every(({ kind }) => kind === "coding")
        ? resolve(msg`${{ count: left.length }} more coding`)
        : resolve(msg`${{ count: left.length }} more`);

  const notes = [missing?.locked ?? null, asOf].filter((note) => note !== null);
  return {
    locked: {
      count,
      label: time ?? resolve(msg({ context: "chats that wait, under a count" })`waiting`),
      rows: rows
        .slice(0, LOCKED_LINES - notes.length)
        .map(({ code, alone, waits }) => ({ code, words: alone, waits })),
      notes:
        rows.length === 0 && missing === null ? [resolve(msg`Nothing waits`), ...notes] : notes,
      stale,
    },
    home: {
      count,
      label,
      heading,
      rows: rows.slice(0, LARGE_ROWS).map(({ kind: _kind, alone: _alone, ...row }) => row),
      note: lines(waiting > 0 ? missing?.home : null, asOf),
      short: lines(waiting > 0 ? missing?.short : null, asOf),
      foot: lines(more, missing?.home, asOf),
      stale,
    },
    usage: {
      title:
        accounts.length > 0 ? resolve(msg`Claude usage`) : resolve(msg`No Claude account to show`),
      accounts,
      note: lines(missingAccounts?.computers, asOf),
      stale,
    },
  };
}

/** The tests a locked phone follows now, the newest first. */
export function followedTests(
  { shells, tests, at }: Pick<WidgetInput, "shells" | "tests" | "at">,
  formatTime: (iso: string, nowMs: number) => string,
  resolve: M,
): ReadonlyArray<{
  /** Another run of the same ticket is another test. */
  readonly key: string;
  readonly facts: FollowedTest;
  readonly environmentId: EnvironmentId;
  readonly chat: ScopedThreadRef | null;
  /** From here on the news is old, and the phone stops following it. */
  readonly oldAt: number;
}> {
  return tests
    .flatMap(({ environmentId, test }) => {
      const { ticket, run, question, record } = test;
      const newsAt = Math.max(
        Date.parse(test.updatedAt),
        question === null ? 0 : Date.parse(question.askedAt),
      );
      const oldAt = newsAt + WIDGET_NEWS_OLD_MS;
      if (record === null || !isOpen(test) || !(at < oldAt)) return [];
      const progress = testProgress(test, resolve);
      const minutes = Math.max(0, Math.floor((at - Date.parse(record.startedAt)) / 60_000));
      const shell = shells.find(
        (candidate) =>
          candidate.environmentId === environmentId &&
          candidate.archivedAt === null &&
          (question === null
            ? ticketCodeOf(candidate) === ticket && candidate.lineage.parentThreadId === null
            : candidate.id === question.threadId),
      );
      return [
        {
          key: JSON.stringify([environmentId, ticket, run]),
          startedAt: Date.parse(record.startedAt),
          oldAt,
          environmentId,
          chat: shell === undefined ? null : scopeThreadRef(environmentId, shell.id),
          facts: {
            code: ticket,
            words:
              question === null
                ? testWords(test, resolve)
                : withMinutes(questionWords(question.kind, resolve), record.minutes, resolve),
            beside:
              question === null
                ? [progress.progress, resolve(msg`${{ minutes }} min`)].filter(Boolean).join(" · ")
                : (progress.progress ?? ""),
            asOf: resolve(
              msg`as of ${{ time: formatTime(new Date(newsAt).toISOString(), newsAt) }}`,
            ),
            ...progress,
          },
        },
      ];
    })
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, FOLLOWED_TESTS)
    .map(({ startedAt: _, ...test }) => test);
}
