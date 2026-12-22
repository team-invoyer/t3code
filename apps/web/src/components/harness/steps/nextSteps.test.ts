import { assert, describe, it } from "@effect/vitest";
import type { HarnessNextSteps } from "@t3tools/contracts/harnessSessions";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { chatStep } from "../../../../test/chatSteps";
import { followSteps } from "./nextSteps";

describe("the steps a client holds", () => {
  it.effect("are worth what the connection makes of them", () =>
    Effect.gen(function* () {
      const session = yield* SubscriptionRef.make(Option.none<string>());
      const changes = yield* Queue.unbounded<readonly [string, HarnessNextSteps]>();
      const heard = yield* Queue.unbounded<string>();
      yield* Effect.forkScoped(
        Stream.runForEach(
          followSteps(SubscriptionRef.changes(session), Stream.fromQueue(changes)),
          ({ steps, answer }) => Queue.offer(heard, `${answer} ${steps.size}`),
        ),
      );
      const says = (expected: string) =>
        Queue.take(heard).pipe(Effect.map((actual) => assert.strictEqual(actual, expected)));
      const tell = (from: string) =>
        Queue.offer(changes, [
          from,
          { reset: true, steps: [chatStep("merge", { kind: "done" })], gone: [] },
        ]);

      yield* says("reading 0");
      yield* SubscriptionRef.set(session, Option.some("first"));
      yield* says("reading 0");
      yield* TestClock.adjust("15 seconds");
      yield* says("silent 0");
      yield* tell("first");
      yield* says("told 1");
      yield* SubscriptionRef.set(session, Option.none());
      yield* says("lost 1");
      // A server that restarted may have nothing to say yet: what it told before is old.
      yield* SubscriptionRef.set(session, Option.some("second"));
      yield* says("reading 1");
      yield* tell("second");
      yield* says("told 1");
      // Told in time, it is not called silent later.
      yield* TestClock.adjust("15 seconds");
      yield* says("told 1");
    }).pipe(Effect.scoped),
  );
});
