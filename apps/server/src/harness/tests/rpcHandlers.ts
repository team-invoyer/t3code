import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { HarnessNextSteps } from "@t3tools/contracts/harnessSessions";
import {
  HARNESS_TESTS_WS_METHODS as M,
  type HarnessTest,
  type HarnessTestBrief,
  type HarnessTestChanges,
  type HarnessTestQuestion,
  HarnessTestRow,
  HarnessTestsError,
  HarnessTestsRpcs,
} from "@t3tools/contracts/harnessTests";
import { splitLiveCommands } from "@t3tools/shared/ownerText";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";

import type { PullRequestSyncReactor } from "../../orchestration-v2/PullRequestSyncReactor.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import type { PullRequestService } from "../../pullRequest/PullRequestService.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import type { BaseChanges } from "../tickets/BaseChanges.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import { type TicketReading, TicketService } from "../tickets/TicketService.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import type { HarnessEngine } from "../units/HarnessEngine.ts";
import { answerTest } from "./answerTest.ts";
import { goesInto } from "./goesInto.ts";
import { type HeldAnswer, HeldAnswers, heldShown } from "./HeldAnswers.ts";
import { takeBack } from "./liveStep.ts";
import {
  isLiveChecked,
  type LiveStep,
  liveCheckOf,
  LiveSteps,
  liveStepShown,
  onlyMerged,
} from "./LiveSteps.ts";
import { awayFor, hasCommands, leadsLive, type LiveComputer, offered, runsOn } from "./liveWay.ts";
import { commandsHere } from "./ownCommands.ts";
import { holdInShort, securityHold } from "./securityHold.ts";
import {
  acceptedWith,
  answeredTestQuestions,
  asksAbout,
  endedNotLive,
  isNotRight,
  lastSaid,
  openTestQuestions,
  ownersWord,
  type TestQuestion,
  waitsForOwner,
} from "./testQuestions.ts";
import { type StoredTest, TestStore } from "./TestStore.ts";

/** What the rows need beside the tests: the open questions, and the computer for live work. */
interface Around {
  readonly open: ReadonlyArray<TestQuestion>;
  /** Read only when a test could need them. */
  readonly answered: ReadonlyArray<TestQuestion>;
  readonly computer: LiveComputer | null;
  /** The name of this one. */
  readonly own: string;
  readonly alive: (step: LiveStep) => boolean | undefined;
  readonly steps: ReadonlyArray<LiveStep>;
  /** What the owner answered to the first question, for each open second one. */
  readonly accepted: ReadonlyMap<string, string | null>;
  readonly held: ReadonlyMap<string, HeldAnswer>;
  /** The tickets whose tested pull request is merged. */
  readonly merged: ReadonlySet<string>;
  /** The tickets whose own chat has commands left, and whether it still may run them. */
  readonly commands: ReadonlyMap<string, "run" | "wait">;
  /** By request: why no answer to it can put anything live, such as its security review. */
  readonly holds: ReadonlyMap<string, string>;
  /** The tickets whose chat stopped: it does nothing by itself about an OK that put nothing live. */
  readonly stopped: ReadonlySet<string>;
}

const allOpenAbout = ({ ticket, record }: StoredTest, open: ReadonlyArray<TestQuestion>) =>
  record === null
    ? []
    : open.filter(({ asked, token }) => asked.ticketCode === ticket && asksAbout(token, record));
const openAbout = (test: StoredTest, open: ReadonlyArray<TestQuestion>) =>
  allOpenAbout(test, open)[0];

const questionFor = (
  test: StoredTest,
  { open, computer, own, accepted, held, holds }: Around,
): HarnessTestQuestion | null => {
  const { ticket, record } = test;
  const found = openAbout(test, open);
  if (found === undefined || record === null) return null;
  const { asked, question, token } = found;
  const about = {
    kind: token.kind,
    options: question.options,
    commands: splitLiveCommands(question.question).commands,
    accepted: accepted.get(ticket) ?? null,
  };
  const away = awayFor(about, record, computer);
  const noLive = holds.get(asked.requestId);
  return {
    kind: token.kind,
    threadId: asked.threadId,
    requestId: asked.requestId,
    askedAt: asked.askedAt,
    text: question.question,
    options: offered(about, record, computer).filter(
      (label) => noLive === undefined || !leadsLive(about, label, record, computer),
    ),
    ...(noLive === undefined ? {} : { noLive }),
    ...(away === undefined ? {} : { away }),
    ...(token.kind === "go-live"
      ? about.commands.length > 0
        ? { runsOn: runsOn(about, record, computer, own) }
        : {}
      : record.risky
        ? { second: "risky" }
        : hasCommands(about, record)
          ? { second: "commands" }
          : {}),
    ...heldShown(held.get(asked.requestId)),
  };
};

