import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { HARNESS_LIVE_WS_METHODS as L, HarnessLiveRpcs } from "@t3tools/contracts/harnessLive";
import type { HarnessNextSteps } from "@t3tools/contracts/harnessSessions";
import {
  HARNESS_TEST_ANSWERS as A,
  HARNESS_TESTS_WS_METHODS as M,
  type HarnessTestAnswerInput,
  HarnessTestsRpcs,
} from "@t3tools/contracts/harnessTests";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ServerConfig } from "../../config.ts";
import type { PullRequestError } from "../../pullRequest/PullRequestService.ts";
import { ServerEnvironment } from "../../environment/ServerEnvironment.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { temporaryHome } from "../accounts/testHome.testkit.ts";
import {
  layerStore,
  question,
  seedQuestion,
  seedThread,
} from "../questions/askedQuestions.testkit.ts";
import { type AllowedCommands, makeAllowedCommands } from "../gate/allowedCommands.ts";
import { HarnessGate } from "../gate/HarnessGate.ts";
import { NextSteps } from "../steps/NextSteps.ts";
import { mergeTicketPullRequest } from "../tickets/mergePullRequest.ts";
import { mergeSetup, SHOWN } from "../tickets/mergePullRequest.testkit.ts";
import { mintOwnerConfirmation } from "../tickets/ownerConfirmation.ts";
import { withShownStage } from "../tickets/shownStage.ts";
import { baseLayer } from "../units/testEngine.testkit.ts";
import { LiveRuns } from "./LiveRuns.ts";
import * as HeldAnswers from "./HeldAnswers.ts";
import * as LiveSteps from "./LiveSteps.ts";
import { harnessLiveRpcHandlers } from "./liveRpcHandlers.ts";
import { harnessTestsRpcHandlers } from "./rpcHandlers.ts";
import { makeTestStore, TestStore } from "./TestStore.ts";
import {
  COMMIT,
  NEXT_RUN,
  RUN,
  testRecord,
  testsFolder,
  TREE,
  writeRecord,
} from "./testRecord.testkit.ts";

// The owner's answers and the live step over stand-ins for the host, the ticket and the chats.

export const TICKET = "JKLM-595";
export const CHAT = "thread-coord";
export const TEST_OK = `Does it work? test-ok ${TREE.slice(0, 12)}`;
export const GO_LIVE = `Put it live now? go-live origin/main ${COMMIT.slice(0, 12)}`;
export const ALL = [A.putLive, A.works, A.notLiveYet, A.notRight];
/** The ticket's own computer, and the one for live work. */
export const HERE = EnvironmentId.make("mac-a");
export const LIVE = EnvironmentId.make("mac-b");
export const WHEN_ON = "Works, live when Mac B is on";

const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));

type Kept = Readonly<Record<string, unknown>>;
const BookFile = Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Unknown)));
const decodeBook = Schema.decodeUnknownEffect(BookFile);
const encodeBook = Schema.encodeEffect(BookFile);
/** Changes every step in the book's file; the next `start` reads it. */
const rewriteBook = Effect.fnUntraced(function* (edit: (step: Kept) => Kept) {
  const fileSystem = yield* FileSystem.FileSystem;
  const file = `${(yield* ServerConfig).stateDir}/harness-live-steps.json`;
  const book = yield* fileSystem.readFileString(file).pipe(Effect.flatMap(decodeBook));
  yield* fileSystem.writeFileString(file, yield* encodeBook(book.map(edit)));
});

/** The next `setup` in the same test starts with no step of the one before. */
export const emptyBook = Effect.gen(function* () {
  const file = `${(yield* ServerConfig).stateDir}/harness-live-steps.json`;
  yield* (yield* FileSystem.FileSystem).remove(file, { force: true });
});

export const environment = Layer.mergeAll(
  layerStore,
  NodeCrypto.layer,
  baseLayer("harness-live-steps-"),
  temporaryHome.pipe(Layer.provideMerge(NodeServices.layer)),
);

