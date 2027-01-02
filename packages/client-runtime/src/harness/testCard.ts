/**
 * What a test shows, when, and in which words. The Mac and the phone draw it, neither decides it.
 * It says nothing that the row, the record or the open question does not say.
 */
import { DeviceNotFoundError, DeviceOperationError } from "@t3tools/contracts/device";
import {
  HARNESS_TEST_ANSWERS,
  HarnessTestsError,
  type HarnessTest,
  type HarnessTestBrief,
  type HarnessTestCheck,
  type HarnessTestCheckState,
  type HarnessTestLiveStep,
  type HarnessTestPicture,
  type HarnessTestQuestion,
  type HarnessTestRecord,
  type HarnessTestRow,
  type HarnessTestSimulator,
  waitsForComputer,
} from "@t3tools/contracts/harnessTests";
import {
  isSignOffToken,
  LIVE_COMMANDS_LINE,
  ownerText,
  splitLiveCommands,
} from "@t3tools/shared/ownerText";
import { parseUrl } from "@t3tools/shared/url";
import type * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type M, msg, part, plural, select } from "gt-i18n";

import type { RelativeTimeSentence } from "../relativeTime.ts";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "../state/runtime.ts";
import { letsCommandsRun } from "./liveCommands.ts";
import type { TestAt } from "./tests.ts";

const isTestsError = Schema.is(HarnessTestsError);
const isDeviceGone = Schema.is(DeviceNotFoundError);
const isDeviceOperationError = Schema.is(DeviceOperationError);

/** `waits`: for the owner's answer. `tested`: the agent is at it. */
/**
 * `halted`: its live step came to a command nobody allowed, so part of it may have run. `broken`:
 * live, and its check failed. `waits`: for the owner's answer. `tested`: it goes on without the owner. `parked`: they said that it works, and it is not live yet.
 * `done`: live and checked, or stopped.
 */
export type TestGroup = "halted" | "broken" | "waits" | "tested" | "parked" | "done";
export type TestTone = "good" | "warning" | "now" | "bad" | "plain";

export interface TestWords {
  readonly text: string;
  readonly tone: TestTone;
}

export interface TestRowCard {
  readonly group: TestGroup;
  /** Null when a newer version wrote the test. */
  readonly title: string | null;
  /** Says that a newer version wrote it; only its ticket and `state` are shown then. */
  readonly newer: string | null;
  /** "6 of 6 passed", "Fixing, try 1 of 3", "Live, checked". */
  readonly state: TestWords;
  /** One block per check. */
  readonly bar: ReadonlyArray<HarnessTestCheckState>;
  /** "8 of 8 · 2 faults fixed", in place of the bar of a test that is done. */
  readonly tally: string | null;
  /** What failed on the live system, or why a yes put nothing live and what its chat does now. */
  readonly reason: TestWords | null;
  /** The one button of a row. It opens the test or its chat, answers nothing and never sounds so. */
  readonly verb: {
    readonly label: string;
    readonly kind: "main" | "second" | "plain";
    readonly opens: "test" | "chat";
  } | null;
}

/** Where the owner looks for themselves. */
export type TestOpen =
  | {
      readonly kind: "page";
      readonly label: string;
      readonly url: string;
      readonly account: string | null;
    }
  | {
      readonly kind: "simulator";
      readonly label: string;
      readonly simulator: HarnessTestSimulator;
    }
  | { readonly kind: "installer"; readonly file: string; readonly version: string | null }
  | { readonly kind: "none"; readonly reason: string };

export interface TestAnswer {
  /** What `harnessTests.answer` takes. */
  readonly label: string;
  /** What the button says. */
  readonly text: string;
  readonly main: boolean;
  /** It goes only with what the owner writes. */
  readonly needsText: boolean;
  /** It lets `commands` run, so it goes only once the owner has seen all of them. */
  readonly runsCommands: boolean;
}