const shippedInShort = ({ stage, stageLabel }: TicketReading) =>
  `The ticket is at ${stage}${stageLabel === null ? "" : ` ${stageLabel}`}`;

const LIVE_STATES = { good: "live", owed: "liveOwed", bad: "liveBad" } as const;

const shown = (test: StoredTest, around: Around): HarnessTest => {
  const { ticket, run, updatedAt, revision, record } = test;
  const step = around.steps.find((entry) => entry.ticket === ticket && entry.run === run);
  const liveStep = liveStepShown(step, record, around.alive);
  const question = questionFor(test, around);
  const isAsked = around.open.some(({ asked }) => asked.ticketCode === ticket);
  const isMerged = around.merged.has(ticket);
  const notLive = isAsked || isMerged ? null : endedNotLive(around.answered, test);
  const answered = isAsked ? null : lastSaid(around.answered, test, around.steps);
  const said = answered === null ? {} : { answered };
  const commands = around.commands.get(ticket);
  if (commands !== undefined || onlyMerged(step, record?.live ?? null)) {
    return {
      ticket,
      run,
      state: "accepted",
      updatedAt,
      revision,
      question,
      merged: true,
      ...(commands === "run"
        ? {}
        : commands === "wait" || liveStep === undefined
          ? { commandsWait: true }
          : { liveStep }),
      ...said,
      record: record === null ? null : { ...record, live: null },
    };
  }
  const live = liveCheckOf(step, record?.live ?? null);
  const word =
    isAsked || record === null || isLiveChecked(live)
      ? null
      : ownersWord(around.answered, ticket, record, around.steps);
  // The other computer's word counts at once: the chat writes it down only in its next turn.
  const isAhead = record !== null && live !== null && live !== record.live;
  const notRight = !isAsked && isNotRight(around.answered, test);
  return {
    ticket,
    run,
    state: isAhead ? LIVE_STATES[live.state] : notRight ? "notRight" : test.state,
    updatedAt,
    revision,
    question,
    ...(isMerged && waitsForOwner(test) ? { merged: true } : {}),
    ...(notLive === null
      ? {}
      : { notLive: around.stopped.has(ticket) ? { ...notLive, next: "" } : notLive }),
    ...(word === "parked" ? { parked: true } : {}),
    ...(liveStep === undefined ? {} : { liveStep }),
    ...said,
    record: isAhead ? { ...record, live } : record,
  };
};

const row = (test: StoredTest, around: Around): HarnessTestRow => {
  const { record, ...standing } = shown(test, around);
  if (record === null) return { ...standing, record };
  const brief: HarnessTestBrief = {
    title: record.title,
    computer: record.computer,
    startedAt: record.startedAt,
    readyAt: record.readyAt,
    screen: record.screen,
    risky: record.risky,
    faultsFixed: record.faultsFixed,
    minutes: record.minutes,
    live: record.live,
    checks: record.checks.map(({ state, tries }) => ({ state, tries })),
  };
  return { ...standing, record: brief };
};

const sameRow = Schema.toEquivalence(HarnessTestRow);

/** What a subscriber that has `before` needs to know `after`; null when that is nothing. */
function rowChanges(
  before: ReadonlyMap<string, HarnessTestRow> | null,
  after: ReadonlyMap<string, HarnessTestRow>,
): HarnessTestChanges | null {
  if (before === null) return { reset: true, tests: [...after.values()], gone: [] };
  const tests = [...after.values()].filter((next) => {
    const old = before.get(next.ticket);
    return old === undefined || !sameRow(old, next);
  });
  const gone = [...before.keys()].filter((ticket) => !after.has(ticket));
  return tests.length === 0 && gone.length === 0 ? null : { reset: false, tests, gone };
}

