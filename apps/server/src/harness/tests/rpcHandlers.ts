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
import type { HarnessGate } from "../gate/HarnessGate.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import type { BaseChanges } from "../tickets/BaseChanges.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { ticketCodeOf } from "../tickets/sessionRule.ts";
import type { TicketService } from "../tickets/TicketService.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import type { HarnessEngine } from "../units/HarnessEngine.ts";
import { answerTest } from "./answerTest.ts";
import { type HeldAnswer, HeldAnswers, heldShown } from "./HeldAnswers.ts";
import { takeBack } from "./liveStep.ts";
import { commandsWait, type LiveStep, liveCheckOf, LiveSteps, liveStepShown } from "./LiveSteps.ts";
import { awayFor, hasCommands, type LiveComputer, offered, runsOn } from "./liveWay.ts";
import {
  acceptedWith,
  answeredTestQuestions,
  asksAbout,
  endedNotLive,
  isNotRight,
  openTestQuestions,
  type TestQuestion,
  waitsForOwner,
} from "./testQuestions.ts";
import { type StoredTest, TestStore } from "./TestStore.ts";

/** What the rows need beside the tests: the open questions, and the computer for live work. */
interface Around {
  readonly open: ReadonlyArray<TestQuestion>;
  /** Read only when a test waits for its next question. */
  readonly answered: ReadonlyArray<TestQuestion>;
  readonly computer: LiveComputer | null;
  /** The name of this one. */
  readonly own: string;
  readonly alive: (step: LiveStep) => boolean;
  readonly steps: ReadonlyArray<LiveStep>;
  /** What the owner answered to the first question, for each open second one. */
  readonly accepted: ReadonlyMap<string, string | null>;
  readonly held: ReadonlyMap<string, HeldAnswer>;
  /** The tickets whose tested pull request is merged. */
  readonly merged: ReadonlySet<string>;
}

const questionFor = (
  { ticket, record }: StoredTest,
  { open, computer, own, accepted, held }: Around,
): HarnessTestQuestion | null => {
  const found =
    record === null
      ? undefined
      : open.find(({ asked, token }) => asked.ticketCode === ticket && asksAbout(token, record));
  if (found === undefined || record === null) return null;
  const { asked, question, token } = found;
  const about = {
    kind: token.kind,
    options: question.options,
    commands: splitLiveCommands(question.question).commands,
    accepted: accepted.get(ticket) ?? null,
  };
  const away = awayFor(about, record, computer);
  return {
    kind: token.kind,
    threadId: asked.threadId,
    requestId: asked.requestId,
    askedAt: asked.askedAt,
    text: question.question,
    options: offered(about, record, computer),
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

const LIVE_STATES = { good: "live", owed: "liveOwed", bad: "liveBad" } as const;

const shown = (test: StoredTest, around: Around): HarnessTest => {
  const { ticket, run, updatedAt, revision, record } = test;
  const step = around.steps.find((entry) => entry.ticket === ticket && entry.run === run);
  const liveStep = liveStepShown(step, record, around.alive);
  const question = questionFor(test, around);
  const isAsked = around.open.some(({ asked }) => asked.ticketCode === ticket);
  const isMerged = around.merged.has(ticket);
  const notLive = isAsked || isMerged ? null : endedNotLive(around.answered, test);
  if (commandsWait(step, record?.live ?? null)) {
    return {
      ticket,
      run,
      state: "accepted",
      updatedAt,
      revision,
      question,
      merged: true,
      commandsWait: true,
      record: record === null ? null : { ...record, live: null },
    };
  }
  const live = liveCheckOf(step, record?.live ?? null);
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
    ...(isMerged ? { merged: true } : {}),
    ...(notLive === null ? {} : { notLive }),
    ...(liveStep === undefined ? {} : { liveStep }),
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

/** Says when a question about a test was asked, answered or taken back. */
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
      const threads = yield* ThreadManagementService;
      const sql = yield* SqlClient.SqlClient;
      const environment = yield* ServerEnvironment;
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
      /** Of the tests that are accepted and not live: only there it says more than the state. */
      const mergedOf = Effect.fnUntraced(function* (tests: ReadonlyArray<StoredTest>) {
        const waiting = tests.filter(
          (test) => waitsForOwner(test) && test.record?.pullRequest != null,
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
        function* (tests: ReadonlyArray<StoredTest>) {
          const open = yield* openTestQuestions;
          const computer = yield* live.computer;
          const couldEnd = tests.some(
            (test) =>
              waitsForOwner(test) && !open.some(({ asked }) => asked.ticketCode === test.ticket),
          );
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
            answered: couldEnd ? yield* answeredTestQuestions : [],
            computer,
            own: (yield* environment.getDescriptor).label,
            alive: yield* live.alive,
            accepted,
            steps: yield* live.all,
            held: yield* heldAnswers.all,
            merged: yield* mergedOf(tests),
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
          return shown(test, yield* around([test]).pipe(Effect.mapError(failed)));
        }),
        [M.changes]: () =>
          Stream.mergeAll(
            [
              store.changes.pipe(Stream.as(undefined)),
              askedChanges(nextSteps.changes),
              live.changes,
              heldAnswers.changes,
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