export const ask = (
  minute: number,
  text: string,
  options: ReadonlyArray<string>,
  outcome: Parameters<typeof seedQuestion>[3] = { status: "pending" },
  thread = CHAT,
) =>
  seedQuestion(
    thread,
    minute,
    [{ ...question("ok", text), options: options.map((label) => ({ label, description: label })) }],
    outcome,
  ).pipe(Effect.as(RuntimeRequestId.make(`request:${thread}:${minute}`)));
interface Host {
  chats: Effect.Effect<void>;
  reads: Effect.Effect<void, PullRequestError>;
  merging: Effect.Effect<void>;
}
/** Checks of a pull request that are not through yet. */
export const RUNNING = [{ status: "success" }, { status: "pending" }];
/** Whoever comes next stands still at its first word with the host, or once its merge has begun. */
export const standsStill = Effect.fnUntraced(function* (live: Host, at: keyof Host, nth = 1) {
  const there = yield* Deferred.make<void>();
  const goesOn = yield* Deferred.make<void>();
  let left = nth;
  live[at] = Effect.suspend(() => {
    left -= 1;
    return left > 0
      ? Effect.void
      : Deferred.succeed(there, undefined).pipe(Effect.andThen(Deferred.await(goesOn)));
  });
  return { there: Deferred.await(there), goesOn: Deferred.succeed(goesOn, undefined) };
});
/** The next try of a kept answer has begun, and stands still there. */
export const tryBegins = Effect.fnUntraced(function* (live: Host, at: keyof Host = "reads") {
  const { there, goesOn } = yield* standsStill(live, at);
  yield* TestClock.adjust("20 seconds");
  yield* there;
  return goesOn;
});
/**
 * Time passes until that has happened. `look` reads files, as a try does: one that has yet to go to
 * sleep is not left behind by the clock.
 */
export const timePasses = <A, E, R, B, E2, R2>(
  until: Effect.Effect<A, E, R>,
  look: Effect.Effect<B, E2, R2>,
) =>
  Effect.raceFirst(
    until,
    Effect.forever(TestClock.adjust("20 seconds").pipe(Effect.andThen(look))),
  );
export const answeredWith = (label: string) =>
  ({ status: "resolved", answers: { ok: label } }) as const;

