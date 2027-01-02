import { assert, it } from "@effect/vitest";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { baseLayer } from "../units/testEngine.testkit.ts";
import { HeldAnswers, layer } from "./HeldAnswers.ts";

const requestId = RuntimeRequestId.make("request:1");
const answer = { ticket: "ABC-1", run: "0a1b2c3d", label: "Works, put it live", number: 1 };
/** A server that starts; the folder is the test's. */
const start = Layer.build(layer).pipe(Effect.map((context) => Context.get(context, HeldAnswers)));
const waits = Effect.succeed({ why: null });

it.effect("tells after a restart only of an answer that still waited, and for a week at most", () =>
  Effect.gen(function* () {
    const other = RuntimeRequestId.make("request:2");
    const afterStart = Effect.scoped(
      Effect.flatMap(start, (held) => held.all).pipe(
        Effect.map((all) => [requestId, other].map((id) => all.get(id)?.refused)),
      ),
    );
    yield* Effect.gen(function* () {
      const held = yield* start;
      yield* held.hold(requestId, answer, Effect.fail({ message: "It has conflicts." }));
      yield* TestClock.adjust("20 seconds");
      assert.strictEqual((yield* held.all).get(requestId)?.refused, "It has conflicts.");
      yield* held.hold(other, answer, waits);
    }).pipe(Effect.scoped);
    const restarted = "Resolver was restarted while your OK waited for the checks. Answer again.";
    yield* TestClock.adjust("6 days");
    assert.deepStrictEqual(yield* afterStart, [undefined, restarted]);
    yield* TestClock.adjust("1 day");
    assert.deepStrictEqual(yield* afterStart, [undefined, undefined]);
  }).pipe(Effect.provide(baseLayer("harness-held-answers-"))),
);

it.effect("neither is left half done when who called goes away meanwhile", () =>
  Effect.gen(function* () {
    const held = yield* start;
    const trying = yield* Deferred.make<void>();
    const goesOn = yield* Deferred.make<void>();
    let tries = 0;
    const carryOut = Effect.sync(() => (tries += 1)).pipe(
      Effect.andThen(Deferred.succeed(trying, undefined)),
      Effect.andThen(Deferred.await(goesOn)),
      Effect.as({ why: null }),
    );
    const gone = Effect.fnUntraced(function* <A>(calling: Effect.Effect<A>) {
      const caller = yield* Effect.forkChild(calling, { startImmediately: true });
      return yield* Effect.forkChild(Fiber.interrupt(caller), { startImmediately: true });
    });
    // Its file is still being written.
    yield* Fiber.join(yield* gone(held.hold(requestId, answer, carryOut)));
    yield* TestClock.adjust("20 seconds");
    yield* Deferred.await(trying);
    const dropping = yield* gone(held.drop(requestId));
    yield* Deferred.succeed(goesOn, undefined);
    yield* Fiber.join(dropping);
    assert.strictEqual((yield* held.all).size, 0);
    yield* TestClock.adjust("1 hour");
    assert.strictEqual(tries, 1);
  }).pipe(Effect.scoped, Effect.provide(baseLayer("harness-held-answers-"))),
);

it.effect("a try that breaks ends the wait and says so, and what ended is not taken back", () =>
  Effect.gen(function* () {
    const held = yield* start;
    yield* held.hold(requestId, answer, Effect.die("broken"));
    yield* TestClock.adjust("20 seconds");
    const refused = "It could not be carried out. Answer again.";
    assert.strictEqual((yield* held.all).get(requestId)?.refused, refused);
    assert.strictEqual((yield* held.drop(requestId))?.refused, refused);
    assert.isNull(yield* held.drop(requestId));
  }).pipe(Effect.scoped, Effect.provide(baseLayer("harness-held-answers-"))),
);

it.effect("carries out nothing that was taken back before the wait had begun", () =>
  Effect.gen(function* () {
    const held = yield* start;
    let tries = 0;
    const holding = yield* Effect.forkChild(
      held.hold(
        requestId,
        answer,
        Effect.sync(() => ((tries += 1), null)),
      ),
      { startImmediately: true },
    );
    // Shown already, and its file is still being written.
    assert.isTrue((yield* held.all).has(requestId));
    assert.isNull((yield* held.drop(requestId))?.refused);
    yield* Fiber.join(holding);
    yield* TestClock.adjust("3 hours");
    assert.strictEqual(tries, 0);
    assert.strictEqual((yield* held.all).size, 0);
  }).pipe(Effect.scoped, Effect.provide(baseLayer("harness-held-answers-"))),
);

it.effect.each([
  ["is through", null, undefined],
  [
    "still runs",
    { why: null },
    "Its checks still ran after 2 hours. Answer again once they are green.",
  ],
  [
    "can't be asked",
    { why: "github.com did not answer in time." },
    "It did not go live within 2 hours. github.com did not answer in time. Answer again.",
  ],
] as const)("after a long sleep of the computer looks once before it gives up: it %s", (row) =>
  Effect.gen(function* () {
    const [, waits, refused] = row;
    const held = yield* start;
    const clock = yield* Clock.Clock;
    let slept = 0;
    const millis = () => clock.currentTimeMillisUnsafe() + slept;
    const wall: Clock.Clock = {
      currentTimeMillisUnsafe: millis,
      currentTimeMillis: Effect.sync(millis),
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
      currentTimeNanos: clock.currentTimeNanos,
      monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: clock.monotonicTimeNanos,
      sleep: (duration) => clock.sleep(duration),
    };
    let tries = 0;
    yield* held
      .hold(
        requestId,
        answer,
        Effect.sync(() => ((tries += 1), waits)),
      )
      .pipe(Effect.provideService(Clock.Clock, wall));
    slept = 3 * 3_600_000;
    yield* TestClock.adjust("20 seconds");
    assert.strictEqual(tries, 1);
    assert.strictEqual((yield* held.all).get(requestId)?.refused, refused);
    yield* TestClock.adjust("1 hour");
    assert.strictEqual(tries, 1);
  }).pipe(Effect.scoped, Effect.provide(baseLayer("harness-held-answers-"))),
);

it.effect(
  "gives an answer again every 20 seconds until its checks are through, for 2 hours at most",
  () =>
    Effect.gen(function* () {
      const held = yield* HeldAnswers;
      let tries = 0;
      yield* held.hold(
        requestId,
        answer,
        Effect.sync(() => ((tries += 1) < 4 ? { why: null } : null)),
      );
      yield* TestClock.adjust("59 seconds");
      assert.strictEqual(tries, 2);
      assert.deepInclude((yield* held.all).get(requestId), { ...answer, refused: null });
      yield* TestClock.adjust("1 hour");
      assert.strictEqual(tries, 4);
      assert.strictEqual((yield* held.all).size, 0);

      // Checks that never end: the owner is told, and nothing is merged hours later.
      yield* held.hold(
        requestId,
        answer,
        Effect.sync(() => ((tries += 1), { why: null })),
      );
      yield* TestClock.adjust("119 minutes");
      assert.isNull((yield* held.all).get(requestId)?.refused);
      yield* TestClock.adjust("1 minute");
      assert.include((yield* held.all).get(requestId)?.refused, "still ran after 2 hours");
      const last = tries;
      yield* TestClock.adjust("1 hour");
      assert.strictEqual(tries, last);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(baseLayer("harness-held-answers-"))))),
);
