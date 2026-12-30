import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  HARNESS_TESTS_WS_METHODS,
  type HarnessTest,
  type HarnessTestChanges,
  type HarnessTestQuestion,
  type HarnessTestRow,
} from "@t3tools/contracts/harnessTests";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Stream from "effect/Stream";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createEnvironmentSubscriptionAtomFamily } from "../state/runtime.ts";
import { isWorking } from "./testCard.ts";

/** Each ticket's newest test on one computer, the last changed first. */
export type ComputerTests = ReadonlyArray<HarnessTestRow>;

export interface TestAt {
  readonly environmentId: EnvironmentId;
  readonly test: HarnessTestRow;
}

export interface AllTests {
  /** Over all computers, also what one said before it went away. */
  readonly tests: ReadonlyArray<TestAt>;
  /** The computers that have said which tests they have, some of them before they went away. */
  readonly read: ReadonlySet<EnvironmentId>;
  /**
   * Those of `read` whose tests are from before the connection was lost. They still show, but that
   * nothing waits there is not known.
   */
  readonly old: ReadonlySet<EnvironmentId>;
}

/** What one computer said, and over which connection. */
interface Told {
  readonly tests: ComputerTests;
  readonly over: RpcSession | null;
}

interface Heard {
  readonly told: Told | null;
  readonly session: RpcSession | null;
}

// A script writes the time, with any offset.
const lastChangedFirst = (a: HarnessTestRow, b: HarnessTestRow) =>
  Date.parse(b.updatedAt) - Date.parse(a.updatedAt);

/** The tests a client holds after one more message from the server. */
export function applyTests(held: ComputerTests, change: HarnessTestChanges): ComputerTests {
  const told = new Set([...change.tests.map(({ ticket }) => ticket), ...change.gone]);
  const kept = change.reset ? [] : held.filter(({ ticket }) => !told.has(ticket));
  return [...change.tests, ...kept].sort(lastChangedFirst);
}

export const testsOverComputers = (
  computers: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly tests: ComputerTests;
  }>,
): ReadonlyArray<TestAt> =>
  computers
    .flatMap(({ environmentId, tests }) => tests.map((test) => ({ environmentId, test })))
    .sort((a, b) => lastChangedFirst(a.test, b.test));

/** The test whose question waits in this chat. */
export const testOfChat = (
  tests: ReadonlyArray<TestAt>,
  { environmentId, threadId }: ScopedThreadRef,
): TestAt | null =>
  tests.find(
    (at) => at.environmentId === environmentId && at.test.question?.threadId === threadId,
  ) ?? null;

export const testOfTicket = (
  tests: ReadonlyArray<TestAt>,
  environmentId: EnvironmentId,
  ticket: string,
): TestAt | null =>
  tests.find((at) => at.environmentId === environmentId && at.test.ticket === ticket) ?? null;

/**
 * The question that an answer on this screen is given to: only while the record that shows is the
 * one the question is about. A newer one has to be read, and seen, first.
 */
export const questionOnScreen = (
  now: HarnessTestRow,
  shown: Pick<HarnessTest, "run" | "revision"> | null,
): HarnessTestQuestion | null =>
  shown !== null && shown.run === now.run && shown.revision === now.revision ? now.question : null;

/**
 * The record that was read, with how the test stands now: another computer's live step, a kept yes or
 * a refusal change that without a new record. One that is written again while it is tested has other
 * checks, so what shows stays whole until that one is read.
 */
export function testOnScreen(now: HarnessTestRow, shown: HarnessTest): HarnessTest {
  const question = questionOnScreen(now, shown);
  if (shown.run !== now.run) return { ...shown, question };
  if (shown.revision !== now.revision && (isWorking(shown) || isWorking(now))) {
    const { liveStep: _, ...record } = shown;
    return { ...record, question, ...(now.liveStep && { liveStep: now.liveStep }) };
  }
  const { revision, record } = shown;
  return {
    ...now,
    revision,
    question,
    record: record === null || now.record === null ? record : { ...record, live: now.record.live },
  };
}

export function createTestAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  from: { readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>> },
) {
  const liveTests = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:harness-tests:changes",
    subscribe: (input: Record<string, never>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const { session } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          // A computer without this list has said all it can: it is not still being read.
          const unknown = yield* Queue.unbounded<RpcSession | null>();
          const told = subscribeDynamicWithSession(
            HARNESS_TESTS_WS_METHODS.changes,
            () => Effect.succeed(input),
            {
              onDefect: () =>
                SubscriptionRef.get(session).pipe(
                  Effect.flatMap((now) => Queue.offer(unknown, Option.getOrNull(now))),
                ),
            },
          );
          return Stream.mergeAll(
            [
              told.pipe(
                Stream.map(([over, change]) => (held: Heard): Heard => ({
                  ...held,
                  told: { tests: applyTests(held.told?.tests ?? [], change), over },
                })),
              ),
              Stream.fromQueue(unknown).pipe(
                Stream.map((over) => (held: Heard): Heard => ({
                  ...held,
                  told: { tests: held.told?.tests ?? [], over },
                })),
              ),
              SubscriptionRef.changes(session).pipe(
                Stream.map((now) => (held: Heard): Heard => ({
                  ...held,
                  session: Option.getOrNull(now),
                })),
              ),
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Stream.mapAccum(
              (): Heard => ({ told: null, session: null }),
              (held, next) => {
                const heard = next(held);
                return [
                  heard,
                  heard.told === null
                    ? []
                    : [{ tests: heard.told.tests, old: heard.told.over !== heard.session }],
                ] as const;
              },
            ),
          );
        }),
      ),
  });
  const testsAtom = Atom.make((get): AllTests => {
    const read = get(from.environmentIdsAtom).flatMap((environmentId) => {
      const tests = AsyncResult.value(get(liveTests({ environmentId, input: {} })));
      return Option.isNone(tests) ? [] : [{ environmentId, ...tests.value }];
    });
    return {
      tests: testsOverComputers(read),
      read: new Set(read.map(({ environmentId }) => environmentId)),
      old: new Set(read.filter(({ old }) => old).map(({ environmentId }) => environmentId)),
    };
  }).pipe(Atom.withLabel("environment-data:harness-tests"));
  return { testsAtom };
}
