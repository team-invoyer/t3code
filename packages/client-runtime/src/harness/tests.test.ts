import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_TESTS_WS_METHODS,
  type HarnessTestChanges,
  type HarnessTest,
  type HarnessTestRow,
} from "@t3tools/contracts/harnessTests";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  PrimaryConnectionTarget,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  applyTests,
  createTestAtoms,
  questionOnScreen,
  testOfChat,
  testOfTicket,
  testOnScreen,
  testsOverComputers,
} from "./tests.ts";

const MAC_A = EnvironmentId.make("mac-a");
const MAC_B = EnvironmentId.make("mac-b");

const row = (ticket: string, updatedAt: string, asked?: string): HarnessTestRow => ({
  ticket,
  run: "3f9a2c1e",
  state: asked === undefined ? "testing" : "ready",
  updatedAt,
  revision: `${ticket} ${updatedAt}`,
  question:
    asked === undefined
      ? null
      : {
          kind: "test-ok",
          threadId: ThreadId.make(asked),
          requestId: RuntimeRequestId.make(`${asked}-request`),
          askedAt: updatedAt,
          text: "Works?",
          options: ["Works, put it live", "Not right"],
        },
  record: null,
});
const change = (rest: Partial<HarnessTestChanges>): HarnessTestChanges => ({
  reset: false,
  tests: [],
  gone: [],
  ...rest,
});
const tickets = (tests: ReadonlyArray<HarnessTestRow>) => tests.map(({ ticket }) => ticket);

describe("the tests a client holds", () => {
  const held = applyTests(
    [],
    change({
      reset: true,
      tests: [row("ABC-1", "2026-12-29T10:00:00Z"), row("ABC-2", "2026-12-29T11:00:00Z")],
    }),
  );

  it("change one by one, and start over after a reset", () => {
    expect(tickets(held)).toEqual(["ABC-2", "ABC-1"]);
    const later = applyTests(held, change({ tests: [row("ABC-1", "2026-12-29T12:00:00Z")] }));
    expect(tickets(later)).toEqual(["ABC-1", "ABC-2"]);
    expect(tickets(applyTests(later, change({ gone: ["ABC-1"] })))).toEqual(["ABC-2"]);
    expect(
      tickets(
        applyTests(later, change({ reset: true, tests: [row("ABC-3", "2026-12-29T09:00:00Z")] })),
      ),
    ).toEqual(["ABC-3"]);
  });

  it("are in the order of their time, whichever zone a computer writes it in", () => {
    const all = testsOverComputers([
      { environmentId: MAC_A, tests: [row("ABC-1", "2026-12-29T10:30:00.000Z")] },
      { environmentId: MAC_B, tests: [row("ABC-2", "2026-12-29T12:00:00.000+02:00")] },
    ]);
    expect(all.map(({ environmentId, test }) => [environmentId, test.ticket])).toEqual([
      [MAC_A, "ABC-1"],
      [MAC_B, "ABC-2"],
    ]);
  });

  it("belong to the chat that asks, and only on its own computer", () => {
    const all = testsOverComputers([
      { environmentId: MAC_A, tests: [row("ABC-1", "2026-12-29T10:00:00Z", "chat")] },
      { environmentId: MAC_B, tests: [row("ABC-1", "2026-12-29T09:00:00Z")] },
    ]);
    const chat = ThreadId.make("chat");
    expect(testOfChat(all, { environmentId: MAC_A, threadId: chat })?.test.ticket).toBe("ABC-1");
    expect(testOfChat(all, { environmentId: MAC_B, threadId: chat })).toBeNull();
    expect(testOfTicket(all, MAC_B, "ABC-1")?.test.question).toBeNull();
    expect(testOfTicket(all, MAC_B, "ABC-2")).toBeNull();
  });
});

it("an answer goes only to the question about the record on screen", () => {
  const now = row("ABC-1", "2026-12-29T10:00:00Z", "chat");
  expect(questionOnScreen(now, now)).toBe(now.question);
  expect(questionOnScreen(now, null)).toBeNull();
  // Written again since: another commit may stand behind the same question's place.
  expect(questionOnScreen(now, { ...now, revision: "older" })).toBeNull();
  expect(questionOnScreen(now, { ...now, run: "00000000" })).toBeNull();
});

