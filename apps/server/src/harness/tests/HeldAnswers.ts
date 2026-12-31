import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { HarnessTestInput, type HarnessTestQuestion } from "@t3tools/contracts/harnessTests";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { jsonState } from "../units/jsonState.ts";
import type { GoesInto } from "./goesInto.ts";

// The owner's answers that wait for the checks of a pull request. The question itself stays open
// meanwhile. Which answer waited is kept in this process only, so nothing on disk can give one; the
// disk only knows that one did, for the owner who is asked again after a restart.

const LOOK_AGAIN = "20 seconds";
const GIVES_UP = Duration.toMillis("2 hours");
const FORGOTTEN = Duration.toMillis("7 days");
/** `why`: what it still waited for, when that were not its checks. */
const tooLong = (why: string | null) =>
  why === null
    ? "Its checks still ran after 2 hours. Answer again once they are green."
    : `It did not go live within 2 hours. ${why} Answer again.`;
const RESTARTED = "Resolver was restarted while your OK waited for the checks. Answer again.";

const Waited = Schema.Struct({
  ...HarnessTestInput.fields,
  requestId: RuntimeRequestId,
  since: Schema.String,
});

export interface HeldAnswer extends HarnessTestInput {
  readonly label: string;
  /** The pull request whose checks run. */
  readonly number: number;
  readonly since: string;
  /** It was not carried out, and why. */
  readonly refused: string | null;
}

export class HeldAnswers extends Context.Service<
  HeldAnswers,
  {
    readonly all: Effect.Effect<ReadonlyMap<RuntimeRequestId, HeldAnswer>>;
    /**
     * Gives the answer again until its checks are through: `carryOut` does all that the first try
     * did. It answers null once that is done; otherwise it waits on, with `why` when its host could
     * not be asked.
     */
    readonly hold: <E extends { readonly message: string }>(
      requestId: RuntimeRequestId,
      answer: Omit<HeldAnswer, "since" | "refused">,
      carryOut: Effect.Effect<{ readonly why: string | null } | null, E>,
    ) => Effect.Effect<void>;
    /**
     * Ends the wait: the owner answers anew, or takes the answer back. A try that has begun comes to
     * its end first. Answers how it stood then; null when nothing waited any more.
     */
    readonly drop: (requestId: RuntimeRequestId) => Effect.Effect<HeldAnswer | null>;
    readonly changes: Stream.Stream<void>;
    /**
     * What the owner was shown for each question when they first got it. An agent can write another
     * record any time after that, and the app draws it without a word.
     */
    readonly shown: Pick<Map<RuntimeRequestId, GoesInto>, "get" | "has" | "set">;
  }
>()("t3/harness/tests/HeldAnswers") {}

/** What the question's card shows of it. */
export const heldShown = (
  answer: HeldAnswer | undefined,
): Pick<HarnessTestQuestion, "held" | "refused"> =>
  answer === undefined
    ? {}
    : answer.refused === null
      ? { held: { label: answer.label, since: answer.since } }
      : { refused: answer.refused };

const make = Effect.gen(function* () {
  const store = yield* jsonState("harness-held-answers.json", Schema.Array(Waited), []);
  const started = yield* Clock.currentTimeMillis;
  const before = yield* store.read.pipe(
    Effect.catch((error) =>
      Effect.logWarning("Which answers waited could not be read", { error }).pipe(Effect.as([])),
    ),
  );
  const book = yield* SubscriptionRef.make<ReadonlyMap<RuntimeRequestId, HeldAnswer>>(
    new Map(
      before
        .filter(({ since }) => started - Date.parse(since) < FORGOTTEN)
        .map(({ requestId, ...test }) => [
          requestId,
          { ...test, label: "", number: 0, refused: RESTARTED },
        ]),
    ),
  );
  const waits = yield* FiberMap.make<RuntimeRequestId>();
  const put = Effect.fnUntraced(function* (requestId: RuntimeRequestId, answer: HeldAnswer | null) {
    yield* SubscriptionRef.update(book, (known) => {
      const after = new Map(known);
      if (answer === null) after.delete(requestId);
      else after.set(requestId, answer);
      return after;
    });
    yield* store
      .update((stored) => {
        const others = stored.filter((entry) => entry.requestId !== requestId);
        const waiting =
          answer === null || answer.refused !== null
            ? []
            : [{ ticket: answer.ticket, run: answer.run, requestId, since: answer.since }];
        return Effect.succeed([undefined, [...others, ...waiting]] as const);
      })
      .pipe(Effect.ignore({ log: "Warn" }));
  });

  return HeldAnswers.of({
    shown: new Map(),
    all: SubscriptionRef.get(book),
    // Neither is left half done by a window that closes: the owner would read what is not so.
    hold: Effect.fn("HeldAnswers.hold")(function* (requestId, answer, carryOut) {
      const from = yield* DateTime.now;
      const held: HeldAnswer = { ...answer, since: DateTime.formatIso(from), refused: null };
      const refuse = (refused: string) => put(requestId, { ...held, refused });
      yield* put(requestId, held);
      /** Whether it waits on. What came of a try is in the book before anybody can end the wait. */
      const next = Effect.gen(function* () {
        // Taken back while the wait was still being written down.
        if ((yield* SubscriptionRef.get(book)).get(requestId) !== held) return false;
        const waitsFor = yield* carryOut;
        if (waitsFor === null) {
          yield* put(requestId, null);
          return false;
        }
        // Only after a look: the computer can have slept all the while.
        const waited = (yield* Clock.currentTimeMillis) - DateTime.toEpochMillis(from);
        if (waited < GIVES_UP) return true;
        yield* refuse(tooLong(waitsFor.why));
        return false;
      }).pipe(
        Effect.catch((error) => refuse(error.message).pipe(Effect.as(false))),
        Effect.catchCause((cause) =>
          Effect.logError("A kept answer could not be carried out", { cause }).pipe(
            Effect.andThen(refuse("It could not be carried out. Answer again.")),
            Effect.as(false),
          ),
        ),
        Effect.uninterruptible,
      );
      yield* FiberMap.run(
        waits,
        requestId,
        next.pipe(Effect.delay(LOOK_AGAIN), Effect.repeat({ while: (waitsOn) => waitsOn })),
      );
    }, Effect.uninterruptible),
    drop: Effect.fn("HeldAnswers.drop")(function* (requestId) {
      yield* FiberMap.remove(waits, requestId);
      const left = (yield* SubscriptionRef.get(book)).get(requestId) ?? null;
      if (left !== null) yield* put(requestId, null);
      return left;
    }, Effect.uninterruptible),
    changes: SubscriptionRef.changes(book).pipe(Stream.drop(1), Stream.as(undefined)),
  });
});

export const layer = Layer.effect(HeldAnswers, make);