/**
 * Says when a question about a test was asked, answered or taken back, and when a chat stops or goes
 * on after an OK that put nothing live.
 */
const askedChanges = (changes: Stream.Stream<HarnessNextSteps>) =>
  changes.pipe(
    Stream.mapAccum(
      () => new Map<string, string>(),
      (open, { reset, steps, gone }) => {
        const next = new Map(reset ? [] : open);
        for (const id of gone) next.delete(id);
        for (const { threadId, since, step } of steps) {
          const signoff = step.kind === "request" ? step.signoff : null;
          if (signoff === "test-ok" || signoff === "go-live") next.set(threadId, since);
          else if ("why" in step && step.why !== undefined) next.set(threadId, step.kind);
          else next.delete(threadId);
        }
        const same = next.size === open.size && [...next].every(([id, at]) => open.get(id) === at);
        return [next, same ? [] : [undefined]] as const;
      },
    ),
  );

const failed = (error: { readonly message: string }) =>
  new HarnessTestsError({ reason: "unexpected", detail: error.message });

/** Handlers of one connection: its own session says whether an answer is the owner's. */
export const harnessTestsRpcHandlers = (currentSession: {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) =>
  HarnessTestsRpcs.toLayer(
    Effect.gen(function* () {
      const store = yield* TestStore;
      const nextSteps = yield* NextSteps;
      const live = yield* LiveSteps;
      const heldAnswers = yield* HeldAnswers;
      const gate = yield* HarnessGate;
      const tickets = yield* TicketService;
      const threads = yield* ThreadManagementService;
      const sql = yield* SqlClient.SqlClient;
      const environment = yield* ServerEnvironment;
      const isOwners = mintOwnerConfirmation(currentSession) !== null;
      const answerContext = yield* Effect.context<
        | TestStore
        | LiveSteps
        | HeldAnswers
        | HarnessGate
        | SqlClient.SqlClient
        | SecureRandom.SecureRandom
        | TicketService
        | ThreadManagementService
        | PullRequestService
        | PullRequestSyncReactor
        | HarnessEngine
        | BaseChanges
      >();
      /** Of the tests that the owner is asked about, or that are not live: only there it counts. */
      const mergedOf = Effect.fnUntraced(function* (
        tests: ReadonlyArray<StoredTest>,
        open: ReadonlyArray<TestQuestion>,
      ) {
        const waiting = tests.filter(
          (test) =>
            test.record?.pullRequest != null &&
            (waitsForOwner(test) ||
              test.state === "liveOwed" ||
              openAbout(test, open) !== undefined),
        );
        if (waiting.length === 0) return new Set<string>();
        const shells = yield* threads.getShellSnapshot({ location: "active" });
        return new Set(
          waiting.flatMap(({ ticket, record }) => {
            const links = shells.threads.flatMap((shell) =>
              ticketCodeOf(shell) === ticket ? (shell.pullRequests ?? []) : [],
            );
            const isMerged = links.some(
              ({ number, snapshot }) =>
                number === record?.pullRequest?.number && snapshot?.state === "merged",
            );
            return isMerged ? [ticket] : [];
          }),
        );
      });
      const around = Effect.fn("HarnessTestsRpcs.around")(
        function* (tests: ReadonlyArray<StoredTest>, isPage = false) {
          const open = yield* openTestQuestions;
          const computer = yield* live.computer;
          // Whatever it is live with, its commands can wait.
          const isAnswered = tests.some(
            (test) => isPage || waitsForOwner(test) || test.state === "liveOwed",
          );
          const answered = isAnswered ? yield* answeredTestQuestions : [];
          const steps = yield* live.all;
          const merged = yield* mergedOf(tests, open);
          const commands = new Map<string, "run" | "wait">();
          for (const test of tests) {
            const { ticket } = test;
            const here = yield* commandsHere(test, answered, steps, merged.has(ticket)).pipe(
              Effect.provide(answerContext),
            );
            if (here !== null) commands.set(ticket, here);
          }
          const holds = new Map<string, string>();
          for (const test of tests) {
            const found = openAbout(test, open);
            if (found === undefined || test.record === null) continue;
            // An older one is on screen too, in its chat. What another device reads, no owner saw.
            const seen = isOwners ? allOpenAbout(test, open) : [];
            for (const { asked } of seen) {
              if (heldAnswers.shown.has(asked.requestId)) continue;
              const into = yield* goesInto(test.ticket, asked.threadId, test.record).pipe(
                Effect.provide(answerContext),
                Effect.option,
              );
              // Another window can have been first meanwhile.
              if (Option.isSome(into) && !heldAnswers.shown.has(asked.requestId)) {
                heldAnswers.shown.set(asked.requestId, into.value);
              }
            }
            const { requestId, threadId } = found.asked;
            const hold = yield* securityHold(test.ticket, threadId, test.record).pipe(
              Effect.provide(answerContext),
            );
            if (hold !== null) holds.set(requestId, holdInShort(hold, test.record));
            // Nothing is merged then, whatever the owner answers. What is merged already can go on.
            const shipped =
              hold === null && test.record.pullRequest !== null && !merged.has(test.ticket)
                ? yield* tickets.shipped(test.ticket)
                : null;
            if (shipped !== null) holds.set(requestId, shippedInShort(shipped));
          }
          const stopped = new Set<string>();
          for (const test of tests.filter(waitsForOwner)) {
            if (!(yield* nextSteps.goesOn(test.ticket))) stopped.add(test.ticket);
          }
          const accepted = new Map<string, string | null>();
          // Only then do the buttons of a second question depend on the first answer.
          for (const { ticket, record } of computer?.on === false ? tests : []) {
            const second = open.some(
              ({ asked, token }) => token.kind === "go-live" && asked.ticketCode === ticket,
            );
            if (second && record !== null) {
              accepted.set(ticket, yield* acceptedWith(ticket, record));
            }
          }
          return {
            open,
            answered,
            computer,
            own: (yield* environment.getDescriptor).label,
            alive: yield* live.alive,
            accepted,
            steps,
            held: yield* heldAnswers.all,
            merged,
            commands,
            holds,
            stopped,
          } satisfies Around;
        },
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      const rows = Effect.gen(function* () {
        const tests = yield* store.newest;
        const beside = yield* around(tests);
        return tests.map((test) => row(test, beside));
      });
      return HarnessTestsRpcs.of({
        [M.list]: () => rows.pipe(Effect.mapError(failed)),
        [M.get]: Effect.fn("HarnessTestsRpcs.get")(function* (at) {
          const test = yield* store.read(at);
          if (test === null) {
            return yield* new HarnessTestsError({
              reason: "not-found",
              detail: "There is no such test any more.",
            });
          }
          return shown(test, yield* around([test], true).pipe(Effect.mapError(failed)));
        }),
        [M.changes]: () =>
          Stream.mergeAll(
            [
              store.changes.pipe(Stream.as(undefined)),
              askedChanges(nextSteps.changes),
              live.changes,
              heldAnswers.changes,
              gate.commandsChanges,
              tickets.shippedChanges,
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Stream.mapEffect(() =>
              rows.pipe(
                Effect.asSome,
                Effect.catch((error) =>
                  Effect.logWarning("The tests could not be read", { error }).pipe(
                    Effect.as(Option.none<ReadonlyArray<HarnessTestRow>>()),
                  ),
                ),
              ),
            ),
            Stream.mapAccum(
              (): ReadonlyMap<string, HarnessTestRow> | null => null,
              (before, read) => {
                if (Option.isNone(read)) return [before, []] as const;
                const after = new Map(read.value.map((test) => [test.ticket, test]));
                const change = rowChanges(before, after);
                return [after, change === null ? [] : [change]] as const;
              },
            ),
          ),
        [M.answer]: (input) =>
          answerTest(mintOwnerConfirmation(currentSession), input).pipe(
            Effect.provide(answerContext),
          ),
        [M.takeBack]: (at) =>
          takeBack(mintOwnerConfirmation(currentSession), at).pipe(Effect.provide(answerContext)),
      });
    }),
  );