export interface TestCard extends TestRowCard {
  readonly title: string;
  readonly headline: string;
  /** Under the headline, in order. `startedAt` reads as `startedAgo`, `saidAt` as a day and a time. */
  readonly about: ReadonlyArray<
    string | { readonly startedAt: string } | { readonly saidAt: string }
  >;
  /** "2 of 6 passed"; null without checks. */
  readonly passed: TestWords | null;
  /** The review by somebody who did not write the change. Null for a test from before there was one. */
  readonly security: {
    /** "Security: 2 found and fixed, nothing open". */
    readonly text: string;
    readonly tone: TestTone;
    /** What stands after it, less loud. */
    readonly quiet: string | null;
    /** What is still open; the list opens on a click. */
    readonly open: ReadonlyArray<{ readonly severity: string; readonly title: string }>;
  } | null;
  /** "1 fault fixed on the way". */
  readonly onTheWay: string | null;
  readonly pictures: ReadonlyArray<HarnessTestPicture>;
  /** The file of what the agent sees while it tests. */
  readonly latest: HarnessTestPicture["file"] | null;
  readonly noScreenReason: string | null;
  /** What the agent checks, only while it still does. */
  readonly checks: ReadonlyArray<Pick<HarnessTestCheck, "n" | "title" | "state" | "note">> | null;
  /** What the owner does, only once all is tested. */
  readonly check: {
    readonly minutes: string | null;
    readonly lines: ReadonlyArray<{
      readonly number: number;
      readonly do: string;
      readonly see: string;
    }>;
    readonly open: TestOpen | null;
  } | null;
  readonly remarks: ReadonlyArray<{
    readonly title: string;
    readonly texts: ReadonlyArray<string>;
  }>;
  /** The second question in its own words, besides its commands: what changes, how to undo it. */
  readonly asksBesides: string | null;
  /** What "Put it live" lets run on the live system, word for word. */
  readonly commands: ReadonlyArray<string>;
  /** The question's options, in its order. */
  readonly answers: ReadonlyArray<TestAnswer>;
  /** Why none of the answers puts it live; stands at the buttons. */
  readonly securityHold: TestWords | null;
  /** The computer that puts it live is off. */
  readonly away: { readonly title: string; readonly detail: string | null } | null;
  /** The owner's answer, kept until the checks of the pull request are through. */
  readonly held: { readonly title: string; readonly detail: string } | null;
  /** Why a kept answer was not carried out: the server's words. */
  readonly refused: string | null;
  /** The live step on the computer for live work, while it is not over. */
  readonly liveStep: {
    readonly title: string;
    readonly detail: string | null;
    readonly tone: TestTone;
    /**
     * `harnessTests.takeBack` still keeps from the live system what has not run: "Don't put it
     * live yet". One press does it at once; asking first, it would go live meanwhile.
     */
    readonly canTakeBack: boolean;
    /** The command nobody allowed, word for word, and the allowed ones that ran before it. */
    readonly stoppedAt?: { readonly command: string; readonly ran: ReadonlyArray<string> };
  } | null;
  /** Where the pictures of its check are: the test's record with this run, on that computer. */
  readonly livePictures:
    | (NonNullable<HarnessTestLiveStep["pictures"]> & {
        readonly title: string;
        /** While that computer can't be asked for them. */
        readonly elsewhere: string;
      })
    | null;
  readonly risky: string | null;
  /** On the first question of one with commands for the live system. A risky one says it in `risky`. */
  readonly asksAgain: string | null;
  /** On the second question of one with commands. */
  readonly runsOn: string | null;
  /** "Into main": the branch an OK puts it on, by the record and never in an agent's own words. */
  readonly into: string | null;
  readonly goesLive: string | null;
}

/** The script that records tests stops an agent after as many. */
const TRIES_MAX = 3;
const DONE_SHOWN_MS = 7 * 24 * 60 * 60_000;

const { goLive, notLiveYet, notRight, notYet, putLive, urgent, works } = HARNESS_TEST_ANSWERS;

export const isWorking = ({ state }: Pick<HarnessTestRow, "state">) =>
  state === "testing" || state === "fixing";

const passedOf = ({ checks }: Pick<HarnessTestBrief, "checks">) =>
  checks.filter(({ state }) => state === "passed").length;

/** The second question names commands for the live system: the owner's first OK waits for it. */
const asksCommands = (question: HarnessTestQuestion | null): boolean =>
  question?.kind === "go-live" && splitLiveCommands(question.text).commands.length > 0;

function groupOf(row: HarnessTestRow): TestGroup {
  const { liveStep, merged, question, record, state } = row;
  // Answered, and carried out by itself once the checks of its pull request are through.
  if (question?.held !== undefined) return "tested";
  if (question === null && liveStep?.state === "stopped") return "halted";
  // One that the owner parked is asked about again without waiting for them.
  if (
    question !== null &&
    (question.kind === "test-ok" || merged || record?.risky !== false || asksCommands(question))
  ) {
    return "waits";
  }
  if (endedOf(row) !== null) return "tested";
  // The owner left them: they run only after another question.
  if (row.commandsWait === true) return "parked";
  // Their yes was taken back before the chat wrote it down.
  if (row.parked === true && state === "ready" && liveStep === undefined) return "parked";
  switch (state) {
    case "live":
    case "stopped":
      return "done";
    case "liveBad":
      return "broken";
    case "accepted":
    case "liveOwed":
      switch (liveStep?.state) {
        case "waiting":
        case "running":
          return "tested";
        case "unknown":
          return "waits";
        default:
          return state === "liveOwed" ? "waits" : merged === true ? "tested" : "parked";
      }
    default:
      return "tested";
  }
}

/** The owner's yes ended without anything going live. A new question is what counts instead. */
const endedOf = ({ notLive, question }: HarnessTestRow) =>
  question === null ? (notLive ?? null) : null;

function reasonOf(row: HarnessTestRow): TestWords | null {
  const ended = endedOf(row);
  if (ended !== null) {
    // Nothing comes next while its chat has stopped.
    const text = [ended.text, ended.next].filter(Boolean).join(" ");
    return { text: ownerText(text), tone: "warning" };
  }
  const live = row.state === "liveBad" ? row.record?.live : null;
  if (live?.note == null) return null;
  const note = ownerText(live.note);
  // Which computer it was looked at from, unless the note says so.
  const text = live.from === null || note.includes(live.from) ? note : `${live.from}: ${note}`;
  return { text, tone: "bad" };
}

