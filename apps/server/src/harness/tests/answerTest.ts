import { CommandId, type RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TEST_ANSWERS as A,
  type HarnessTestAnswerInput,
  type HarnessTestAnswerResult,
  type HarnessTestRecord,
  HarnessTestsError,
  HarnessTestsErrorReason,
} from "@t3tools/contracts/harnessTests";
import { splitLiveCommands } from "@t3tools/shared/ownerText";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { chatToTell } from "../tickets/chatToTell.ts";
import {
  mergedNote,
  mergedNoteBegins,
  mergedOnce,
  TAKEN_BACK,
} from "../tickets/mergePullRequest.ts";
import { isOwnerConfirmation, type OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { type GoesInto, goesInto, otherThan } from "./goesInto.ts";
import { HeldAnswers } from "./HeldAnswers.ts";
import { UNDER_WAY } from "./liveStep.ts";
import { canTakeBack, givenUp, isTaken, type LiveStep, LiveSteps } from "./LiveSteps.ts";
import {
  type Asked,
  hangsOnIt,
  hasCommands,
  leadsLive,
  leftTo,
  type LiveComputer,
  liveWay,
  mustBeOn,
  offered,
} from "./liveWay.ts";
import { mergeTested, otherBranch } from "./mergeTested.ts";
import {
  baseChanged,
  checksFailed,
  type NotLive,
  notLiveIn,
  notLiveNote,
  notReviewed,
  openFinding,
  otherCommit,
  otherwise,
  whyNotLive,
} from "./notLive.ts";
import { isAnswer, questionFault } from "./questionFault.ts";
import { OPEN, securityHold } from "./securityHold.ts";
import { acceptedWith, answeredLast, asksAbout, testQuestion } from "./testQuestions.ts";
import { hasNewerTest, TestStore } from "./TestStore.ts";

const refuse = (reason: HarnessTestsErrorReason, detail: string) =>
  new HarnessTestsError({ reason, detail });

/** What the chat gets, when the owner may give this answer to this question. */
const checkedAnswer = Effect.fn("HarnessTests.checkedAnswer")(function* (
  { label, text }: Pick<HarnessTestAnswerInput, "label" | "text">,
  asked: Asked,
  record: HarnessTestRecord,
  computer: LiveComputer | null,
) {
  const { kind } = asked;
  if (computer !== null && label === A.goLive && mustBeOn(asked, record, computer)) {
    return yield* refuse("invalid", `${computer.name} is off, and only it can put this live.`);
  }
  if (hangsOnIt(asked, label, record, computer)) {
    return yield* refuse(
      "merge-refused",
      `It isn't known yet whether ${computer?.name} is on. Try again in a minute.`,
    );
  }
  // It can come or go between the look at the buttons and the click.
  const options = [true, false].flatMap((on) =>
    offered(asked, record, computer === null ? null : { ...computer, on }),
  );
  if (!options.includes(label) || !isAnswer(kind, label)) {
    return yield* refuse("invalid", "The question does not offer this answer.");
  }
  const said = text?.trim() ?? "";
  if (label === A.notRight) {
    return said === ""
      ? yield* refuse("invalid", "Say what is not right.")
      : `${A.notRight}: ${said}`;
  }
  if (said !== "") {
    return yield* refuse("invalid", `Only “${A.notRight}” takes a text.`);
  }
  if (record.risky && kind === "test-ok" && label !== A.works && label !== A.notLiveYet) {
    return yield* refuse(
      "needs-go-live",
      "This task is risky. It goes live only with your second OK, which is asked separately.",
    );
  }
  return label;
});

const goesLiveLater = (ticket: string, name: string) =>
  `${ticket} goes live as soon as ${name} is on: it is merged then, and ${name} does the live step. Do nothing more for it here. How it went comes into this chat.`;

/**
 * Where it goes as it was at the click, unless its test asks for more since: risky or with commands
 * it takes a second question.
 */
const stricterOf = (into: GoesInto, { risky, liveJob }: HarnessTestRecord): GoesInto => ({
  ...into,
  risky: into.risky || risky,
  liveJob:
    (into.liveJob?.steps.length ?? 0) === 0 && (liveJob?.steps.length ?? 0) > 0
      ? liveJob
      : into.liveJob,
});

/** The questions being answered now, from any window: a second tap is told so. */
const answering = new Set<RuntimeRequestId>();

/** Nothing speaks against the answer: its checks still run, or with `detail` the host was silent. */
class NotYet extends Schema.TaggedError<NotYet>()("NotYet", {
  detail: Schema.NullOr(Schema.String),
}) {}

/** Nothing goes live, and the question ended with it: the chat was told what it does now. */
class Ended extends Schema.TaggedError<Ended>()("Ended", {
  reason: HarnessTestsErrorReason,
  detail: Schema.String,
}) {}

/** The owner said no before its merge began: nothing happened, and the question is still open. */
class CalledOff extends Schema.TaggedError<CalledOff>()("CalledOff", {}) {}

/** The owner's click, which a kept answer can be hours after. */
interface Click {
  readonly at: number;
  /** The owner said no after it. */
  readonly isCalledOff: Effect.Effect<boolean>;
  /** Where it was to go then: an agent can write another record while the answer waits. */
  readonly into: GoesInto;
}

const clickOn = Effect.fn("HarnessTests.clickOn")(
  function* (
    { ticket, run, requestId }: HarnessTestAnswerInput,
    isCalledOff: Click["isCalledOff"],
  ) {
    const at = yield* Clock.currentTimeMillis;
    const record = (yield* (yield* TestStore).read({ ticket, run }))?.record ?? null;
    if (record === null) return null;
    const about = yield* testQuestion(requestId);
    const into =
      about === null
        ? { ...record, place: null, repository: record.repo }
        : yield* goesInto(ticket, about.asked.threadId, record);
    return { at, isCalledOff, into } satisfies Click;
  },
  Effect.mapError(({ message }) => refuse("unexpected", message)),
);

/**
 * One that puts it live merges first, at the tested commit, and the chat gets the answer only then:
 * after a refused merge the question is still open.
 */
const answerNow = Effect.fn("HarnessTests.answerNow")(
  function* (
    confirmation: OwnerConfirmation | null,
    input: HarnessTestAnswerInput,
    click: Click | null,
  ) {
    if (!isOwnerConfirmation(confirmation)) {
      return yield* refuse(
        "owner-confirmation-required",
        "Only the owner's paired device can answer.",
      );
    }
    const { ticket, run, requestId, label } = input;
    const test = yield* (yield* TestStore).read({ ticket, run });
    if (test === null) return yield* refuse("not-found", "There is no such test any more.");
    if (test.record === null || click === null) {
      return yield* refuse("not-found", "This test was written by a newer version.");
    }
    const stricter = stricterOf(click.into, test.record);
    const { place, repository: _, ...clicked } = stricter;
    const record = { ...test.record, ...clicked };
    const { base, pullRequest, commit, liveJob } = record;
    const about = yield* testQuestion(requestId);
    if (about === null || about.asked.ticketCode !== ticket || !asksAbout(about.token, record)) {
      return yield* refuse("not-this-test", "The question is not about this test.");
    }
    const { asked, question, token } = about;
    if (asked.status !== "pending") {
      const before = asked.answers?.[question.id];
      const ended = notLiveIn(before);
      return yield* refuse(
        "closed",
        before === undefined
          ? "The question was taken back."
          : ended === null
            ? `You answered this already: ${before}`
            : whyNotLive(ended),
      );
    }
    const threads = yield* ThreadManagementService;
    const random = yield* SecureRandom.SecureRandom;
    const closeWith = Effect.fnUntraced(function* (text: string) {
      yield* threads.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(`harness:test-answer:${yield* random.uuidV4()}`),
        threadId: asked.threadId,
        requestId,
        answers: { [question.id]: text },
        createdBy: "user",
        creationSource: "web",
      });
    });

    /** The same click would come to the same: the question ends, and the chat reads what it does. */
    const end = (reason: HarnessTestsErrorReason, why: NotLive) =>
      closeWith(notLiveNote(why)).pipe(
        Effect.tapError((error) => Effect.logWarning("A question could not be ended", { error })),
        Effect.mapError(() => refuse(reason, why.text)),
        Effect.andThen(Effect.fail(new Ended({ reason, detail: whyNotLive(why) }))),
      );
    const notCleared = (held: string) =>
      end("needs-security", held === OPEN ? openFinding(held) : notReviewed(held));

    const live = yield* LiveSteps;
    const computer = yield* live.computer;
    const commands = splitLiveCommands(question.question).commands;
    const accepted = token.kind === "go-live" ? yield* acceptedWith(ticket, record) : null;
    const seen: Asked = { kind: token.kind, options: question.options, commands, accepted };
    const since = token.kind === "test-ok" ? otherThan(click.into, stricter) : null;
    if (since !== null && leadsLive(seen, label, { ...record, ...click.into }, computer)) {
      (yield* HeldAnswers).shown.set(requestId, stricter);
      return yield* refuse("merge-refused", `${since} Look again.`);
    }
    const answer = yield* checkedAnswer(input, seen, record, computer);
    // The gate lets no such question through: this one was open before it did, or came another way.
    const fault =
      label === A.notRight || label === A.notYet
        ? null
        : (questionFault(question) ?? otherBranch(token, record));
    if (fault !== null) return yield* end("invalid", otherwise(fault));
    const { now, there } = liveWay(seen, label, record, computer);
    // Also for an answer that only waits: a hold found later costs the owner the whole wait.
    const leads = leadsLive(seen, label, record, computer);
    if (leads) {
      if (yield* hasNewerTest(input)) {
        return yield* refuse("merge-refused", "A newer test of this ticket exists. Look again.");
      }
      const { shown } = yield* HeldAnswers;
      const before = shown.get(requestId);
      // After a restart nobody knows what the owner saw. A click is no look: only the next one is.
      if (before === undefined) return yield* refuse("merge-refused", "Look again.");
      const other = otherThan(before, click.into);
      if (other !== null) {
        shown.set(requestId, click.into);
        return yield* refuse("merge-refused", `${other} Look again.`);
      }
      const held = yield* securityHold(ticket, asked.threadId, record);
      if (held !== null) return yield* notCleared(held);
    }
    const all = there?.part === "all";
    if (all && commands.length === 0 && (record.liveJob?.steps.length ?? 0) > 0) {
      return yield* end(
        "invalid",
        otherwise("The question does not show the commands it asks about."),
      );
    }

    const before = yield* live.at({ ticket, run });
    const at = yield* Clock.currentTimeMillis;
    const steps = (yield* live.all).filter((one) => one.ticket === ticket);
    const taken = steps.find((one) => isTaken(one, at) && (leads || one.run === run));
    if (taken !== undefined) {
      return yield* refuse("merge-refused", `${taken.computer.name} is at its live step now.`);
    }

    /** Merged here, its commands would have nobody to run them. */
    const isUnwanted = Effect.map(
      live.takesUs,
      (takesUs) => all && commands.length > 0 && !takesUs,
    );
    const unwanted = `${computer?.name} may not put this computer's work live yet. Allow it in Settings, Computers.`;
    if (now && (yield* isUnwanted)) return yield* refuse("merge-refused", unwanted);

    const merge = !now
      ? null
      : yield* mergeTested(
          confirmation,
          { ticket },
          about,
          record,
          there === null || computer === null
            ? null
            : { computer: computer.name, part: there.part },
          place,
          Effect.gen(function* () {
            if (yield* click.isCalledOff) return TAKEN_BACK;
            return (yield* isUnwanted) ? unwanted : null;
          }),
        ).pipe(
          Effect.catch(
            (error): Effect.Effect<never, HarnessTestsError | NotYet | Ended | CalledOff> => {
              const { message, reason } = error;
              if (message === TAKEN_BACK) return Effect.fail(new CalledOff());
              if (error._tag === "HarnessTestsError") {
                return reason === "needs-security"
                  ? notCleared(message)
                  : reason === "needs-test-ok" || reason === "merge-refused"
                    ? end(reason, otherwise(message))
                    : Effect.fail(error);
              }
              if (error.checksRun === true) return Effect.fail(new NotYet({ detail: null }));
              switch (error.ends) {
                case "checks":
                  return end("merge-refused", checksFailed);
                case "commit":
                  return end("merge-refused", otherCommit(record.pullRequest?.number ?? 0));
                case "security":
                  return notCleared(message);
                case "other":
                  return end("merge-refused", otherwise(message));
              }
              switch (reason) {
                case "unreachable":
                  return Effect.fail(new NotYet({ detail: message }));
                case "base-changed":
                  return end(reason, baseChanged(record.base ?? "Its base"));
                case "needs-go-live":
                  return Effect.fail(
                    refuse(
                      reason,
                      `${message} Answer “${A.notLiveYet}” and tell the chat to ask for it.`,
                    ),
                  );
                default:
                  return Effect.fail(refuse("merge-refused", message));
              }
            },
          ),
        );
    // Without a merge nobody asked yet, and it goes live all the same.
    if (merge === null && (now || there !== null) && (yield* click.isCalledOff)) {
      return yield* new CalledOff();
    }
    const merged: HarnessTestAnswerResult["merged"] =
      merge === null ? null : { number: merge.number, sha: merge.sha };
    let step: LiveStep | null = null;
    if (there !== null && computer !== null) {
      const stamp = DateTime.formatIso(yield* DateTime.now);
      const { title, repo, goesLive } = record;
      if (commit === null) {
        return yield* refuse("merge-refused", "The test does not say which commit it is about.");
      }
      const { environmentId, name } = computer;
      step = {
        ticket,
        run,
        commit,
        requestId,
        answeredAt: stamp,
        computer: { environmentId, name },
        ...there,
        merged: merge?.sha ?? null,
        ...(there.part === "all" && commands.length > 0 ? { commands: true } : {}),
        job: {
          title,
          repo,
          base,
          pullRequest,
          place,
          goesLive,
          checks: liveJob?.checks ?? [],
          needs: liveJob?.needs ?? [],
        },
        threadId: asked.threadId,
        state: "waiting",
        claim: null,
        since: stamp,
        signAt: stamp,
      };
    } else if (before !== null) {
      // Without commands its computer only looks, whatever the owner says now.
      const isOver = now || label === A.notRight;
      step = !canTakeBack(before)
        ? before
        : isOver
          ? null
          : givenUp(before, DateTime.formatIso(yield* DateTime.now), "owner");
    }
    /** Whoever had lapsed can have begun meanwhile, with this very content: then it goes on. */
    const keep = (kept: LiveStep | null) =>
      live.change({ ticket, run }, (stored) =>
        Effect.succeed(stored !== null && isTaken(stored, at) ? stored : kept),
      );
    if (step !== before) yield* keep(step);

    const gate = yield* HarnessGate;
    // Before the chat hears it, or its first command would come too early.
    yield* token.kind === "go-live" && now && !all && commands.length > 0
      ? gate.allowCommands({
          ticket,
          threadId: asked.threadId,
          requestId,
          commands,
          saidAt: click.at,
          isOver: Effect.gen(function* () {
            if (yield* click.isCalledOff) return true;
            const at = (yield* (yield* TestStore).read({ ticket, run }))?.record?.live?.at ?? null;
            const last = yield* answeredLast(ticket, record);
            // The chat runs them after its answer, which the server may have yet to store.
            const isOther = last !== null && last.asked.requestId !== requestId;
            const isLater = Date.parse(last?.asked.answeredAt ?? "") > click.at;
            return at !== (record.live?.at ?? null) || (isOther && isLater);
          }).pipe(
            // What can't be looked up allows nothing.
            Effect.orElseSucceed(() => true),
            Effect.provideContext(yield* Effect.context<TestStore | SqlClient.SqlClient>()),
          ),
        })
      : gate.endCommands(ticket);
    yield* closeWith(answer).pipe(
      Effect.tapError((error) => Effect.logWarning("An answer about a test failed", { error })),
      // The owner answers again, maybe otherwise: nothing may wait for what the chat never heard.
      Effect.tapError(() => gate.endCommands(ticket)),
      Effect.tapError(() => keep(before).pipe(Effect.ignore({ log: "Warn" }))),
      Effect.mapError(() =>
        refuse(
          "unexpected",
          merged === null
            ? "The chat did not get your answer. Send it again."
            : `Pull request ${merged.number} is merged, but the chat did not get your answer. Send it again.`,
        ),
      ),
    );
    // What still waited since an earlier test of the ticket was allowed for that one.
    yield* Effect.forEach(steps, (earlier) =>
      earlier.run === run
        ? Effect.void
        : live
            .change(earlier, (stored) =>
              Effect.map(DateTime.now, (now) =>
                stored === null || isTaken(stored, at) || !canTakeBack(stored)
                  ? stored
                  : givenUp(stored, DateTime.formatIso(now), "owner"),
              ),
            )
            .pipe(Effect.ignore({ log: "Warn" })),
    );
    const part = there === null || computer === null ? null : { computer: computer.name, ...there };
    // An earlier OK merged it, and its note is there or can still be made whole. Or somebody did on
    // the host: then the chat has heard nothing yet.
    if (merge?.before === true) {
      const engine = yield* HarnessEngine;
      const threadId = yield* chatToTell(ticket, asked.threadId);
      const about = { ...merge, tested: { commands: hasCommands(seen, record), there: part } };
      const said = yield* engine
        .replaceNote({
          threadId,
          begins: mergedNoteBegins(merge.number),
          text: mergedNote({ ...about, before: false }),
        })
        .pipe(
          Effect.flatMap((replaced) =>
            replaced
              ? Effect.succeed(true)
              : engine.sendMessage({
                  threadId,
                  text: mergedNote(about),
                  kind: "ownerMerged",
                  once: mergedOnce(threadId, merge.number, record.commit ?? ""),
                }),
          ),
          Effect.catch((error) =>
            Effect.logWarning("The chat did not hear anew about its merge", { error }).pipe(
              Effect.as(false),
            ),
          ),
        );
      if (said) return { merged } satisfies HarnessTestAnswerResult;
    }
    // A merge just now said it already.
    if (all && computer !== null && merge?.before !== false) {
      const { name } = computer;
      yield* live
        .tell(
          { ticket, threadId: asked.threadId },
          there.merge ? goesLiveLater(ticket, name) : leftTo({ computer: name, part: "all" }),
        )
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("The chat did not hear who does the live step", { error }),
          ),
        );
    }
    return { merged } satisfies HarnessTestAnswerResult;
  },
  // A window that closes between the merge and the answer must not leave the question open.
  Effect.uninterruptible,
  Effect.mapError((error) =>
    error._tag === "HarnessTestsError" ||
    error._tag === "NotYet" ||
    error._tag === "Ended" ||
    error._tag === "CalledOff"
      ? error
      : refuse("unexpected", error.message),
  ),
);

