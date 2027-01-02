import { assert, describe, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_SESSIONS_WS_METHODS,
  type HarnessChatStep,
  type HarnessNextStep,
  HarnessNextSteps,
} from "@t3tools/contracts/harnessSessions";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  PrimaryConnectionTarget,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { chatShell, chatStep, chatStepMap } from "./fixtures.ts";
import {
  createNextStepAtoms,
  followSteps,
  barShowsAside,
  hasOwnCard,
  ownersChats,
  type StepsAnswer,
} from "./nextSteps.ts";
import { isForOwner, waitsForOwner } from "./stepCopy.ts";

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

const MAC_A = EnvironmentId.make("mac-a");
const MAC_B = EnvironmentId.make("mac-b");
const DONE: HarnessNextSteps = {
  reset: true,
  steps: [chatStep("chat", { kind: "done" })],
  gone: [],
};
/** What the RPC client ends a list with once it holds a step this app does not know. */
const UNKNOWN_STEP = Schema.decodeUnknownEffect(HarnessNextSteps)({
  reset: true,
  steps: [{ ...DONE.steps[0], step: { kind: "from-a-newer-server" } }],
  gone: [],
}).pipe(Effect.orDie);

/** One computer as the app is connected to it; `tell` answers on the running connection. */
const makeComputer = Effect.fn("TestComputer.make")(function* (environmentId: EnvironmentId) {
  const session = yield* SubscriptionRef.make(Option.none<RpcSession>());
  let asked = 0;
  let answers =
    yield* Queue.unbounded<Effect.Effect<HarnessNextSteps, EnvironmentAuthorizationError>>();
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId,
      label: environmentId,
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
  return {
    environmentId,
    supervisor,
    timesAsked: () => asked,
    connect: Effect.gen(function* () {
      const queue =
        yield* Queue.unbounded<Effect.Effect<HarnessNextSteps, EnvironmentAuthorizationError>>();
      answers = queue;
      yield* SubscriptionRef.set(
        session,
        Option.some({
          client: {
            [HARNESS_SESSIONS_WS_METHODS.nextSteps]: () => {
              asked += 1;
              return Stream.fromQueue(queue).pipe(Stream.mapEffect((answer) => answer));
            },
          },
        } as unknown as RpcSession),
      );
    }),
    disconnect: SubscriptionRef.set(session, Option.none()),
    tell: (answer: Effect.Effect<HarnessNextSteps>) => Queue.offer(answers, answer),
    /** The owner takes this device its right to read there. */
    refuse: Effect.suspend(() =>
      Queue.offer(
        answers,
        Effect.fail(
          new EnvironmentAuthorizationError({
            message: "Not allowed.",
            requiredScope: AuthOrchestrationReadScope,
          }),
        ),
      ),
    ),
  };
});
type Computer = Effect.Success<ReturnType<typeof makeComputer>>;

/** The answer over these computers as a screen sees it, one change after the other. */
const watch = Effect.fn("TestComputer.watch")(function* (
  computers: ReadonlyArray<Computer>,
  options: { readonly away?: ReadonlyArray<EnvironmentId>; readonly loaded?: boolean } = {},
) {
  const byId = new Map(computers.map((computer) => [computer.environmentId, computer.supervisor]));
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          followStream: (environmentId: EnvironmentId, stream: Stream.Stream<unknown>) =>
            Stream.provideService(
              stream,
              EnvironmentSupervisor.EnvironmentSupervisor,
              byId.get(environmentId)!,
            ),
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
      // The test's clock, so the wait for an answer moves with `TestClock.adjust`.
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );
  const loadedAtom = Atom.make(options.loaded ?? true);
  const atoms = createNextStepAtoms(runtime, {
    environmentIdsAtom: Atom.make(computers.map(({ environmentId }) => environmentId)),
    awayAtom: Atom.make(new Set(options.away ?? [])),
    shellsLoadedAtom: loadedAtom,
  });
  const registry = AtomRegistry.make();
  const heard = yield* Queue.unbounded<StepsAnswer>();
  const stop = registry.subscribe(
    atoms.stepsAnswerAtom,
    (answer) => {
      Queue.offerUnsafe(heard, answer);
    },
    { immediate: true },
  );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      stop();
      registry.dispose();
    }),
  );
  return {
    says: (expected: StepsAnswer) =>
      Queue.take(heard).pipe(Effect.map((actual) => assert.strictEqual(actual, expected))),
    everyoneTold: AtomRegistry.toStream(registry, atoms.answersAtom).pipe(
      Stream.filter((answers) => [...answers.values()].every((answer) => answer === "told")),
      Stream.runHead,
    ),
    load: Effect.sync(() => registry.set(loadedAtom, true)),
    answer: () => registry.get(atoms.stepsAnswerAtom),
    steps: () => registry.get(atoms.chatStepsAtom).size,
    answers: () => Object.fromEntries(registry.get(atoms.answersAtom)),
    refused: () => [...registry.get(atoms.refusedAtom)],
    someoneRefused: AtomRegistry.toStream(registry, atoms.refusedAtom).pipe(
      Stream.filter((refused) => refused.size > 0),
      Stream.runHead,
    ),
  };
});