export const setup = Effect.fnUntraced(function* (
  input: {
    readonly record?: Readonly<Record<string, unknown>>;
    readonly owner?: boolean;
    readonly merge?: Partial<Parameters<typeof mergeSetup>[0]>;
    /** Where live work runs, by the setting. */
    readonly live?: EnvironmentId;
    /** That computer may not put this one's tickets live. */
    readonly notOnItsList?: boolean;
    /** Nobody had time for a sign of life yet. */
    readonly justStarted?: boolean;
  } = {},
) {
  const merging = mergeSetup({
    stage: 8,
    ...(input.owner === undefined ? {} : { owner: input.owner }),
    ...input.merge,
  });
  merging.live.headSha = COMMIT;
  yield* seedThread(CHAT, { ticket: TICKET });
  const write = (over: Readonly<Record<string, unknown>> = {}) =>
    writeRecord(testRecord({ ticket: TICKET, ...input.record, ...over }), { ticket: TICKET });
  yield* write();
  const later = `${yield* testsFolder}/${TICKET}/${NEXT_RUN}`;
  yield* (yield* FileSystem.FileSystem).remove(later, { recursive: true, force: true });
  /** An agent tests the same content once more; no event says so. */
  const testedAnew = Effect.asVoid(
    writeRecord(
      testRecord({
        ticket: TICKET,
        ...input.record,
        run: NEXT_RUN,
        startedAt: "2026-12-22T10:20:00Z",
      }),
      { ticket: TICKET, run: NEXT_RUN },
    ),
  );
  const events = yield* Queue.unbounded<void>();
  const steps = yield* Queue.unbounded<HarnessNextSteps>();
  const store = yield* makeTestStore(yield* testsFolder, Stream.fromQueue(events));
  /** The commands a chat may run without another question, and what ends that. */
  const allowed = new Map<string, AllowedCommands>();
  /** The gate's own book of them. */
  let gate = yield* makeAllowedCommands;
  /** The ticket's chat works by itself. */
  const chat = { goesOn: true };
  /** Where live work runs, and whether that computer takes this one's tickets. */
  const liveComputer = (takes: boolean) =>
    input.live === undefined
      ? null
      : {
          environmentId: input.live,
          name: "Mac B",
          takesFrom: takes ? [{ environmentId: HERE, name: "Mac A" }] : [],
        };
  const services = Layer.mergeAll(
    merging.services,
    Layer.succeed(HarnessGate, {
      allowCommands: (input) =>
        Effect.suspend(() => {
          allowed.set(input.threadId, input);
          return gate.allow(input);
        }),
      endCommands: (ticket) =>
        Effect.suspend(() => {
          for (const [threadId, input] of allowed) {
            if (input.ticket === ticket) allowed.delete(threadId);
          }
          return gate.end(ticket);
        }),
      commandsLeft: (ticket) => Effect.suspend(() => gate.left(ticket)),
      commandsChanges: Stream.suspend(() => gate.changes),
    } satisfies Partial<HarnessGate["Service"]> as unknown as HarnessGate["Service"]),
    Layer.succeed(TestStore, store),
    Layer.succeed(NextSteps, {
      changes: Stream.fromQueue(steps),
      refresh: Effect.void,
      asksIn: Effect.succeed,
      questionOf: () => Effect.succeed(null),
      ticketChat: () => Effect.succeed(null),
      goesOn: () => Effect.sync(() => chat.goesOn),
    }),
    Layer.succeed(ServerEnvironment, {
      getEnvironmentId: Effect.succeed(HERE),
      getDescriptor: Effect.succeed({ label: "Mac A" }),
    } as never),
    ServerSettingsService.layerTest({
      harnessLiveComputer: liveComputer(input.notOnItsList !== true),
    }),
  );
  /** The server's own part once, as one process has it; a second call is the next start. */
  const start = Effect.fnUntraced(function* (justStarted = false) {
    const context = yield* Layer.build(
      Layer.merge(LiveSteps.layer, HeldAnswers.layer).pipe(
        Layer.provideMerge(services),
        Layer.provide(
          Layer.succeed(LiveSteps.FIRST_SIGN_WITHIN, justStarted ? "90 seconds" : "0 seconds"),
        ),
      ),
    );
    // Without that time a computer that gave no sign counts as off at once.
    if (!justStarted) yield* TestClock.adjust(0);
    const running = Layer.succeedContext(context);
    const handlers = harnessTestsRpcHandlers(merging.session).pipe(Layer.provide(running));
    const liveHandlers = harnessLiveRpcHandlers(merging.session).pipe(
      // The other computer's part has its own tests.
      Layer.provide(Layer.merge(running, Layer.succeed(LiveRuns, {} as never))),
    );
    const { changes } = yield* LiveSteps.LiveSteps.pipe(Effect.provide(running));
    const held = yield* HeldAnswers.HeldAnswers.pipe(Effect.provide(running));
    return {
      liveSteps: yield* LiveSteps.LiveSteps.pipe(Effect.provide(running)),
      settings: yield* ServerSettingsService.pipe(Effect.provide(running)),
      /** What the owner reads as the ticket's stage while Invoyer has it at 11. */
      stageShown: withShownStage([{ code: TICKET, stage: 11, stageLabel: "Shipped" }]).pipe(
        Effect.map(([ticket]) => ticket!.stage),
        Effect.provide(running),
      ),
      /** The owner's Merge click on the ticket, in place of an answer about its test. */
      pressMergeAt: (headSha: string) =>
        mergeTicketPullRequest(mintOwnerConfirmation(merging.session)!, {
          code: TICKET,
          threadId: CHAT,
          number: 42,
          ...SHOWN,
          in: SHOWN,
          headSha,
        }).pipe(Effect.provide(running)),
      /** Every change of the book, once it is kept. */
      changed: yield* changes.pipe(Stream.toQueue({ capacity: 99 })),
      /** An answer began to wait for checks, or no longer does. */
      heldChanged: yield* held.changes.pipe(Stream.toQueue({ capacity: 99 })),
      handlers,
      client: yield* RpcTest.makeClient(HarnessTestsRpcs).pipe(Effect.provide(handlers)),
      /** A device that may only read. */
      guest: yield* RpcTest.makeClient(HarnessTestsRpcs).pipe(
        Effect.provide(
          harnessTestsRpcHandlers({
            ...merging.session,
            scopes: [AuthOrchestrationReadScope],
          }).pipe(Layer.provide(running)),
        ),
      ),
      carrier: yield* RpcTest.makeClient(HarnessLiveRpcs).pipe(Effect.provide(liveHandlers)),
    };
  });
  const process = yield* Scope.fork(yield* Effect.scope);
  const first = yield* start(input.justStarted).pipe(Scope.provide(process));
  const { handlers, client, guest, carrier, changed, heldChanged, pressMergeAt } = first;
  const looked = new Set<string>();
  /** The owner's app shows them the question. */
  const look = (requestId: HarnessTestAnswerInput["requestId"], run = RUN) =>
    client[M.get]({ ticket: TICKET, run }).pipe(
      Effect.ignore,
      Effect.andThen(Effect.sync(() => looked.add(requestId))),
    );
  const answer = (
    requestId: HarnessTestAnswerInput["requestId"],
    label: string,
    text: string | null = null,
    run = RUN,
  ) =>
    Effect.suspend(() => (looked.has(requestId) ? Effect.void : look(requestId, run))).pipe(
      Effect.andThen(client[M.answer]({ ticket: TICKET, run, requestId, label, text })),
    );
  return {
    ...merging,
    allowed,
    /** The ticket's chat is about to run one of the commands: whether it may. */
    runs: (command: string) => Effect.suspend(() => gate.take(CHAT, command)),
    /** Another server knows nothing of what ran. */
    forgetsCommands: Effect.map(makeAllowedCommands, (next) => void (gate = next)),
    chat,
    write,
    testedAnew,
    /** What the owner does and sees at that later test. */
    next: {
      takeBack: client[M.takeBack]({ ticket: TICKET, run: NEXT_RUN }),
      shown: client[M.get]({ ticket: TICKET, run: NEXT_RUN }),
      answer: (requestId: HarnessTestAnswerInput["requestId"], label: string) =>
        answer(requestId, label, null, NEXT_RUN),
      claim: carrier[L.claim]({ ticket: TICKET, run: NEXT_RUN, computer: LIVE }),
    },
    saw: Queue.offer(events, undefined),
    steps,
    handlers,
    client,
    guest,
    carrier,
    changed,
    heldChanged,
    pressMergeAt,
    pressMerge: pressMergeAt(COMMIT),
    liveSteps: first.liveSteps,
    stageShown: first.stageShown,
    /** The owner puts this computer on that one's list, or takes it off. */
    takesUs: (takes: boolean) =>
      Effect.orDie(first.settings.updateSettings({ harnessLiveComputer: liveComputer(takes) })),
    start,
    /** The first process ends, and all that it kept to itself. */
    stop: Scope.close(process, Exit.void),
    look,
    answer,
    /** The app of the computer for live work says that it is on, and hears what waits. */
    on: (computer = LIVE) => carrier[L.waiting]({ computer }),
    claim: (computer = LIVE) => carrier[L.claim]({ ticket: TICKET, run: RUN, computer }),
    takeBack: client[M.takeBack]({ ticket: TICKET, run: RUN }),
    shown: client[M.get]({ ticket: TICKET, run: RUN }),
    refresh: store.refresh,
    rewriteBook,
    /** Ages the owner's answer in the book; the next `start` reads it. */
    answeredDaysAgo: Effect.fnUntraced(function* (days: number) {
      const at = (yield* Clock.currentTimeMillis) - days * 86_400_000;
      yield* rewriteBook((step) => ({ ...step, answeredAt: iso(at) }));
    }),
  };
});

export const reasonOf = <A, R>(refused: Effect.Effect<A, { readonly reason?: string }, R>) =>
  Effect.flip(refused).pipe(Effect.map((error) => error.reason));
