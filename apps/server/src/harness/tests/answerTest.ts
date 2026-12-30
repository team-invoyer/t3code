import { CommandId, type RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TEST_ANSWERS as A,
  type HarnessTestAnswerInput,
  type HarnessTestAnswerResult,
  type HarnessTestQuestionKind,
  type HarnessTestRecord,
  HarnessTestsError,
  HarnessTestsErrorReason,
  waitsForComputer,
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
import { mergedNote, mergedNoteBegins, mergedOnce } from "../tickets/mergePullRequest.ts";
import { isOwnerConfirmation, type OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { HeldAnswers } from "./HeldAnswers.ts";
import { UNDER_WAY } from "./liveStep.ts";
import { canTakeBack, isTaken, type LiveStep, LiveSteps } from "./LiveSteps.ts";
import {
  type Asked,
  hasCommands,
  leftTo,
  type LiveComputer,
  liveWay,
  mustBeOn,
  offered,
} from "./liveWay.ts";
import { mergeTested } from "./mergeTested.ts";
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
import { OPEN, securityHold } from "./securityHold.ts";
import { acceptedWith, answeredLast, asksAbout, testQuestion } from "./testQuestions.ts";
import { TestStore } from "./TestStore.ts";

const refuse = (reason: HarnessTestsErrorReason, detail: string) =>
  new HarnessTestsError({ reason, detail });

/** A label from another question of an agent's would tell the owner something that does not happen. */
const isAnswer = (kind: HarnessTestQuestionKind, label: string): boolean =>
  kind === "go-live"
    ? label === A.goLive || label === A.notYet
    : waitsForComputer(label) !== null ||
      [A.putLive, A.works, A.notLiveYet, A.urgent, A.notRight].some((known) => known === label);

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

const isLater = (one: { readonly askedAt: string }, than: { readonly askedAt: string }) =>
  Date.parse(one.askedAt) > Date.parse(than.askedAt);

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

/**
 * One that puts it live merges first, at the tested commit, and the chat gets the answer only then:
 * after a refused merge the question is still open.
 */
const answerNow = Effect.fn("HarnessTests.answerNow")(
  function* (
    confirmation: OwnerConfirmation | null,
    input: HarnessTestAnswerInput,
    /** When the owner clicked, which a kept answer can be hours after. */
    saidAt: number,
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
    const { record } = test;
    if (record === null) {
      return yield* refuse("not-found", "This test was written by a newer version.");
    }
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
    const answer = yield* checkedAnswer(input, seen, record, computer);
    const { now, there } = liveWay(seen, label, record, computer);
    // Also for an answer that only waits: a hold found later costs the owner the whole wait.
    const goesOn =
      now ||
      there !== null ||
      label === A.putLive ||
      (label === A.works && !record.risky && hasCommands(seen, record)) ||
      waitsForComputer(label) !== null;
    if (goesOn) {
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
    if (before !== null && isTaken(before, at)) {
      return yield* refuse("merge-refused", `${before.computer.name} is at its live step now.`);
    }

    const merge = !now
      ? null
      : yield* mergeTested(
          confirmation,
          ticket,
          about,
          record,
          there === null || computer === null
            ? null
            : { computer: computer.name, part: there.part },
        ).pipe(
          Effect.catch((error): Effect.Effect<never, HarnessTestsError | NotYet | Ended> => {
            const { message, reason } = error;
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
                return end(
                  reason,
                  baseChanged(
                    (token.kind === "go-live" ? token.branch : record.base) ?? "Its base",
                  ),
                );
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
          }),
        );
    const merged: HarnessTestAnswerResult["merged"] =
      merge === null ? null : { number: merge.number, sha: merge.sha };
    let step: LiveStep | null = null;
    if (there !== null && computer !== null) {
      const stamp = DateTime.formatIso(yield* DateTime.now);
      const { commit, title, repo, base, goesLive, liveJob } = record;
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
    } else if (before !== null && !canTakeBack(before)) {
      // It is merged and has no commands: whatever the owner says now, its computer still looks.
      step = before;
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
          threadId: asked.threadId,
          commands,
          saidAt,
          isOver: Effect.gen(function* () {
            const at = (yield* (yield* TestStore).read({ ticket, run }))?.record?.live?.at ?? null;
            const last = yield* answeredLast(ticket, record);
            // The chat runs them after its answer, which the server may have yet to store.
            const isOther = last !== null && last.asked.requestId !== requestId;
            return at !== (record.live?.at ?? null) || (isOther && isLater(last.asked, asked));
          }).pipe(
            // What can't be looked up allows nothing.
            Effect.orElseSucceed(() => true),
            Effect.provideContext(yield* Effect.context<TestStore | SqlClient.SqlClient>()),
          ),
        })
      : gate.endCommands(asked.threadId);
    yield* closeWith(answer).pipe(
      Effect.tapError((error) => Effect.logWarning("An answer about a test failed", { error })),
      // The owner answers again, maybe otherwise: nothing may wait for what the chat never heard.
      Effect.tapError(() => gate.endCommands(asked.threadId)),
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
  (answer, _confirmation, at) =>
    Effect.flatMap(LiveSteps, ({ alone }) => alone(at, refuse("merge-refused", UNDER_WAY))(answer)),
  // A window that closes between the merge and the answer must not leave the question open.
  Effect.uninterruptible,
  Effect.mapError((error) =>
    error._tag === "HarnessTestsError" || error._tag === "NotYet" || error._tag === "Ended"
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
    const held = yield* HeldAnswers;
    if (isOwnerConfirmation(confirmation)) yield* held.drop(requestId);
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof answerNow>>>();
    const saidAt = yield* Clock.currentTimeMillis;
    const keep = Effect.gen(function* () {
      const record = (yield* (yield* TestStore).read({ ticket, run }))?.record;
      yield* held.hold(
        requestId,
        { ticket, run, label, number: record?.pullRequest?.number ?? 0 },
        answerNow(confirmation, input, saidAt).pipe(
          Effect.as(null),
          Effect.catchTags({
            NotYet: ({ detail }) => Effect.succeed({ why: detail }),
            Ended: () => Effect.succeed(null),
          }),
          Effect.provideContext(context),
        ),
      );
      return { merged: null, held: true } satisfies HarnessTestAnswerResult;
    });
    return yield* answerNow(confirmation, input, saidAt).pipe(
      Effect.catchTags({
        NotYet: ({ detail }): typeof keep | Effect.Effect<never, HarnessTestsError> =>
          detail === null ? keep : Effect.fail(refuse("merge-refused", detail)),
        Ended: ({ reason, detail }) => Effect.fail(refuse(reason, detail)),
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