function passedWords(record: Pick<HarnessTestBrief, "checks">, resolve: M): TestWords | null {
  const count = record.checks.length;
  if (count === 0) return null;
  const passed = passedOf(record);
  return {
    text: resolve(msg`${{ passed }} of ${{ count }} passed`),
    tone: passed === count ? "good" : "warning",
  };
}

const triesOf = ({ checks }: Pick<HarnessTestBrief, "checks">): number | null => {
  const tries = checks.find(({ state }) => state === "fixing")?.tries;
  return tries === undefined ? null : Math.min(Math.max(tries, 1), TRIES_MAX);
};

/** What says more about an accepted test than that it is not live yet, or only partly checked. */
function liveStepWords(
  { commands, computer, state }: HarnessTestLiveStep,
  resolve: M,
): TestWords | null {
  switch (state) {
    case "waiting":
      return commands === true
        ? { text: resolve(msg`Merged, the commands wait`), tone: "warning" }
        : { text: resolve(msg`Waits for ${{ computer }}`), tone: "plain" };
    case "running":
      return { text: resolve(msg`Live step on ${{ computer }}`), tone: "now" };
    case "stopped":
      return { text: resolve(msg`Stopped: a command you didn't allow`), tone: "bad" };
    case "unknown":
      return { text: resolve(msg`Not known if it is live`), tone: "bad" };
    case "done":
      return null;
  }
}

function stateWords(row: HarnessTestRow, resolve: M): TestWords {
  const { liveStep, merged, question, record, state } = row;
  if (endedOf(row) !== null) return { text: resolve(msg`Did not go live`), tone: "warning" };
  if (question?.held !== undefined) {
    return { text: resolve(msg`Waits for checks`), tone: "plain" };
  }
  const checks = record?.checks ?? [];
  const count = checks.length;
  switch (state) {
    case "testing": {
      const marked = checks.findIndex((check) => check.state === "testing");
      const now = marked === -1 ? passedOf({ checks }) + 1 : marked + 1;
      if (count > 0 && now > count) return passedWords({ checks }, resolve)!;
      return {
        text:
          count === 0
            ? resolve(msg({ context: "state of a test" })`Testing`)
            : resolve(msg`Testing ${{ now }} of ${{ count }}`),
        tone: "now",
      };
    }
    case "fixing": {
      const tries = triesOf({ checks });
      return {
        text:
          tries === null
            ? resolve(msg({ context: "state of a test" })`Fixing`)
            : resolve(msg`Fixing, try ${{ tries }} of ${{ most: TRIES_MAX }}`),
        tone: "warning",
      };
    }
    case "ready":
      return (
        // Its record says "accepted" only once its chat wrote it.
        (question === null && liveStep !== undefined ? liveStepWords(liveStep, resolve) : null) ??
        (question === null && row.parked === true
          ? ({ text: resolve(msg`Not live yet`), tone: "plain" } as const)
          : null) ??
        passedWords({ checks }, resolve) ?? { text: resolve(msg`Tested`), tone: "good" }
      );
    case "accepted":
      return (
        (liveStep === undefined ? null : liveStepWords(liveStep, resolve)) ??
        (merged !== true
          ? { text: resolve(msg`Not live yet`), tone: "plain" }
          : row.commandsWait === true || asksCommands(question)
            ? { text: resolve(msg`Merged, the commands wait`), tone: "warning" }
            : { text: resolve(msg`Merged, no live check yet`), tone: "plain" })
      );
    case "notRight":
      return { text: resolve(msg`Not right`), tone: "warning" };
    case "live":
      return { text: resolve(msg`Live, checked`), tone: "good" };
    case "liveOwed":
      return (
        // Merged alone is not live: what the commands do is still missing.
        (liveStep?.state === "stopped" || liveStep?.commands === true
          ? liveStepWords(liveStep, resolve)
          : null) ?? { text: resolve(msg`Live, partly checked`), tone: "warning" }
      );
    case "liveBad":
      return { text: resolve(msg`Live, a check failed`), tone: "bad" };
    case "stopped":
      return { text: resolve(msg({ context: "state of a test" })`Stopped`), tone: "plain" };
    case null:
      return { text: resolve(msg({ context: "state of a test" })`Not known`), tone: "plain" };
  }
}

function verbOf(row: HarnessTestRow, group: TestGroup, resolve: M): TestRowCard["verb"] {
  const { question, record, state } = row;
  const open = resolve(msg({ context: "verb, opens a test" })`Open`);
  if (question?.held !== undefined) return { label: open, kind: "plain", opens: "test" };
  if (question?.kind === "go-live") {
    const kind = group === "waits" ? "main" : "second";
    const label = resolve(msg({ context: "verb, opens the second question" })`Look`);
    return { label, kind, opens: "test" };
  }
  if (question !== null) {
    return {
      label: resolve(msg({ context: "verb, opens a finished test" })`Check it`),
      kind: "main",
      opens: "test",
    };
  }
  if (record === null) return null;
  // Nothing is asked about the test itself: what is left stands in its chat.
  const inChat = resolve(msg`Open chat`);
  if (endedOf(row) !== null) return { label: inChat, kind: "plain", opens: "chat" };
  // What is left to say is on its page.
  if (group === "halted" || row.commandsWait === true) {
    const label = resolve(msg({ context: "verb, opens the second question" })`Look`);
    return { label, kind: group === "halted" ? "main" : "second", opens: "test" };
  }
  if (group === "waits" || group === "broken") {
    return { label: inChat, kind: "main", opens: "chat" };
  }
  if (isWorking(row) || state === "notRight") {
    const label = resolve(msg({ context: "verb, follows a test" })`Watch`);
    return { label, kind: "plain", opens: "test" };
  }
  return { label: record.screen ? resolve(msg`Pictures`) : open, kind: "plain", opens: "test" };
}

