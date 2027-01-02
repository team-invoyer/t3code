import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HarnessLiveError,
  type HarnessLiveErrorReason,
  type HarnessLiveJob,
  type HarnessLiveReport,
} from "@t3tools/contracts/harnessLive";
import {
  HARNESS_TEST_ANSWERS as A,
  type HarnessTestInput,
  type HarnessTestRecord,
  HarnessTestsError,
} from "@t3tools/contracts/harnessTests";
import { liveCommandsShownWhole, splitLiveCommands } from "@t3tools/shared/ownerText";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { LIVE_STEP_UNWANTED } from "../gate/liveCommands.ts";
import { chatToTell } from "../tickets/chatToTell.ts";
import { baseMoved, pullRequestNow, TAKEN_BACK } from "../tickets/mergePullRequest.ts";
import { isOwnerConfirmation, type OwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { HeldAnswers } from "./HeldAnswers.ts";
import {
  canTakeBack,
  givenUp,
  isFree,
  isTaken,
  isTooOld,
  type LiveStep,
  LiveSteps,
  tooOld,
} from "./LiveSteps.ts";
import { hasCommands, whenOn } from "./liveWay.ts";
import { mergeTested } from "./mergeTested.ts";
import { notLiveIn, whyNotLive } from "./notLive.ts";
import { questionFault } from "./questionFault.ts";
import { securityHold } from "./securityHold.ts";
import { cutTo, quoted, spelledOut } from "./spelledOut.ts";
import { acceptedWith, answeredLast, asksAbout, testQuestion } from "./testQuestions.ts";
import { hasNewerTest, TestStore } from "./TestStore.ts";

const refuse = (reason: HarnessLiveErrorReason, detail: string) =>
  new HarnessLiveError({ reason, detail });
const nothing = refuse("nothing-waits", "Nothing waits for this computer.");

/** The step's computer calls, with the owner's right. */
const checkedCaller = Effect.fn("HarnessLive.checkedCaller")(function* (
  confirmation: OwnerConfirmation | null,
  computer: EnvironmentId,
) {
  if (!isOwnerConfirmation(confirmation)) {
    return yield* refuse("owner-confirmation-required", "Only the owner's app does live work.");
  }
  const live = yield* (yield* LiveSteps).computer;
  if (live?.environmentId !== computer) return yield* nothing;
  return confirmation;
});
/** Its own server would refuse the start, but only after the merge. */
const NOT_ON_ITS_LIST =
  "The computer for live work does not take this computer's tickets yet. The owner allows it in Settings, Computers.";

const unexpected = (error: { readonly message: string }) => refuse("unexpected", error.message);

/** Its app is on: from here on the owner is offered what takes that computer. */
export const waitingSteps = Effect.fn("HarnessLive.waiting")(function* (
  confirmation: OwnerConfirmation | null,
  computer: EnvironmentId,
) {
  yield* checkedCaller(confirmation, computer);
  const live = yield* LiveSteps;
  yield* live.signed(computer);
  if (!(yield* live.takesUs)) return [];
  const now = yield* Clock.currentTimeMillis;
  const free = (yield* live.all).filter(
    (step) => step.computer.environmentId === computer && isFree(step, now),
  );
  if (free.length === 0) return [];
  const tests = yield* (yield* TestStore).newest;
  return free.flatMap(({ ticket, run, part }): ReadonlyArray<HarnessTestInput> => {
    const test = tests.find((entry) => entry.ticket === ticket && entry.run === run);
    return part === "all" || test?.record?.live?.state === "owed" ? [{ ticket, run }] : [];
  });
});

/** Whether this answer hands the step out. The book alone never does. */
const handsOut = ({ part, merge, computer }: LiveStep, label: string | undefined) =>
  part === "owed"
    ? label === A.urgent || label === A.goLive || label === A.putLive
    : label === A.goLive || label === (merge ? whenOn(computer) : A.putLive);

const claim = Effect.fn("HarnessLive.claimStep")(function* (
  confirmation: OwnerConfirmation,
  at: HarnessTestInput,
  computer: EnvironmentId,
  isCalledOff: Effect.Effect<boolean>,
) {
  const live = yield* LiveSteps;
  if (!(yield* live.takesUs)) return yield* refuse("refused", NOT_ON_ITS_LIST);
  const step = yield* live.at(at);
  const now = yield* Clock.currentTimeMillis;
  const stamp = DateTime.formatIso(DateTime.makeUnsafe(now));
  if (step === null || step.computer.environmentId !== computer) return yield* nothing;
  if (!isFree(step, now)) {
    return yield* step.state === "claimed" || step.state === "started"
      ? refuse("taken", "Somebody has this live step already.")
      : nothing;
  }
  /** Whoever took it before, and never began, can begin until the very end of this. */
  const isStillFree = (stored: LiveStep | null): stored is LiveStep =>
    stored !== null && stored.claim === step.claim && isFree(stored, now);
  const settle = <E extends { readonly message: string }>(
    edit: (stored: LiveStep) => Effect.Effect<LiveStep | null, E>,
  ) =>
    live
      .change(at, (stored) => (isStillFree(stored) ? edit(stored) : Effect.succeed(stored)))
      .pipe(
        Effect.mapError(unexpected),
        Effect.filterOrFail(isStillFree, () =>
          refuse("taken", "Somebody has this live step already."),
        ),
      );
  /** It does not go live like this: the ticket's chat hears why, and nobody comes for it again. */
  const over = Effect.fnUntraced(function* (detail: string) {
    const text = `${at.ticket} was not put live from ${step.computer.name}. ${detail}`;
    yield* settle((stored) =>
      live.tell(stored, text).pipe(Effect.as(givenUp(stored, stamp, "app"))),
    );
    return yield* refuse("refused", detail);
  });
  if (isTooOld(step, now)) {
    yield* settle((stored) =>
      live.tell(stored, tooOld(stored)).pipe(Effect.as(givenUp(stored, stamp, "app"))),
    );
    return yield* refuse("expired", "The owner's OK is older than 7 days.");
  }

  const about = yield* testQuestion(step.requestId).pipe(Effect.mapError(unexpected));
  const label = about?.asked.answers?.[about.question.id];
  if (about === null || about.asked.ticketCode !== at.ticket || !handsOut(step, label)) {
    return yield* nothing;
  }
  // Answered before the server knew this rule: what the owner allowed is only what they saw.
  const fault = questionFault(about.question);
  if (fault !== null) return yield* over(`${fault} Ask again.`);
  const record = (yield* (yield* TestStore).read(at))?.record ?? null;
  const testedAnew = "It was tested anew after the owner's answer: ask again about the new test.";
  if (record === null || !asksAbout(about.token, record)) return yield* over(testedAnew);
  // The question names the content by the first letters of its hash only.
  if (record.commit !== step.commit) {
    return yield* over("It has another commit now than the one you answered about. Ask again.");
  }
  if ((yield* acceptedWith(at.ticket, record).pipe(Effect.mapError(unexpected))) === null) {
    return yield* over("The owner's last answer is not that it works.");
  }
  if (step.merge || step.commands === true) {
    if (yield* hasNewerTest(at)) return yield* over(testedAnew);
    const last = yield* answeredLast(at.ticket, record).pipe(Effect.mapError(unexpected));
    if (last?.asked.requestId !== step.requestId) {
      return yield* over("The owner's last answer is not that it goes live.");
    }
  }
  if (step.part === "owed" && record.live?.state !== "owed") return yield* nothing;
  const held = yield* securityHold(at.ticket, step.threadId, record).pipe(
    Effect.mapError(unexpected),
  );
  if (held !== null) return yield* over(held);
  let { merged } = step;
  if (step.merge) {
    if (record.risky && about.token.kind === "test-ok") {
      return yield* over("It is risky now, so it takes the second question.");
    }
    if (about.token.kind === "test-ok" && hasCommands({ commands: [] }, record)) {
      return yield* over(
        "It has commands for the live system now, so it takes the second question.",
      );
    }
    // Only what was kept at the answer says what the owner allowed: the record and the chat's pull
    // request can be others since.
    const { job } = step;
    if (job?.pullRequest === undefined || job.place === undefined) {
      return yield* over(
        "It was answered before the app kept which pull request the owner saw. Ask again.",
      );
    }
    const result = yield* mergeTested(
      confirmation,
      at,
      about,
      { ...record, base: job.base, pullRequest: job.pullRequest },
      {
        computer: step.computer.name,
        part: "all",
      },
      job.place,
      Effect.gen(function* () {
        if (yield* isCalledOff) return TAKEN_BACK;
        return (yield* live.takesUs) ? null : NOT_ON_ITS_LIST;
      }),
    ).pipe(
      Effect.catch((error) =>
        error.detail === TAKEN_BACK
          ? Effect.fail(nothing)
          : error.detail === NOT_ON_ITS_LIST
            ? Effect.fail(refuse("refused", NOT_ON_ITS_LIST))
            : error.reason === "unreachable" ||
                error.reason === "unexpected" ||
                // It is asked for again in a moment, and the owner's OK stays.
                (error._tag === "TicketError" && error.checksRun === true)
              ? Effect.fail(unexpected(error))
              : over(
                  error.reason === "base-changed"
                    ? baseMoved(job.base ?? "The base branch")
                    : error.message,
                ),
      ),
    );
    merged = result?.sha ?? null;
  }
  if (step.commands === true) {
    const why = (yield* isCalledOff)
      ? nothing
      : (yield* live.takesUs)
        ? null
        : refuse("refused", NOT_ON_ITS_LIST);
    if (why !== null) {
      // The merge stays. A no that waits for the end of this takes back the rest.
      yield* settle((stored) =>
        Effect.succeed({ ...stored, merged, state: "waiting", claim: null }),
      );
      return yield* why;
    }
  }
  const id = yield* (yield* SecureRandom.SecureRandom).uuidV4();
  const signAt = DateTime.formatIso(yield* DateTime.now);
  yield* settle((stored) =>
    Effect.succeed({ ...stored, merged, state: "claimed", claim: id, since: stamp, signAt }),
  );
  return yield* jobOf(
    step,
    { claim: id, merged, commands: splitLiveCommands(about.question.question).commands },
    record,
  );
});

const jobOf = Effect.fn("HarnessLive.jobOf")(function* (
  { ticket, run, commit, part, threadId, job }: LiveStep,
  given: {
    readonly claim: string;
    readonly merged: string | null;
    readonly commands: ReadonlyArray<string>;
  },
  { live }: Pick<HarnessTestRecord, "live">,
) {
  const chat = ThreadId.make(yield* chatToTell(ticket, threadId));
  const title = yield* (yield* ThreadManagementService).getThreadShell(chat).pipe(
    Effect.map((shell) => shell?.title ?? ticket),
    Effect.orElseSucceed(() => ticket),
  );
  return {
    ticket,
    run,
    claim: given.claim,
    title: job?.title ?? ticket,
    chat: { threadId: chat, title },
    repo: job?.repo ?? null,
    commit,
    merged: given.merged,
    goesLive: job?.goesLive ?? null,
    steps: part === "all" ? given.commands : [],
    // What the ticket's computer could not check is known only once it is live.
    checks: part === "all" ? (job?.checks ?? []) : (live?.owed ?? []),
    needs: job?.needs ?? [],
  } satisfies HarnessLiveJob;
});

/**
 * Hands a live step to its computer, once. The owner's own answer allows it, read again here; an
 * answer that waited for this computer merges first, with the checks every merge has.
 */
export const claimLive = Effect.fn("HarnessLive.claim")(
  function* (
    confirmation: OwnerConfirmation | null,
    { ticket, run, computer }: HarnessTestInput & { readonly computer: EnvironmentId },
  ) {
    const at = { ticket, run };
    const { alone, isCalledOff, noes } = yield* LiveSteps;
    const owner = yield* checkedCaller(confirmation, computer);
    const said = yield* noes(at);
    return yield* claim(owner, at, computer, isCalledOff(at, said)).pipe(
      alone(at, refuse("taken", "Somebody takes this live step already.")),
    );
  },
  // A window that closes after the merge must not leave it without its live step.
  Effect.uninterruptible,
);

const keep = (reason: HarnessTestsError["reason"], detail: string) =>
  new HarnessTestsError({ reason, detail });

/** The owner's no came too late for the merge, and in time for the rest. */
const COMMANDS_WAIT = "Merged. The commands wait.";

export const UNDER_WAY = "It is being answered or put live right now. Try again in a moment.";

/** What already happened, when it is too late to take a step back. */
const tooLate = (step: LiveStep | null): string => {
  if (step === null) return "Nothing waits to go live there.";
  const { name } = step.computer;
  switch (step.state) {
    case "waiting":
      return step.part === "owed"
        ? `It is live already. ${name} only checks what is left.`
        : `It is merged already. ${name} only checks the live version.`;
    case "claimed":
    case "started":
      return step.commands === true
        ? `It is merged already. ${name} runs its commands now.`
        : `It is merged already. ${name} checks the live version now.`;
    case "stopped":
    case "unknown":
      return `It is merged already. It isn't known whether its live step ran on ${name}.`;
    case "done":
      return `Its live step on ${name} is over.`;
    case "takenBack":
      return "You took it back already.";
  }
};

/** Whether that commit is merged, as its host says it now; null when not, a sentence when unknown. */
const mergedNow = Effect.fn("HarnessLive.mergedNow")(function* ({
  ticket,
  run,
  commit,
  threadId,
}: Pick<LiveStep, "ticket" | "run" | "commit" | "threadId">) {
  const unknown = (why: string) => `It is not known whether it was merged: ${why}`;
  const pull = (yield* (yield* TestStore).read({ ticket, run }))?.record?.pullRequest ?? null;
  if (pull === null) return unknown("its test names no pull request any more.");
  const { number } = pull;
  return yield* pullRequestNow({ code: ticket, threadId, number }).pipe(
    Effect.map(({ state, headSha }) =>
      state !== "merged"
        ? null
        : headSha === commit
          ? true
          : `Pull request ${number} is merged, but with another commit than the tested one.`,
    ),
    Effect.catch((error) => Effect.succeed(unknown(error.message))),
  );
});

/** Takes back what waits for its computer: `waiting` can still be taken back. */
const takeBackStep = Effect.fn("HarnessLive.takeBack")(function* (waiting: LiveStep) {
  const { ticket, run } = waiting;
  const live = yield* LiveSteps;
  // By its own merge, or by somebody on its host.
  const known = !waiting.merge || waiting.merged !== null ? true : yield* mergedNow(waiting);
  const now = DateTime.formatIso(yield* DateTime.now);
  const step = yield* live
    .change({ ticket, run }, (stored) =>
      Effect.succeed(
        stored === null || !canTakeBack(stored)
          ? stored
          : (givenUp(stored, now, "owner") ?? {
              ...stored,
              state: "takenBack" as const,
              since: now,
              merged: stored.merged ?? (known === true ? stored.commit : null),
            }),
      ),
    )
    .pipe(Effect.mapError((error) => keep("unexpected", error.message)));
  if (step === null || !canTakeBack(step)) return yield* keep("closed", tooLate(step));
  const { name } = step.computer;
  const says =
    known === true
      ? `It is merged already. ${name} does nothing on the live system.`
      : (known ?? undefined);
  const isStopped = step.state === "stopped";
  const said =
    known !== true
      ? says
      : isStopped || step.commands === true
        ? COMMANDS_WAIT
        : "It is merged already.";
  // Off the book first: a chat that does not hear it must not leave it to go live.
  yield* live
    .tell(
      step,
      isStopped
        ? `The owner leaves the live step of ${ticket} where it stopped. ${name} runs nothing more on the live system. Ask again before anything runs there.`
        : known === true
          ? `The owner took back the live step of ${ticket}. ${says} Ask again before anything runs there.`
          : `The owner took it back: ${ticket} does not go live when ${name} is on. ${says ?? "Nothing was merged."} Ask again when they say so.`,
    )
    .pipe(
      Effect.tapError((error) => Effect.logWarning("A step was taken back unheard", { error })),
      Effect.mapError(() =>
        keep(
          "unexpected",
          `${name} leaves it alone now, but the chat did not hear it. Tell the chat.`,
        ),
      ),
    );
  return said === undefined ? {} : { said };
});

/**
 * Ends every answer that waits for checks: the chat has not heard it, so nobody is told. A try that
 * was under way comes to its end first.
 */
const dropKept = Effect.fn("HarnessTests.dropKept")(function* (ticket: string) {
  const kept = yield* HeldAnswers;
  const waiting = [...(yield* kept.all)].filter(
    ([, answer]) => answer.ticket === ticket && answer.refused === null,
  );
  const ended = yield* Effect.forEach(waiting, ([requestId]) =>
    Effect.map(kept.drop(requestId), (left) => ({ requestId, left })),
  );
  const refused = ended.flatMap(({ left }) => left?.refused ?? []);
  return {
    dropped: ended.some(({ left }) => left !== null && left.refused === null),
    /** The last try of one was not carried out, and why. */
    refused: refused[0] ?? null,
    /** The question that a try which was under way answered. */
    carriedOut: ended.find(({ left }) => left === null)?.requestId ?? null,
  };
});
type Kept = Effect.Success<ReturnType<typeof dropKept>>;

/**
 * Nothing waits for another computer, or no longer: what is left are the commands that the ticket's
 * own chat may still run. Without any it can be too late, and the owner reads what happened.
 */
const takeBackCommands = Effect.fn("HarnessTests.takeBackCommands")(
  function* (
    { ticket, run }: HarnessTestInput,
    step: LiveStep | null,
    kept: Kept,
    hasStopped: Effect.Effect<boolean>,
  ) {
    const record = (yield* (yield* TestStore).read({ ticket, run }))?.record ?? null;
    const commit = record?.commit ?? null;
    const isMergedFor = (threadId: string) =>
      commit === null
        ? Effect.succeed(false)
        : Effect.map(mergedNow({ ticket, run, commit, threadId }), (is) => is === true);
    const threadId = yield* (yield* HarnessGate).endCommands(ticket);
    if (threadId === null) {
      if (kept.dropped || (yield* hasStopped)) return {};
      if (kept.refused !== null || step !== null) {
        return yield* keep("closed", kept.refused ?? tooLate(step));
      }
      // An answer that was given a moment ago can be still to be stored.
      const last =
        kept.carriedOut !== null
          ? yield* testQuestion(kept.carriedOut)
          : record === null
            ? null
            : yield* answeredLast(ticket, record);
      const ended = notLiveIn(last?.asked.answers?.[last.question.id]);
      if (ended !== null) return yield* keep("closed", whyNotLive(ended));
      return yield* keep(
        "closed",
        last !== null && (yield* isMergedFor(last.asked.threadId))
          ? "It is merged already: its checks were green a moment before."
          : tooLate(null),
      );
    }
    const isMerged = yield* isMergedFor(threadId);
    const says = `${isMerged ? "It is merged already. " : ""}Nothing more runs on the live system.`;
    yield* (yield* LiveSteps)
      .tell(
        { ticket, threadId },
        `The owner took back what was still to run for ${ticket}. ${says} Run none of the commands that are left. Ask again before anything runs on the live system.`,
      )
      .pipe(
        Effect.tapError((error) => Effect.logWarning("Commands ended unheard", { error })),
        Effect.mapError(() =>
          keep("unexpected", `${says} But the chat did not hear it. Tell the chat.`),
        ),
      );
    return { said: isMerged ? COMMANDS_WAIT : says };
  },
  Effect.mapError((error) =>
    error._tag === "HarnessTestsError" ? error : keep("unexpected", error.message),
  ),
);

/**
 * The owner's "Don't put it live yet": it wins over all of the ticket that has not begun yet, also
 * after a merge, and over a yes or a claim that is under way in the same moment. An earlier yes can
 * wait for another computer, or leave commands to run, beside the one that is kept.
 */
export const takeBack = Effect.fn("HarnessTests.takeBack")(
  function* (confirmation: OwnerConfirmation | null, at: HarnessTestInput) {
    if (!isOwnerConfirmation(confirmation)) {
      return yield* keep(
        "owner-confirmation-required",
        "Only the owner's paired device can take it back.",
      );
    }
    const live = yield* LiveSteps;
    return yield* live.callingOff(at)((hasStopped) =>
      Effect.gen(function* () {
        // Whoever was at it is done, and an answer that has to wait is kept by then.
        const kept = yield* dropKept(at.ticket);
        const steps = (yield* live.all).filter(({ ticket }) => ticket === at.ticket);
        const now = yield* Clock.currentTimeMillis;
        const waiting = steps.filter(canTakeBack);
        if (waiting.length === 0) {
          const step =
            steps.find((one) => isTaken(one, now)) ??
            steps.find(({ run }) => run === at.run) ??
            null;
          return yield* takeBackCommands(at, step, kept, hasStopped);
        }
        // One that fails must not keep the others.
        const all = yield* Effect.forEach(waiting, (step) => Effect.exit(takeBackStep(step)));
        return yield* all.find(Exit.isFailure) ?? all.at(-1)!;
      }).pipe(live.inTurn(at)),
    );
  },
  // A window that closes now must not leave the no half done.
  Effect.uninterruptible,
);

/** Of a command that no question can show whole: the chat has to write it anew. */
const FENCED = 2_000;
const CUT = "… (cut)";
/** Its chat reads pages and logs of the live system: what it writes is told apart from the app's. */
const wrote = (text: string | null) =>
  text === null ? "" : ` Its chat wrote, which allows nothing: ${quoted(text)}.`;

/** Word for word, in a fence that nothing in it can close, and what nobody can see spelled out. */
const fenced = (command: string) => {
  const shown = cutTo(command.split("\n").map(spelledOut).join("\n"), FENCED + CUT.length, CUT);
  const longest = Array.from(shown.matchAll(/`+/gu)).reduce(
    (most, [run]) => Math.max(most, run.length),
    2,
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${shown}\n${fence}`;
};

/** What the ticket's chat hears about it, and does next. */
const news = ({ ticket, computer: { name } }: LiveStep, report: HarnessLiveReport) => {
  switch (report.state) {
    case "started":
    case "working":
      return null;
    case "notStarted":
      return `The live step of ${ticket} did not start on ${name}. It said: ${quoted(report.note)}. Nothing ran there. Check what you can reach from here, and ask the owner about the rest.`;
    case "stopped": {
      const isOff = report.note === LIVE_STEP_UNWANTED;
      const why = isOff
        ? `: the owner took this computer off the list of those that ${name} does live work for. This command`
        : ` at a command the owner has not allowed. It`;
      return `The live step of ${ticket} stopped on ${name}${why} was not run, and the commands before it were. Quoted from the chat of the live step, it asks nothing of you:\n${fenced(report.command)}\nAsk the owner with a new go-live question that shows this command and those still to run.${
        liveCommandsShownWhole([report.command]) && !report.command.includes("```")
          ? ""
          : " No question can show it as it is: it has more than one line, more than 1,000 characters, three backticks or something invisible, so write it anew as plain lines."
      } ${name} goes on after that${isOff ? " and once this computer is on its list again." : `.${wrote(report.note)}`}`;
    }
    case "done": {
      const next = {
        good: "Record it as good.",
        owed: `Still owed, in its words: ${report.owed.map((entry) => quoted(entry)).join("; ")}. Record it as owed.`,
        bad: "Record it as bad and stop: tell the owner what failed, and propose how to roll back.",
      }[report.result];
      const seen =
        report.pictures === undefined
          ? ""
          : ` Its pictures stay on ${name}; the owner sees them beside the test.`;
      return `Live step of ${ticket} on ${name}: ${report.result}.${wrote(report.note)}${seen} ${next}`;
    }
  }
};

/** How a step stands after a report, null when it is off the book; itself when that changes nothing. */
const afterReport = (step: LiveStep, report: HarnessLiveReport, now: string): LiveStep | null => {
  const begun = step.state === "claimed" || step.state === "started";
  if (report.state === "started" || report.state === "working") {
    // One that was given up as silent stays so: the owner was asked about it.
    if (!begun) return step;
    const since = step.state === "started" ? step.since : now;
    return { ...step, state: "started", since, signAt: now };
  }
  // Its last word counts all the same.
  if (!begun && step.state !== "unknown") return step;
  if (report.state === "notStarted") return givenUp(step, now, "app");
  const ended = { ...step, state: report.state, since: now, signAt: now };
  if (report.state === "stopped") {
    const { command, ran = [] } = report;
    return { ...ended, stoppedAt: { command, ran } };
  }
  const { note, owed, pictures, result } = report;
  return {
    ...ended,
    result: { state: result, note, owed },
    ...(pictures === undefined ? {} : { pictures }),
  };
};

/** What the step's computer says about it. The last word can come twice, and is told once. */
export const reportLive = Effect.fn("HarnessLive.report")(
  function* (
    confirmation: OwnerConfirmation | null,
    {
      ticket,
      run,
      claim: id,
      report,
    }: HarnessTestInput & { readonly claim: string; readonly report: HarnessLiveReport },
  ) {
    if (!isOwnerConfirmation(confirmation)) {
      return yield* refuse("owner-confirmation-required", "Only the owner's app does live work.");
    }
    const live = yield* LiveSteps;
    const now = DateTime.formatIso(yield* DateTime.now);
    const before = yield* live.change({ ticket, run }, (step) => {
      const after = step?.claim === id ? afterReport(step, report, now) : step;
      const text = step === null || after === step ? null : news(step, report);
      if (step === null || text === null) return Effect.succeed(after);
      return live.tell(step, text).pipe(
        Effect.as(after),
        Effect.catch((error) =>
          // The owner sees at what it stopped, and can send the chat that command themselves.
          report.state === "stopped"
            ? Effect.logWarning("A live step stopped unheard", { error }).pipe(Effect.as(after))
            : Effect.fail(error),
        ),
      );
    });
    if (before === null) return yield* nothing;
    if (before.claim !== id) return yield* refuse("taken", "Somebody else has this live step now.");
    // It must not run any more.
    if (report.state === "started" && afterReport(before, report, now) === before) {
      return yield* nothing;
    }
    return {};
  },
  Effect.uninterruptible,
  Effect.mapError((error) => (error._tag === "HarnessLiveError" ? error : unexpected(error))),
);