describe("what the computers' answers are worth", () => {
  it.effect("asks a computer that has no chats", () =>
    Effect.gen(function* () {
      const computer = yield* makeComputer(MAC_A);
      yield* computer.connect;
      const screen = yield* watch([computer]);
      yield* screen.says("reading");
      yield* TestClock.adjust("15 seconds");
      yield* screen.says("silent");
      yield* computer.tell(Effect.succeed(DONE));
      yield* screen.says("told");
    }).pipe(Effect.scoped),
  );

  it.effect("no computer is not nothing waits", () =>
    Effect.gen(function* () {
      yield* (yield* watch([])).says("lost");
      // Before the list of computers is read, nobody knows whether there are any.
      yield* (yield* watch([], { loaded: false })).says("reading");
    }).pipe(Effect.scoped),
  );

  it.effect("steps without their chats are not nothing waits", () =>
    Effect.gen(function* () {
      const computer = yield* makeComputer(MAC_A);
      yield* computer.connect;
      yield* computer.tell(Effect.succeed(DONE));
      const screen = yield* watch([computer], { loaded: false });
      yield* screen.says("reading");
      yield* screen.everyoneTold;
      assert.strictEqual(screen.answer(), "reading");
      yield* screen.load;
      yield* screen.says("told");
    }).pipe(Effect.scoped),
  );

  it.effect("all computers away is not nothing waits", () =>
    Effect.gen(function* () {
      const computer = yield* makeComputer(MAC_A);
      yield* (yield* watch([computer], { away: [MAC_A] })).says("lost");
      yield* (yield* watch([computer], { away: [MAC_A], loaded: false })).says("lost");
    }).pipe(Effect.scoped),
  );

  it.effect("knows a computer that refuses from one that is only lost", () =>
    Effect.gen(function* () {
      const [a, b] = [yield* makeComputer(MAC_A), yield* makeComputer(MAC_B)];
      yield* a.connect;
      yield* b.connect;
      yield* a.tell(Effect.succeed(DONE));
      yield* b.tell(Effect.succeed(DONE));
      const screen = yield* watch([a, b]);
      yield* screen.says("reading");
      yield* screen.says("told");
      assert.deepStrictEqual(screen.refused(), []);
      yield* a.disconnect;
      yield* screen.says("lost");
      assert.deepStrictEqual(screen.refused(), []);
      yield* b.refuse;
      yield* screen.someoneRefused;
      assert.deepStrictEqual(screen.refused(), [MAC_B]);
    }).pipe(Effect.scoped),
  );

  it.effect("an away computer does not hide the others", () =>
    Effect.gen(function* () {
      const [a, b] = [yield* makeComputer(MAC_A), yield* makeComputer(MAC_B)];
      yield* a.connect;
      yield* a.tell(Effect.succeed(DONE));
      const screen = yield* watch([a, b], { away: [MAC_B] });
      yield* screen.says("reading");
      yield* screen.says("told");
      yield* TestClock.adjust("15 seconds");
      assert.deepStrictEqual(screen.answers(), { [MAC_A]: "told", [MAC_B]: "lost" });
      // The one that is not away counts, whatever the other said.
      yield* a.disconnect;
      yield* screen.says("lost");
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["the first message", false],
    ["a later message", true],
  ] as const)("reads a step the app does not know as no answer: %s", ([, toldBefore]) =>
    Effect.gen(function* () {
      const computer = yield* makeComputer(MAC_A);
      yield* computer.connect;
      const screen = yield* watch([computer]);
      yield* screen.says("reading");
      if (toldBefore) {
        yield* computer.tell(Effect.succeed(DONE));
        yield* screen.says("told");
      }
      yield* computer.tell(UNKNOWN_STEP);
      yield* screen.says("silent");
      // Asking again would get the same step again.
      yield* TestClock.adjust("5 minutes");
      assert.strictEqual(computer.timesAsked(), 1);
      assert.strictEqual(screen.steps(), toldBefore ? 1 : 0);

      yield* computer.connect;
      yield* screen.says("reading");
      yield* computer.tell(Effect.succeed(DONE));
      yield* screen.says("told");
    }).pipe(Effect.scoped),
  );
});

it("a sub-session's approval has a card in its ticket's chat, a secret it needs has none", () => {
  const step = (request: "command" | "secret" | "questions" | "settings", from?: object) =>
    ({ kind: "request", request, questions: 1, signoff: null, ...from }) as HarnessNextStep;
  const from = { from: { threadId: "unit", title: "Cart" } };
  assert.deepStrictEqual(
    (["command", "secret", "questions", "settings"] as const).map((request) => [
      hasOwnCard(step(request)),
      hasOwnCard(step(request, from)),
    ]),
    [
      [true, true],
      [true, false],
      [true, false],
      [false, false],
    ],
  );
});

it("a stopped live step has its bar beside a question of its chat, but the question about it", () => {
  const liveStopped = { computer: "Mac B", command: "ssh app 'rm -r old'" };
  const asks = { kind: "request", request: "questions", questions: 1, liveStopped } as const;
  assert.isFalse(hasOwnCard({ ...asks, signoff: null }));
  assert.isTrue(hasOwnCard({ ...asks, signoff: "go-live" }));
  const aside = (step: HarnessNextStep): HarnessChatStep => ({
    threadId: "a",
    since: "2026-12-31T09:00:00.000Z",
    asideUntil: "2027-01-01T09:00:00.000Z",
    step,
  });
  const none = { kind: "none", recap: null, reportsTo: null } as const;
  // It is the owner's whatever the chat does, also while that is put aside.
  assert.isFalse(waitsForOwner(aside(none)));
  assert.isTrue(waitsForOwner(aside({ ...none, liveStopped })));
  assert.isTrue(isForOwner({ kind: "working", plan: null, liveStopped }));
  assert.isFalse(isForOwner({ kind: "working", plan: null }));
  assert.isTrue(barShowsAside(aside(none)));
  // Then the bar is about what stopped.
  assert.isFalse(barShowsAside(aside({ ...none, liveStopped })));
});

it("lists the owner's chats by what needs them most: a broken live version, tests, questions, then the rest", () => {
  const request = { kind: "request", request: "questions", questions: 1, signoff: null } as const;
  const waits: ReadonlyArray<readonly [string, HarnessNextStep, hour: string]> = [
    ["merge", { kind: "merge", pullRequest: 12, stage: 8, files: 1, lines: 1 }, "01"],
    ["stage", { kind: "stage", stage: 1, stageLabel: null, failed: false, note: null }, "02"],
    ["approval", { ...request, request: "command" }, "03"],
    ["ask", { kind: "ask", ask: "Which one?", recap: "", actions: [], canMerge: false }, "04"],
    ["question", request, "05"],
    ["live", { ...request, signoff: "go-live" }, "06"],
    ["test", { ...request, signoff: "test-ok", minutes: 2 }, "07"],
    [
      "broken",
      { kind: "stage", stage: 11, stageLabel: null, failed: false, note: null, test: "liveBad" },
      "08",
    ],
    [
      "rollback",
      {
        kind: "ask",
        ask: "Roll it back?",
        recap: "",
        actions: [],
        canMerge: false,
        liveBroken: { why: "No price." },
      },
      "09",
    ],
    ["blocked", { kind: "unblock", reason: null, liveBroken: { why: null } }, "10"],
  ];
  const steps = chatStepMap(
    waits.map(([id, step, hour]) => chatStep(id, step, { since: `2026-12-22T${hour}:00:00.000Z` })),
  );
  const here = new Set([EnvironmentId.make("env-a")]);
  const { waiting } = ownersChats(
    [
      ...waits.map(([id]) => chatShell(id)),
      // One on another's computer is not the owner's to answer.
      chatShell("ask", { environmentId: EnvironmentId.make("env-b") }),
    ],
    new Map([
      ...steps,
      ...chatStepMap([chatStep("ask", waits.find(([id]) => id === "ask")![1])], "env-b"),
    ]),
    here,
  );
  assert.deepStrictEqual(
    waiting.map(({ shell }) => String(shell.id)),
    [
      "broken",
      "rollback",
      "blocked",
      "live",
      "test",
      "approval",
      "ask",
      "question",
      "merge",
      "stage",
    ],
  );
});