/** A test in the list of all tests. */
export function testRow(row: HarnessTestRow, resolve: M): TestRowCard {
  const { record } = row;
  const group = groupOf(row);
  const count = record?.checks.length ?? 0;
  const faults = record?.faultsFixed ?? 0;
  return {
    group,
    title: record === null ? null : ownerText(record.title),
    newer: record === null ? resolve(msg`This test was written by a newer version`) : null,
    state: stateWords(row, resolve),
    bar: record === null ? [] : record.checks.map(({ state }) => state),
    tally:
      record === null || count === 0
        ? null
        : [
            resolve(msg`${{ passed: passedOf(record) }} of ${{ count }}`),
            faults > 0
              ? resolve(
                  msg`${plural({ count: faults }, { one: part`${{ count: faults }} fault fixed`, other: part`${{ count: faults }} faults fixed` })}`,
                )
              : null,
          ]
            .filter(Boolean)
            .join(" · "),
    reason: reasonOf(row),
    verb: verbOf(row, group, resolve),
  };
}

const aboutMinutes = (minutes: number, resolve: M) =>
  resolve(
    msg`${plural({ count: minutes }, { one: part`about ${{ count: minutes }} minute`, other: part`about ${{ count: minutes }} minutes` })}`,
  );

export const startedAgo: RelativeTimeSentence = ({ unit, count }) =>
  msg`started ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }} min ago`,
      hours: part`${{ count }} h ago`,
      other: part`${{ count }} d ago`,
    },
  )}`;

function headlineOf(test: HarnessTest, state: string, resolve: M): string {
  if (test.question?.held !== undefined) return state;
  if (test.question?.kind === "test-ok") return resolve(msg`Tested, ready for your check`);
  if (endedOf(test) !== null) return resolve(msg`It did not go live`);
  const isSecond = test.record?.risky === true || asksCommands(test.question);
  if (test.question !== null && isSecond && test.merged !== true) {
    return resolve(msg`Put it live now?`);
  }
  switch (test.state) {
    case "testing":
      return resolve(msg`I am testing it`);
    case "fixing":
      return resolve(msg`I found a fault and am fixing it`);
    case "ready":
      return test.answered === undefined || test.parked === true
        ? test.liveStep === undefined && test.parked !== true
          ? resolve(msg`Tested`)
          : state
        : resolve(msg`You said: ${{ answer: answerText(test.answered.label, resolve) }}`);
    case "notRight":
      return resolve(msg`You said it is not right`);
    default:
      return state;
  }
}

function aboutOf(test: HarnessTest, record: HarnessTestRecord, resolve: M): TestCard["about"] {
  if (isWorking(test)) {
    const tries = test.state === "fixing" ? triesOf(record) : null;
    return [
      ...(tries === null ? [] : [resolve(msg`Try ${{ tries }} of ${{ most: TRIES_MAX }}`)]),
      { startedAt: record.startedAt },
    ];
  }
  const { faultsFixed: count } = record;
  const saidAt =
    test.state === "ready" &&
    test.parked !== true &&
    test.question === null &&
    test.answered !== undefined
      ? [{ saidAt: test.answered.at }]
      : [];
  return count === 0
    ? saidAt
    : [
        ...saidAt,
        resolve(
          msg`${plural({ count }, { one: part`${{ count }} fault found and fixed on the way`, other: part`${{ count }} faults found and fixed on the way` })}`,
        ),
      ];
}

/** The picture of the check it is at, else the last one it took. */
function latestOf({ checks, pictures }: HarnessTestRecord): HarnessTestPicture["file"] | null {
  const at = checks.find(({ state }) => state === "fixing" || state === "testing");
  const done = checks.findLast(({ picture, state }) => state === "passed" && picture !== null);
  return at?.picture ?? done?.picture ?? pictures.at(-1)?.file ?? null;
}

function openOf(record: HarnessTestRecord, resolve: M): TestOpen | null {
  const { address, installer, noAddressReason, simulator } = record;
  if (address !== null) {
    const { account, url } = address;
    const page = parseUrl(url);
    // An agent wrote it: only a page may open.
    if (page === null || !/^https?:$/u.test(page.protocol)) {
      return { kind: "none", reason: ownerText(url) };
    }
    return {
      kind: "page",
      label: resolve(msg`Open test page · ${{ host: page.host }}`),
      url,
      account: account === null ? null : resolve(msg`Sign in as ${{ account }}`),
    };
  }
  if (simulator !== null) {
    return { kind: "simulator", label: resolve(msg`Open simulator`), simulator };
  }
  if (installer !== null) return { kind: "installer", ...installer };
  return noAddressReason === null ? null : { kind: "none", reason: ownerText(noAddressReason) };
}

const waitsToGoLive = ({ question, state }: HarnessTest) => question !== null || state === "ready";

/** As the server has it: a clear one counts only for the tested commit. */
const isOfAnother = ({ commit, security }: HarnessTestRecord): boolean =>
  security?.state === "clear" && security.commit !== undefined && security.commit !== commit;

function securityOf(
  test: HarnessTest,
  record: HarnessTestRecord,
  resolve: M,
): TestCard["security"] {
  const { security } = record;
  const ofAnother = isOfAnother(record);
  if (security === null || security.state === "notRun" || ofAnother) {
    // A test from before there was a review has none to miss.
    return security === null && !waitsToGoLive(test)
      ? null
      : {
          text: resolve(msg`Security: not finished yet`),
          tone: "warning",
          quiet: security?.note && !ofAnother ? ownerText(security.note) : null,
          open: [],
        };
  }
  const { by, fixed, found, known, note } = security;
  const isOpen = security.state === "open";
  const count = security.open.length;
  const outcome = isOpen
    ? count === 0
      ? resolve(msg`Security: a serious finding is open`)
      : resolve(
          msg`${plural({ count }, { one: part`Security: ${{ count }} serious finding open`, other: part`Security: ${{ count }} serious findings open` })}`,
        )
    : found === 0
      ? resolve(msg`Security: nothing open`)
      : found === fixed
        ? resolve(
            msg`${plural({ count: found }, { one: part`Security: ${{ count: found }} found and fixed, nothing open`, other: part`Security: ${{ count: found }} found and fixed, nothing open` })}`,
          )
        : resolve(msg`Security: ${{ found }} found, ${{ fixed }} fixed, nothing open`);
  const quiet = [
    // Of an open one only its severity and title are told.
    isOpen || note === null ? "" : ownerText(note),
    known > 0
      ? resolve(
          msg`${plural({ count: known }, { one: part`${{ count: known }} older gap in a package`, other: part`${{ count: known }} older gaps in packages` })}`,
        )
      : "",
  ].filter((part) => part !== "");
  return {
    text: by === "claude" ? `${outcome} · ${resolve(msg`checked by Claude`)}` : outcome,
    tone: isOpen ? "bad" : "plain",
    quiet: quiet.length === 0 ? null : quiet.join(" · "),
    open: security.open.map(({ severity, title }) => ({
      severity: ownerText(severity),
      title: ownerText(title),
    })),
  };
}

function remarksOf(record: HarnessTestRecord, resolve: M): TestCard["remarks"] {
  const { live } = record;
  return [
    {
      title:
        live?.from == null
          ? resolve(msg`Checked live`)
          : resolve(msg`Checked live from ${{ computer: live.from }}`),
      // Of a bad one it stands on top, in red.
      texts: live?.note == null || live.state === "bad" ? [] : [live.note],
    },
    { title: resolve(msg`Still to check live`), texts: live?.owed ?? [] },
    { title: resolve(msg`I decided`), texts: record.decided },
    { title: resolve(msg`Not tested`), texts: record.notTested },
    { title: resolve(msg`Review remarks I did not follow`), texts: record.rejected },
  ]
    .filter(({ texts }) => texts.length > 0)
    .map(({ title, texts }) => ({ title, texts: texts.map(ownerText) }));
}

function answerText(label: string, resolve: M): string {
  const computer = waitsForComputer(label);
  if (computer !== null) return resolve(msg`Works, live when ${{ computer }} is on`);
  switch (label) {
    case putLive:
      return resolve(msg`Works, put it live`);
    case works:
      return resolve(msg({ context: "answer: the tested change works" })`Works`);
    case notLiveYet:
      return resolve(msg`Works, not live yet`);
    case urgent:
      return resolve(msg`Urgent, live now`);
    case notRight:
      return resolve(msg`Not right`);
    case goLive:
      return resolve(msg`Put it live`);
    case notYet:
      return resolve(msg`Not yet`);
    default:
      return label;
  }
}

/** The answer an owner who found nothing wrong gives. */
const isMain = (label: string) =>
  label === putLive || label === works || label === goLive || waitsForComputer(label) !== null;

function answersOf(
  { held, kind, noLive, options: offered, text }: HarnessTestQuestion,
  resolve: M,
): ReadonlyArray<TestAnswer> {
  const hasCommands = kind === "go-live" && splitLiveCommands(text).commands.length > 0;
  // Commands that can't stand in their box are not seen whole, so nothing here lets them run.
  const isLost = !hasCommands && text.includes(LIVE_COMMANDS_LINE);
  // What they said stands above the buttons; those are for another answer.
  const options = offered.filter((one) => one !== held?.label && !(isLost && letsCommandsRun(one)));
  const main =
    kind === "go-live"
      ? goLive
      : (options.find(isMain) ?? (noLive === undefined ? undefined : notLiveYet));
  return options.map((label) => ({
    label,
    text: answerText(label, resolve),
    main: label === main,
    needsText: label === notRight,
    runsCommands: hasCommands && letsCommandsRun(label),
  }));
}

const ASKS_IT = /^(?:[A-Z][A-Z0-9]*-\d+: )?put it live now\?\s*/iu;

/** The chat shows the pull request beside the card. Any other address can be about going live. */
const PULL_REQUEST_LINK = /\s*https?:\/\/\S+\/(?:pull|pull-requests|merge_requests)\/\d+\/?$/u;

/** The second question without what the card says already: its title, how it goes live, its link. */
function asksOf(
  question: HarnessTestQuestion | null,
  goesLive: string | null,
): Pick<TestCard, "asksBesides" | "commands"> {
  if (question?.kind !== "go-live") return { asksBesides: null, commands: [] };
  const { besides, commands } = splitLiveCommands(question.text);
  const lines = besides.split(/\r?\n/u).flatMap((line) => {
    const left = line
      .replace(ASKS_IT, "")
      .replace(goesLive ?? "", "")
      .trim()
      .replace(PULL_REQUEST_LINK, "");
    return left === "" || isSignOffToken(left) ? [] : [left];
  });
  return { asksBesides: lines.length === 0 ? null : ownerText(lines.join("\n")), commands };
}

/** What it means for the answers that the computer for live work is off. */
function awayOf(
  { away, options }: HarnessTestQuestion,
  { computer: tester }: HarnessTestRecord,
  resolve: M,
): TestCard["away"] {
  if (away === undefined) return null;
  const { computer } = away;
  const title = resolve(msg`Your ${{ computer }} is off`);
  const only = away.onlyThere
    ? resolve(msg`Only your ${{ computer }} can reach the live server.`)
    : null;
  const waits = options.some((label) => waitsForComputer(label) !== null);
  const hasAny = (...labels: ReadonlyArray<string>) =>
    labels.some((label) => options.includes(label));
  const detail = () => {
    if (options.includes(urgent)) {
      return tester === null
        ? resolve(msg`Urgent: ${{ computer }} checks the rest later.`)
        : resolve(msg`Urgent: ${{ tester }} puts it live, ${{ computer }} checks the rest later.`);
    }
    if (only !== null) return waits || hasAny(goLive, putLive, notYet) ? only : null;
    if (hasAny(goLive, putLive)) {
      return tester === null
        ? resolve(msg`It checks the rest later.`)
        : resolve(msg`${{ tester }} puts it live, ${{ computer }} checks the rest later.`);
    }
    // What the answers themselves say, or what only the second question decides.
    return null;
  };
  // "Goes live when Mac B is on" stands at the button.
  if (options.includes(goLive) && away.waits === true) return null;
  const words = detail();
  return words === null && !waits ? null : { title, detail: words };
}

/** How the live step on another computer stands; how it ended says the record. */
export function liveStepOf(
  { liveStep, state }: Pick<HarnessTestRow, "liveStep" | "state">,
  resolve: M,
): TestCard["liveStep"] {
  if (liveStep === undefined) return null;
  const { computer } = liveStep;
  const isRest = state === "liveOwed";
  switch (liveStep.state) {
    case "waiting":
      return {
        title: resolve(msg`Waits for your ${{ computer }}`),
        detail: liveStep.on === true ? null : resolve(msg`Goes on once it is on.`),
        tone: "warning",
        canTakeBack: liveStep.canTakeBack === true || liveStep.canStopCommands === true,
      };
    case "running":
      return {
        title: isRest
          ? resolve(msg`${{ computer }} does the rest`)
          : resolve(msg`${{ computer }} puts it live and checks it`),
        detail: liveStep.on === false ? resolve(msg`Not connected`) : null,
        tone: "now",
        canTakeBack: false,
      };
    case "stopped":
      return {
        // Its command stands below, and an older computer did not tell which it was.
        title: resolve(msg`Stopped: a command you didn't allow`),
        detail: resolve(msg`On ${{ computer }}`),
        tone: "bad",
        canTakeBack: liveStep.canStopCommands === true,
        ...(liveStep.stoppedAt === undefined ? {} : { stoppedAt: liveStep.stoppedAt }),
      };
    case "unknown":
      return {
        title: resolve(msg`Not known whether it ran on ${{ computer }}`),
        detail: resolve(msg`It went silent. The chat asks you.`),
        tone: "bad",
        canTakeBack: false,
      };
    case "done":
      return null;
  }
}

