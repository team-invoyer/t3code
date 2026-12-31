import { type EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_LIVE_SIGN_SECONDS } from "@t3tools/contracts/harnessLive";
import {
  HarnessTestInput,
  type HarnessTestLive,
  HarnessTestLiveNeed,
  HarnessTestLiveResult,
  HarnessTestLiveStep,
  HarnessTestRecord,
  HarnessTestRun,
} from "@t3tools/contracts/harnessTests";
import { HarnessNamedComputer } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import type { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { chatToTell } from "../tickets/chatToTell.ts";
import { HarnessEngine, type HarnessEngineError } from "../units/HarnessEngine.ts";
import { type HarnessStateError, jsonState } from "../units/jsonState.ts";
import type { LiveComputer } from "./liveWay.ts";

// The ticket server's book of what the computer for live work has to do, one step per test. It
// says how far a step is; whether the owner allowed it is read from their answer every time.

export const LiveStep = Schema.Struct({
  ...HarnessTestInput.fields,
  commit: Schema.String,
  /** The answer that hands it out. */
  requestId: RuntimeRequestId,
  answeredAt: Schema.String,
  computer: HarnessNamedComputer,
  part: Schema.Literals(["all", "owed"]),
  /** The tested commit is merged when the computer takes the step. */
  merge: Schema.Boolean,
  merged: Schema.NullOr(Schema.String),
  /** The owner allowed commands on the live system with it. */
  commands: Schema.optionalKey(Schema.Literal(true)),
  /**
   * What the record said when the owner answered: an agent can write another one afterwards. A
   * step from before this was kept has none of it.
   */
  job: Schema.optionalKey(
    Schema.Struct({
      title: Schema.String,
      repo: Schema.NullOr(Schema.String),
      /** The branch it goes into. */
      base: Schema.NullOr(Schema.String),
      /** Which one it is, and where. Absent in a step from before these were kept. */
      pullRequest: Schema.optionalKey(HarnessTestRecord.fields.pullRequest),
      place: Schema.optionalKey(
        Schema.NullOr(Schema.Struct({ host: Schema.String, repository: Schema.String })),
      ),
      goesLive: Schema.NullOr(Schema.String),
      checks: Schema.Array(Schema.String),
      needs: Schema.Array(HarnessTestLiveNeed),
    }),
  ),
  /** The record on that computer with the pictures of its check, once it is over. */
  pictures: Schema.optionalKey(HarnessTestRun),
  /** The chat that asked. */
  threadId: Schema.String,
  state: Schema.Literals([
    "waiting",
    "claimed",
    "started",
    "stopped",
    "unknown",
    "done",
    /**
     * Nobody runs it: the owner said no to it, or it could not go on. Kept: it is their last word on
     * the test, or its commands still wait.
     */
    "takenBack",
  ]),
  /** With `takenBack`: the app gave it up, the owner never said so. */
  byApp: Schema.optionalKey(Schema.Literal(true)),
  /** The command nobody allowed that it came to, and its own ones that ran before. */
  stoppedAt: Schema.optionalKey(HarnessTestLiveStep.fields.stoppedAt.schema),
  /** How it went by its computer's own word; the record says so only once its chat wrote it. */
  result: Schema.optionalKey(
    Schema.Struct({
      state: HarnessTestLiveResult,
      note: Schema.NullOr(Schema.String),
      owed: Schema.Array(Schema.String),
    }),
  ),
  claim: Schema.NullOr(Schema.String),
  since: Schema.String,
  /** The last sign of life. */
  signAt: Schema.String,
});
export type LiveStep = typeof LiveStep.Type;

const SIGN_LOST = Duration.toMillis(Duration.seconds(3 * HARNESS_LIVE_SIGN_SECONDS));
/** A claim that nobody started, and a step that began, both without a word for this long. */
const SILENT = Duration.toMillis("10 minutes");
/** How long a server that has just started says nothing about the computer for live work. */
export const FIRST_SIGN_WITHIN = Context.Reference<Duration.Input>(
  "t3/harness/tests/LiveSteps/FIRST_SIGN_WITHIN",
  { defaultValue: () => "90 seconds" },
);
const OK_LASTS = Duration.toMillis("7 days");
const FORGOTTEN = Duration.toMillis("90 days");
const LOOK_AGAIN = "15 seconds";

type OfTicket = Pick<HarnessTestInput, "ticket">;

export class LiveSteps extends Context.Service<
  LiveSteps,
  {
    /** The computer for live work; null when it is this one, or none is set. */
    readonly computer: Effect.Effect<LiveComputer | null>;
    /** Whether that computer takes this one's tickets, by the owner's list. */
    readonly takesUs: Effect.Effect<boolean>;
    /**
     * The computers that give signs of life, by themselves or at a step of theirs. Undefined as
     * long as one that gave none had no time for it yet.
     */
    readonly alive: Effect.Effect<(step: LiveStep) => boolean | undefined>;
    /** Its app called. */
    readonly signed: (computer: EnvironmentId) => Effect.Effect<void>;
    readonly at: (test: HarnessTestInput) => Effect.Effect<LiveStep | null>;
    readonly all: Effect.Effect<ReadonlyArray<LiveStep>>;
    /**
     * The one way to change a test's step. `edit` gets it as it is stored now and answers how it
     * is from then on; null is none. What the chat hears of the change is said in `edit`: when that
     * fails, the step stays as it was. Answers what was stored before.
     */
    readonly change: <E, R>(
      test: HarnessTestInput,
      edit: (step: LiveStep | null) => Effect.Effect<LiveStep | null, E, R>,
    ) => Effect.Effect<LiveStep | null, E | HarnessStateError, R>;
    /** For one ticket, handing a step out and answering exclude each other: `busy` for the later. */
    readonly alone: <B>(
      test: OfTicket,
      busy: B,
    ) => <A, E, R>(act: Effect.Effect<A, E, R>) => Effect.Effect<A, E | B, R>;
    /** The same for the owner's no, which is never refused: it waits until whoever is at it is done. */
    readonly inTurn: (
      test: OfTicket,
    ) => <A, E, R>(act: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** How many noes there were: a yes or a claim remembers it before it does anything. */
    readonly noes: (test: OfTicket) => Effect.Effect<number>;
    /**
     * The owner's no, which `act` carries out: whatever began before it is over begins no merge and
     * no command. It is about the ticket, for an agent can write another test of it any time. `act`
     * hears whether that stopped somebody.
     */
    readonly callingOff: (
      test: OfTicket,
    ) => <A, E, R>(
      act: (hasStopped: Effect.Effect<boolean>) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /**
     * Whether a no came since `noes`. Asked right before a merge, before commands are handed out and
     * before an answer is kept; who hears yes stops there.
     */
    readonly isCalledOff: (test: OfTicket, noes: number) => Effect.Effect<boolean>;
    /** Says something about a step in the ticket's chat, as the app. */
    readonly tell: (
      step: Pick<LiveStep, "ticket" | "threadId">,
      text: string,
    ) => Effect.Effect<void, HarnessEngineError>;
    /** After every change of a step, the setting or whether the computer is on. */
    readonly changes: Stream.Stream<void>;
  }
>()("t3/harness/tests/LiveSteps") {}

const sameTest = (left: HarnessTestInput, right: HarnessTestInput) =>
  left.ticket === right.ticket && left.run === right.run;
const ago = (now: number, at: string) => now - Date.parse(at);
const isSilent = (step: LiveStep, now: number) =>
  step.state === "started" && ago(now, step.signAt) > SILENT;

/** Whether somebody may take it now: nobody has it, or whoever took it never started. */
export const isFree = (step: LiveStep, now: number) =>
  step.state === "waiting" || (step.state === "claimed" && ago(now, step.signAt) > SILENT);

/** Whether its computer is at it, or may begin any moment. */
export const isTaken = (step: LiveStep, now: number) =>
  (step.state === "claimed" || step.state === "started") && !isFree(step, now);

/** An OK does not wait for ever: by then nobody remembers what it was given for. */
export const isTooOld = (step: LiveStep, now: number) =>
  step.part === "all" && isFree(step, now) && ago(now, step.answeredAt) > OK_LASTS;

const waitsToMerge = ({ merge, merged }: LiveStep) => merge && merged === null;

/**
 * Whether the owner can still say no to it: something of it would change the live system, and it has
 * not begun there. A computer that took it says so before it runs anything. Without a merge and
 * commands its computer only looks.
 */
export const canTakeBack = (step: LiveStep) =>
  step.state === "waiting"
    ? waitsToMerge(step) || step.commands === true
    : step.state === "stopped" || (step.state === "claimed" && step.commands === true);

/** It is merged, and commands of the owner's OK have not all run, as far as anybody knows. */
const hasCommandsLeft = ({ commands, merged, state }: LiveStep) =>
  merged !== null &&
  (state === "stopped" || (commands === true && state !== "done" && state !== "takenBack"));

/** How a step is kept once nobody goes on with it; null when nothing of it is left to do. */
export const givenUp = (step: LiveStep, since: string, by: "app" | "owner"): LiveStep | null =>
  hasCommandsLeft(step)
    ? {
        ...step,
        state: "takenBack",
        ...(by === "app" ? { byApp: true } : {}),
        commands: true,
        since,
        signAt: since,
      }
    : null;

export const tooOld = ({ ticket, computer, merge, merged }: LiveStep) =>
  merge && merged === null
    ? `The owner's OK for ${ticket} is older than 7 days, and ${computer.name} was not on since. Nothing was merged. Take main in, test it again and ask again.`
    : `${ticket} is merged, but ${computer.name} was not on for its live step, and the owner's OK for it is older than 7 days. Check what you can reach from here and ask the owner about the rest.`;

/** How a step stands for the owner; what the record says of it is said there. */
export function liveStepShown(
  step: LiveStep | undefined,
  record: Pick<HarnessTestRecord, "live"> | null,
  alive: (step: LiveStep) => boolean | undefined,
): HarnessTestLiveStep | undefined {
  if (step === undefined || step.state === "takenBack") return undefined;
  const { computer, state, since, ticket, pictures: run } = step;
  if (state === "done") {
    if (run === undefined) return undefined;
    const pictures = { environmentId: computer.environmentId, ticket, run };
    return { computer: computer.name, state, since, pictures };
  }
  if (step.part === "owed" && step.state === "waiting" && record?.live?.state !== "owed") {
    return undefined;
  }
  const on = alive(step);
  return {
    computer: computer.name,
    state: state === "claimed" || state === "started" ? "running" : state,
    since,
    ...(on === undefined ? {} : { on }),
    ...(hasCommandsLeft(step) ? { commands: true } : {}),
    ...(state === "stopped" && step.stoppedAt !== undefined ? { stoppedAt: step.stoppedAt } : {}),
    ...(!canTakeBack(step)
      ? {}
      : waitsToMerge(step)
        ? { canTakeBack: true }
        : { canStopCommands: true }),
  };
}

/** Somebody looked at the live version, so nothing of it waits, whatever the owner said before. */
export const isLiveChecked = (live: HarnessTestLive | null): boolean =>
  live?.state === "good" || live?.state === "bad";

/**
 * It is merged, and nobody goes on with its commands on the live system: until somebody ran them
 * after all, nothing more of it is live than the merge.
 */
export const commandsWait = (step: LiveStep | undefined, live: HarnessTestLive | null): boolean =>
  step?.state === "takenBack" &&
  step.commands === true &&
  step.merged !== null &&
  !isLiveChecked(live);

/** The same while another computer still has them to run: only the merge is live. */
export const onlyMerged = (step: LiveStep | undefined, live: HarnessTestLive | null): boolean =>
  commandsWait(step, live) || (step !== undefined && hasCommandsLeft(step) && !isLiveChecked(live));

/** How the live version was checked last, by the record or by the other computer's own word. */
export const liveCheckOf = (
  step: LiveStep | undefined,
  live: HarnessTestLive | null,
): HarnessTestLive | null =>
  step?.state !== "done" ||
  step.result === undefined ||
  (live !== null && live.at !== null && Date.parse(live.at) >= Date.parse(step.since))
    ? live
    : { ...step.result, from: step.computer.name, at: step.since };

const make = Effect.gen(function* () {
  const store = yield* jsonState("harness-live-steps.json", Schema.Array(LiveStep), []);
  const settings = yield* ServerSettingsService;
  const own = yield* (yield* ServerEnvironment).getEnvironmentId;
  const engine = yield* HarnessEngine;
  const chats = yield* Effect.context<ThreadManagementService | HarnessEngine>();
  const book = yield* SubscriptionRef.make(
    yield* store.read.pipe(
      Effect.tapError((error) => Effect.logError("The live steps could not be read", { error })),
      // Without its book this server hands nothing out, and what it had is not started again.
      Effect.orElseSucceed((): ReadonlyArray<LiveStep> => []),
    ),
  );
  /** The computer whose app calls, and when it last did. */
  const sign = yield* SubscriptionRef.make<{ readonly from: string; readonly at: number } | null>(
    null,
  );

  /** The server has just started: that nobody gave a sign means nothing yet. */
  const listens = yield* SubscriptionRef.make(true);
  const firstSignWithin = yield* FIRST_SIGN_WITHIN;

  /** The book follows the file in the order of the writes. */
  const one = yield* Semaphore.make(1);
  const change = <E, R>(
    test: HarnessTestInput,
    edit: (step: LiveStep | null) => Effect.Effect<LiveStep | null, E, R>,
  ) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const { before, kept, isSame } = yield* store.update((steps) => {
        const before = steps.find((step) => sameTest(step, test)) ?? null;
        return Effect.map(edit(before), (after) => {
          const isSame = after === before;
          const others = steps.filter(
            (step) => !sameTest(step, test) && ago(now, step.since) < FORGOTTEN,
          );
          const kept = isSame ? steps : after === null ? others : [...others, after];
          return [{ before, kept, isSame }, kept] as const;
        });
      });
      if (!isSame) yield* SubscriptionRef.set(book, kept);
      return before;
    }).pipe(Effect.uninterruptible, one.withPermits(1), Effect.withSpan("LiveSteps.change"));

  /** Who is at a ticket, and hears when it is done. */
  const taken = new Map<string, Deferred.Deferred<void>>();
  const take = <A, E, R>(ticket: string, act: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const done = Deferred.makeUnsafe<void>();
      taken.set(ticket, done);
      return Effect.ensuring(
        act,
        Effect.suspend(() => {
          taken.delete(ticket);
          return Deferred.succeed(done, undefined);
        }),
      );
    });
  const alone =
    <B>({ ticket }: OfTicket, busy: B) =>
    <A, E, R>(act: Effect.Effect<A, E, R>) =>
      Effect.suspend((): Effect.Effect<A, E | B, R> =>
        taken.has(ticket) ? Effect.fail(busy) : take(ticket, act),
      );
  const inTurn =
    ({ ticket }: OfTicket) =>
    <A, E, R>(act: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.suspend(() => {
        const other = taken.get(ticket);
        return other === undefined
          ? take(ticket, act)
          : Effect.andThen(Deferred.await(other), inTurn({ ticket })(act));
      });

  /** `open`: two windows can say no at once. `stopped`: the last no that somebody stopped at. */
  const off = new Map<string, { noes: number; open: number; stopped: number }>();
  const callingOff =
    ({ ticket }: OfTicket) =>
    <A, E, R>(act: (hasStopped: Effect.Effect<boolean>) => Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const at = off.get(ticket) ?? { noes: 0, open: 0, stopped: 0 };
        off.set(ticket, at);
        const own = ++at.noes;
        at.open += 1;
        return Effect.ensuring(
          act(Effect.sync(() => at.stopped >= own)),
          Effect.sync(() => void (at.open -= 1)),
        );
      });

  const tell = Effect.fn("LiveSteps.tell")(function* (
    { ticket, threadId }: Pick<LiveStep, "ticket" | "threadId">,
    text: string,
  ) {
    const to = yield* chatToTell(ticket, threadId).pipe(Effect.provideContext(chats));
    yield* engine
      .sendMessage({ threadId: to, text, kind: "liveStep" })
      .pipe(Effect.retry({ times: 1 }));
  });

  /** What time alone decides: an OK that got too old, a step that went silent. */
  const look = Effect.fn("LiveSteps.look")(function* (step: LiveStep) {
    const now = yield* Clock.currentTimeMillis;
    const isDue = (stored: LiveStep) => isTooOld(stored, now) || isSilent(stored, now);
    if (!isDue(step) || taken.has(step.ticket)) return;
    yield* change(step, (stored): Effect.Effect<LiveStep | null, HarnessEngineError> => {
      if (stored === null || !isDue(stored)) return Effect.succeed(stored);
      const since = DateTime.formatIso(DateTime.makeUnsafe(now));
      if (isTooOld(stored, now)) {
        return tell(stored, tooOld(stored)).pipe(Effect.as(givenUp(stored, since, "app")));
      }
      return tell(
        stored,
        `The live step of ${stored.ticket} began on ${stored.computer.name} and went silent: it is not known whether it ran. Nobody starts it again. Look at the live version from here, record it as bad with that reason, and ask the owner how to go on.`,
      ).pipe(Effect.as({ ...stored, state: "unknown", since }));
    });
  });

  yield* forkParked(SubscriptionRef.set(listens, false).pipe(Effect.delay(firstSignWithin)));
  yield* forkParked(
    Effect.gen(function* () {
      yield* Effect.sleep(LOOK_AGAIN);
      const [steps, last] = [yield* SubscriptionRef.get(book), yield* SubscriptionRef.get(sign)];
      yield* Effect.forEach(steps, (step) =>
        look(step).pipe(
          Effect.catch((error) => Effect.logWarning("A live step was not looked at", { error })),
        ),
      );
      const now = yield* Clock.currentTimeMillis;
      if (last !== null && now - last.at >= SIGN_LOST) yield* SubscriptionRef.set(sign, null);
    }).pipe(Effect.forever),
  );

  const chosen = settings.getSettings.pipe(
    Effect.map(({ harnessLiveComputer }) => harnessLiveComputer),
    Effect.catch((error) =>
      Effect.logWarning("The computer for live work is unread", { error }).pipe(Effect.as(null)),
    ),
  );
  return LiveSteps.of({
    takesUs: Effect.map(
      chosen,
      (computer) => computer?.takesFrom.some(({ environmentId }) => environmentId === own) === true,
    ),
    computer: chosen.pipe(
      Effect.flatMap((computer) =>
        computer === null || computer.environmentId === own
          ? Effect.succeed(null)
          : Effect.gen(function* () {
              const last = yield* SubscriptionRef.get(sign);
              const isSilent = (yield* SubscriptionRef.get(listens)) ? undefined : false;
              return { ...computer, on: last?.from === computer.environmentId || isSilent };
            }),
      ),
    ),
    alive: Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const last = yield* SubscriptionRef.get(sign);
      const isSilent = (yield* SubscriptionRef.get(listens)) ? undefined : false;
      return (step: LiveStep) =>
        last?.from === step.computer.environmentId ||
        (isTaken(step, now) && ago(now, step.signAt) < SIGN_LOST) ||
        isSilent;
    }),
    signed: Effect.fnUntraced(function* (computer) {
      yield* SubscriptionRef.set(sign, {
        from: computer,
        at: yield* Clock.currentTimeMillis,
      });
    }),
    at: (test) =>
      Effect.map(
        SubscriptionRef.get(book),
        (steps) => steps.find((step) => sameTest(step, test)) ?? null,
      ),
    all: SubscriptionRef.get(book),
    change,
    alone,
    inTurn,
    callingOff,
    noes: ({ ticket }) => Effect.sync(() => off.get(ticket)?.noes ?? 0),
    isCalledOff: ({ ticket }, noes) =>
      Effect.sync(() => {
        const at = off.get(ticket);
        if (at === undefined || (at.open === 0 && at.noes === noes)) return false;
        at.stopped = at.noes;
        return true;
      }),
    tell,
    changes: Stream.mergeAll(
      [
        SubscriptionRef.changes(listens).pipe(Stream.drop(1), Stream.as(undefined)),
        SubscriptionRef.changes(book).pipe(Stream.drop(1), Stream.as(undefined)),
        SubscriptionRef.changes(sign).pipe(
          Stream.map((last) => last?.from ?? null),
          Stream.changes,
          Stream.drop(1),
          Stream.as(undefined),
        ),
        settings.streamChanges.pipe(
          Stream.map(({ harnessLiveComputer: computer }) =>
            computer === null
              ? ""
              : [
                  computer.environmentId,
                  computer.name,
                  ...computer.takesFrom.map(({ environmentId }) => environmentId),
                ].join("\n"),
          ),
          Stream.changes,
          Stream.as(undefined),
        ),
      ],
      { concurrency: "unbounded" },
    ),
  });
});

export const layer = Layer.effect(LiveSteps, make);