/**
 * The owner's answer about a test. While the checks of its pull request run, the server keeps the
 * answer and gives it again by itself, each time with everything the first try looked at.
 */
export const answerTest = Effect.fn("HarnessTests.answer")(
  function* (confirmation: OwnerConfirmation | null, input: HarnessTestAnswerInput) {
    const { ticket, run, requestId, label } = input;
    const at = { ticket, run };
    const { alone, isCalledOff, noes } = yield* LiveSteps;
    const said = yield* noes(at);
    const held = yield* HeldAnswers;
    if (isOwnerConfirmation(confirmation)) yield* held.drop(requestId);
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof answerNow>>>();
    const keep = Effect.fnUntraced(function* (click: Click | null) {
      yield* held.hold(
        requestId,
        { ticket, run, label, number: click?.into.pullRequest?.number ?? 0 },
        answerNow(confirmation, input, click).pipe(
          // Somebody else is at it: this one waits on.
          alone(at, new NotYet({ detail: null })),
          Effect.as(null),
          Effect.catchTags({
            NotYet: ({ detail }) => Effect.succeed({ why: detail }),
            Ended: () => Effect.succeed(null),
            // The no that called it off ends the wait too.
            CalledOff: () => Effect.succeed({ why: null }),
          }),
          Effect.provideContext(context),
        ),
      );
      return { merged: null, held: true } satisfies HarnessTestAnswerResult;
    });
    return yield* clickOn(input, isCalledOff(at, said)).pipe(
      Effect.flatMap((click) =>
        answerNow(confirmation, input, click).pipe(
          Effect.catchTags({
            NotYet: Effect.fnUntraced(function* ({ detail }) {
              if (click !== null && (yield* click.isCalledOff)) return yield* new CalledOff();
              if (detail !== null) return yield* refuse("merge-refused", detail);
              return yield* keep(click);
            }),
          }),
        ),
      ),
      // What it leaves to wait is kept in the same turn, so the owner's no finds it.
      alone(at, refuse("merge-refused", UNDER_WAY)),
      Effect.catchTags({
        Ended: ({ reason, detail }) => Effect.fail(refuse(reason, detail)),
        CalledOff: () => Effect.fail(refuse("closed", TAKEN_BACK)),
      }),
    );
  },
  // A window that closes during the first try must not lose the answer.
  Effect.uninterruptible,
  (answer, _confirmation, { requestId }) =>
    Effect.suspend(() => {
      if (answering.has(requestId)) {
        return Effect.fail(refuse("closed", "Your answer is on its way."));
      }
      answering.add(requestId);
      return Effect.ensuring(
        answer,
        Effect.sync(() => void answering.delete(requestId)),
      );
    }),
);