function livePicturesOf({ liveStep }: HarnessTest, resolve: M): TestCard["livePictures"] {
  if (liveStep?.pictures === undefined) return null;
  const { computer, pictures } = liveStep;
  return {
    ...pictures,
    title: resolve(msg`Live, seen from ${{ computer }}`),
    elsewhere: resolve(msg`The pictures are on ${{ computer }}.`),
  };
}

function riskyWords(record: HarnessTestRecord, resolve: M): string {
  const reasons = record.riskReasons.map(ownerText).join(", ");
  return reasons === ""
    ? resolve(msg`Risky. You are asked once more before it goes live.`)
    : resolve(msg`Risky: ${{ reasons }}. You are asked once more before it goes live.`);
}

/** Nothing happens but the merge, which the answer itself says. */
const onlyMerges = ({ question, record }: HarnessTest) =>
  record?.risky === false &&
  question?.second === undefined &&
  !asksCommands(question) &&
  /^(?:the merge puts it live|merges (?:the )?pull request(?: \d+)?)\.?$/iu.test(
    record.goesLive?.trim() ?? "",
  );

const readable = (picture: HarnessTestPicture): HarnessTestPicture => ({
  ...picture,
  caption: ownerText(picture.caption),
});

/** The pictures of a live check's own record. Its chat may have left them with the checks alone. */
export function liveCheckPictures({ record }: HarnessTest): ReadonlyArray<HarnessTestPicture> {
  const pictures = new Map(record?.pictures.map((picture) => [picture.file, picture]));
  for (const { picture: file, title } of record?.checks ?? []) {
    if (file !== null && !pictures.has(file)) {
      pictures.set(file, { file, caption: title, pair: null, side: null });
    }
  }
  return [...pictures.values()].map(readable);
}