it("the record on screen stands as its live row says, which mostly writes no new record", () => {
  const live = { state: "bad" as const, from: "Mac B", note: "No price.", owed: [], at: null };
  const record = { ask: [], live: null } as unknown as NonNullable<HarnessTest["record"]>;
  const brief = { live: null } as unknown as NonNullable<HarnessTestRow["record"]>;
  const at = { ...row("ABC-1", "2026-12-29T10:00:00Z"), state: "accepted" as const };
  const read: HarnessTest = {
    ...at,
    merged: true,
    liveStep: { computer: "Mac B", state: "waiting", since: "2026-12-29T10:00:00Z" },
    record,
  };
  const commandsWait: HarnessTestRow = { ...at, merged: true, commandsWait: true, record: brief };
  expect(testOnScreen(commandsWait, read)).toEqual({ ...commandsWait, record });
  const notLive = { reason: "checks", text: "a", next: "b", since: "c" } as const;
  const refused: HarnessTestRow = { ...at, state: "ready", notLive, record: brief };
  expect(testOnScreen(refused, read)).toEqual({ ...refused, record });
  const broken: HarnessTestRow = { ...at, state: "liveBad", record: { ...brief, live } };
  const onScreen = { ...broken, record: { ...record, live } };
  expect(testOnScreen(broken, read)).toEqual(onScreen);
  // Its chat writes it down: it stays broken until that record is read, or can't be.
  expect(testOnScreen({ ...broken, revision: "newer" }, read)).toEqual(onScreen);
  // Tested again, or not yet tested to the end, its checks are other ones than those that show.
  const testing: HarnessTestRow = { ...at, state: "testing", revision: "newer", record: brief };
  expect(testOnScreen(testing, read).state).toBe("accepted");
  const halfTested: HarnessTest = { ...read, state: "testing" };
  expect(testOnScreen({ ...at, revision: "newer" }, halfTested).state).toBe("testing");
});

it("the record on screen shows the live step as it stands now, which writes no new record", () => {
  const step = (state: "waiting" | "running"): Pick<HarnessTestRow, "liveStep"> => ({
    liveStep: { computer: "Mac B", state, since: "2026-12-29T10:00:00Z" },
  });
  const read: HarnessTest = {
    ...row("ABC-1", "2026-12-29T10:00:00Z", "chat"),
    ...step("waiting"),
    record: null,
  };
  const { liveStep: _, ...takenBack } = read;
  expect(testOnScreen({ ...read, ...step("running") }, read)).toEqual({
    ...read,
    ...step("running"),
  });
  expect(testOnScreen(takenBack, read)).toEqual(takenBack);
  expect(testOnScreen({ ...takenBack, revision: "newer" }, read)).toEqual({
    ...takenBack,
    question: null,
  });
  // Of another run it says nothing about this one.
  expect(testOnScreen({ ...takenBack, run: "00000000" }, read)).toEqual({
    ...read,
    question: null,
  });
});

describe("the tests of a computer", () => {
  const computer = Effect.gen(function* () {
    const session = yield* SubscriptionRef.make(Option.none<RpcSession>());
    const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
      target: new PrimaryConnectionTarget({
        environmentId: MAC_A,
        label: MAC_A,
        httpBaseUrl: "https://mac.example.test",
        wsBaseUrl: "wss://mac.example.test",
      }),
      state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
      session,
      prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
      connect: Effect.void,
      disconnect: Effect.void,
      retryNow: Effect.void,
    });
    const runtime = Atom.runtime(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          followStream: (_environmentId: EnvironmentId, stream: Stream.Stream<unknown>) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
    );
    const atoms = createTestAtoms(runtime, { environmentIdsAtom: Atom.make([MAC_A]) });
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() => AtomRegistry.make()),
      (made) => Effect.sync(() => made.dispose()),
    );
    const heard = yield* Queue.unbounded<string>();
    registry.subscribe(
      atoms.testsAtom,
      ({ tests, read, old }) => {
        const said = !read.has(MAC_A) ? "nothing yet" : old.has(MAC_A) ? "old" : "now";
        Queue.offerUnsafe(heard, `${said}: ${tests.length}`);
      },
      { immediate: true },
    );
    return {
      heard,
      connect: (answer: Stream.Stream<HarnessTestChanges>) =>
        SubscriptionRef.set(
          session,
          Option.some({
            client: { [HARNESS_TESTS_WS_METHODS.changes]: () => answer },
          } as unknown as RpcSession),
        ),

      disconnect: SubscriptionRef.set(session, Option.none()),
    };
  });
  const told = (count: number) =>
    Stream.concat(
      Stream.succeed(
        change({
          reset: true,
          tests: ["ABC-1", "ABC-2"].slice(0, count).map((at) => row(at, "2026-12-29T10:00:00Z")),
        }),
      ),
      Stream.never,
    );

  it.effect("stay, marked as old, until it is back and has told them again", () =>
    Effect.gen(function* () {
      const { heard, connect, disconnect } = yield* computer;
      expect(yield* Queue.take(heard)).toBe("nothing yet: 0");
      yield* connect(told(2));
      expect(yield* Queue.take(heard)).toBe("now: 2");
      yield* disconnect;
      expect(yield* Queue.take(heard)).toBe("old: 2");
      const answer = yield* Deferred.make<void>();
      yield* connect(
        Stream.fromEffect(Deferred.await(answer)).pipe(Stream.drain, Stream.concat(told(1))),
      );
      // Connected again, but this is still what it said before.
      expect(yield* Queue.take(heard)).toBe("old: 2");
      yield* Deferred.succeed(answer, undefined);
      expect(yield* Queue.take(heard)).toBe("now: 1");
    }).pipe(Effect.scoped),
  );

  it.effect("are read, with none, on a computer that does not know them yet", () =>
    Effect.gen(function* () {
      const { heard, connect } = yield* computer;
      expect(yield* Queue.take(heard)).toBe("nothing yet: 0");
      yield* connect(Stream.die("Unknown request tag"));
      expect(yield* Queue.take(heard)).toBe("now: 0");
    }).pipe(Effect.scoped),
  );
});