/**
 * A test on its own page or in its chat. `test.question` must be the one about this very record
 * (`questionOnScreen`). Null when a newer version wrote it: `testRow` has all there is to show.
 */
export function testCard(test: HarnessTest, resolve: M): TestCard | null {
  const { question, record } = test;
  if (record === null) return null;
  const row = testRow(test, resolve);
  const working = isWorking(test);
  const passed = passedWords(record, resolve);
  const count = record.faultsFixed;
  // Once the owner has answered there is nothing left to check, and the address closes.
  const asking =
    test.merged !== true &&
    (record.risky || !asksCommands(question)) &&
    endedOf(test) === null &&
    ((question !== null && row.group === "waits") || test.state === "ready");
  const open = asking ? openOf(record, resolve) : null;
  const answers = question === null ? [] : answersOf(question, resolve);
  /** Stands in place of the record's own words. */
  const goesLiveLater =
    question?.away?.waits === true && answers.some(({ label }) => label === goLive);
  return {
    ...row,
    title: ownerText(record.title),
    headline: headlineOf(test, row.state.text, resolve),
    about: aboutOf(test, record, resolve),
    passed: passed !== null && working ? { ...passed, tone: "plain" } : passed,
    security: working ? null : securityOf(test, record, resolve),
    onTheWay:
      count > 0
        ? resolve(
            msg`${plural({ count }, { one: part`${{ count }} fault fixed on the way`, other: part`${{ count }} faults fixed on the way` })}`,
          )
        : null,
    pictures: record.pictures.map(readable),
    latest: working ? latestOf(record) : null,
    noScreenReason: record.noScreenReason === null ? null : ownerText(record.noScreenReason),
    checks: working
      ? record.checks.map(({ n, note, state, title }) => ({
          n,
          title: ownerText(title),
          state,
          note: note === null || note === "" ? null : ownerText(note),
        }))
      : null,
    check:
      !asking || (record.ask.length === 0 && open === null)
        ? null
        : {
            minutes: record.minutes === null ? null : aboutMinutes(record.minutes, resolve),
            lines: record.ask.map((line, place) => ({
              number: place + 1,
              do: ownerText(line.do),
              see: ownerText(line.see),
            })),
            open,
          },
    remarks: remarksOf(record, resolve),
    // Its own words are left out of the question only where the card has them.
    ...asksOf(question, goesLiveLater || test.merged === true ? null : record.goesLive),
    answers,
    // The server alone knows it: also what the owner put aside, and what it was compared with.
    securityHold:
      question?.noLive === undefined
        ? null
        : {
            text: ownerText(question.noLive),
            tone: record.security?.state === "open" ? "bad" : "warning",
          },
    away: question === null ? null : awayOf(question, record, resolve),
    held:
      question?.held === undefined
        ? null
        : {
            title: resolve(msg`You said: ${{ answer: answerText(question.held.label, resolve) }}`),
            detail: resolve(msg`Goes live by itself once the checks are green.`),
          },
    refused: question?.refused ?? null,
    liveStep: liveStepOf(test, resolve),
    livePictures: livePicturesOf(test, resolve),
    risky: question?.kind === "test-ok" && record.risky ? riskyWords(record, resolve) : null,
    asksAgain:
      question?.second === "commands" &&
      answers.some(({ label }) => label === putLive || label === works || label === urgent)
        ? resolve(msg`You are asked once more, with the commands.`)
        : null,
    runsOn:
      question?.runsOn === undefined ||
      (question.away?.waits === true && question.away.computer === question.runsOn)
        ? null
        : resolve(msg`The commands run on ${{ computer: question.runsOn }}.`),
    into:
      question === null || test.merged === true || record.base === null
        ? null
        : resolve(msg`Into ${{ base: record.base }}`),
    goesLive:
      goesLiveLater && question?.away !== undefined
        ? resolve(msg`Goes live when ${{ computer: question.away.computer }} is on`)
        : question === null || test.merged === true || record.goesLive === null || onlyMerges(test)
          ? null
          : ownerText(record.goesLive),
  };
}

export interface TestBand {
  readonly group: TestGroup;
  readonly title: string;
  readonly note: string | null;
  readonly tone: TestTone;
  readonly rows: ReadonlyArray<{ readonly at: TestAt; readonly card: TestRowCard }>;
}

/** All tests by who has to do something, each band in the order it was given; none is empty. */
export function testBands(
  tests: ReadonlyArray<TestAt>,
  nowMs: number,
  resolve: M,
): ReadonlyArray<TestBand> {
  const rows = tests
    .map((at) => ({ at, card: testRow(at.test, resolve) }))
    .filter(
      ({ at: { test }, card }) =>
        card.group !== "done" ||
        test.question !== null ||
        nowMs - Date.parse(test.updatedAt) <= DONE_SHOWN_MS,
    );
  const band = (
    group: TestGroup,
    title: string,
    tone: TestTone,
    note: string | null = null,
  ): TestBand => ({
    group,
    title,
    note,
    tone,
    rows: rows.filter(({ card }) => card.group === group),
  });
  return [
    band("halted", resolve(msg`Stopped: a command you didn't allow`), "bad"),
    band("broken", resolve(msg`Live, a check failed`), "bad"),
    band("waits", resolve(msg`Waits on you`), "warning"),
    band("tested", resolve(msg`In progress`), "now"),
    band("parked", resolve(msg`Not live yet`), "plain"),
    band(
      "done",
      resolve(msg({ context: "state of a finished ticket" })`Done`),
      "good",
      resolve(msg`last 7 days`),
    ),
  ].filter((candidate) => candidate.rows.length > 0);
}

/** The heading over the list says what its only band is, so the band needs no title of its own. */
export const isBandInHeading = (bands: ReadonlyArray<TestBand>): boolean =>
  bands.length === 1 && ["halted", "broken", "waits"].includes(bands[0]!.group);

/**
 * What is said over the list. `known`: every computer has told its tests over the connection it
 * has now; without that, none waiting is not known.
 */
export function testsHeading(bands: ReadonlyArray<TestBand>, known: boolean, resolve: M): string {
  const countOf = (group: TestGroup) =>
    bands.find((band) => band.group === group)?.rows.length ?? 0;
  const halted = countOf("halted");
  if (halted > 0) {
    return resolve(
      msg`${plural({ count: halted }, { one: part`${{ count: halted }} ticket stopped on the way live`, other: part`${{ count: halted }} tickets stopped on the way live` })}`,
    );
  }
  const broken = countOf("broken");
  if (broken > 0) {
    return resolve(
      msg`${plural({ count: broken }, { one: part`${{ count: broken }} live check failed`, other: part`${{ count: broken }} live checks failed` })}`,
    );
  }
  const count = countOf("waits");
  if (count > 0) {
    return resolve(
      msg`${plural({ count }, { one: part`${{ count }} ticket waits on you`, other: part`${{ count }} tickets wait on you` })}`,
    );
  }
  return known
    ? resolve(msg`Nothing waits on you`)
    : resolve(msg`Not every computer said what it tests`);
}

/** Once a yes that waited for checks was taken back. `said` is what the server has to say to it. */
export const takenBackWords = (said: string | null, resolve: M) => ({
  title: resolve(msg`Your yes is taken back`),
  detail: said === null ? null : ownerText(said),
});

/**
 * The question is over, or an answer is on its way: another window or device was first. Its row
 * says so by itself, and nothing went wrong here. Until then the question may still be open.
 */
export const wasAnsweredElsewhere = (result: { readonly cause: Cause.Cause<unknown> }): boolean => {
  const error = squashAtomCommandFailure(result);
  return isTestsError(error) && error.reason === "closed";
};

/** The refusal that ends once the computer for live work takes this one's tickets, in its server's words. */
export const isAboutLiveList = (refusal: string | null): boolean =>
  refusal?.includes("may not put this computer's work live yet") === true;

/** Why an answer did not count. The question stays open, so the buttons do too. */
export function refusedAnswer(
  result: { readonly cause: Cause.Cause<unknown> },
  resolve: M,
): string {
  const failure = AsyncResult.failure(result.cause);
  return isAtomCommandOutcomeUnknown(failure)
    ? resolve(msg`The connection was lost before the reply. Answer again, it counts only once.`)
    : ownerText(atomCommandFailureMessage(failure, resolve));
}

/** Why the simulator a test ran in, or its app, did not open. */
export function simulatorFailure(
  step: "device" | "app",
  result: { readonly cause: Cause.Cause<unknown> },
  { device, name }: HarnessTestSimulator,
  resolve: M,
): string {
  const error = squashAtomCommandFailure(result);
  if (isDeviceGone(error)) {
    return resolve(msg`The simulator ${{ name }} is no longer there.`);
  }
  if (step === "app" && isDeviceOperationError(error)) {
    return resolve(msg`The app did not start. Open it on ${{ name }}.`);
  }
  // A boot failure goes on with the host's whole output.
  const [reason = ""] = atomCommandFailureMessage(result, resolve).split("\n");
  return reason.replaceAll(`Device ${device}`, name).replaceAll(device, name);
}
