import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HARNESS_LIVE_WS_METHODS as L,
  type HarnessLiveJob,
  type HarnessLiveReport,
  type HarnessLiveRun,
} from "@t3tools/contracts/harnessLive";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import { AVAILABLE_CONNECTION_STATE } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  carryLiveSteps,
  createLiveCourierAtom,
  LiveCallError,
  type LiveCalls,
} from "./liveCourier.ts";

const HOME = EnvironmentId.make("mac-b");
const OTHER = EnvironmentId.make("mac-a");
const THIRD = EnvironmentId.make("mac-c");
const FOURTH = EnvironmentId.make("mac-d");
const AT = { ticket: "ABC-160", run: "0a1b2c3d" };
const JOB: HarnessLiveJob = {
  ...AT,
  claim: "00000000-0000-4000-8000-000000000001",
  title: "Hide one brand",
  chat: { threadId: ThreadId.make("coord"), title: "ABC-160" },
  repo: null,
  commit: "b".repeat(40),
  merged: null,
  goesLive: null,
  steps: ["ssh app 'bin/smoke'"],
  checks: [],
  needs: [],
};
const run = (report: HarnessLiveReport): HarnessLiveRun => ({
  ...AT,
  claim: JOB.claim,
  from: OTHER,
  threadId: ThreadId.make("live"),
  report,
});
const refused = (reason: LiveCallError["reason"]) =>
  new LiveCallError({ reason, detail: `refused: ${reason}` });
const lost = new LiveCallError({ reason: null, detail: "connection lost" });

/** Three computers; the ticket's one has a step that waits. */
const setup = Effect.fnUntraced(function* (over: Partial<LiveCalls> = {}) {
  const runs = yield* SubscriptionRef.make<ReadonlyArray<HarnessLiveRun>>([]);
  const log: Array<string> = [];
  const state = { waits: true, connected: [OTHER, THIRD] };
  const said = yield* Queue.unbounded<string>();
  const say = (line: string) =>
    Effect.sync(() => void log.push(line)).pipe(
      Effect.andThen(line.startsWith("waiting") ? Effect.void : Queue.offer(said, line)),
      Effect.asVoid,
    );
  const calls: LiveCalls = {
    waiting: (on, { computer }) =>
      say(`waiting ${on} ${computer}`).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            on === THIRD
              ? Effect.fail(refused("nothing-waits"))
              : Effect.succeed(state.waits ? [AT] : []),
          ),
        ),
      ),
    claim: (on, { ticket, computer }) =>
      say(`claim ${on} ${ticket} ${computer}`).pipe(
        Effect.andThen(Effect.sync(() => ((state.waits = false), JOB))),
      ),
    report: (on, { claim, report }) =>
      say(`report ${on} ${claim.at(-1)} ${report.state}`).pipe(Effect.as({})),
    start: ({ from, job }) =>
      say(`start ${from} ${job.steps[0]}`).pipe(
        Effect.andThen(SubscriptionRef.set(runs, [run({ state: "started" })])),
        Effect.as(run({ state: "started" })),
      ),
    told: ({ claim }) =>
      say(`told ${claim.at(-1)}`).pipe(
        Effect.andThen(SubscriptionRef.set(runs, [])),
        Effect.as({}),
      ),
    runs: SubscriptionRef.changes(runs),
    ...over,
  };
  yield* Effect.forkScoped(
    carryLiveSteps({ self: HOME, others: Effect.sync(() => state.connected), calls }),
  );
  return {
    runs,
    log,
    state,
    say,
    /** The next calls, without the signs that it is on. */
    next: (count: number) => Queue.takeN(said, count),
    /** What was called after those. */
    rest: Queue.clear(said),
  };
});

describe("the live computer's app", () => {
  it.effect("says that it is on, takes what waits, and starts it only once that is known", () =>
    Effect.gen(function* () {
      const { log, next, rest } = yield* setup();
      assert.deepStrictEqual(yield* next(3), [
        `claim ${OTHER} ABC-160 ${HOME}`,
        `report ${OTHER} 1 started`,
        `start ${OTHER} ssh app 'bin/smoke'`,
      ]);
      assert.sameMembers(
        log.splice(0).filter((line) => line.startsWith("waiting")),
        [`waiting ${OTHER} ${HOME}`, `waiting ${THIRD} ${HOME}`],
      );
      // Three signs a minute, and one that the step is alive.
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* next(1), [`report ${OTHER} 1 working`]);
      assert.lengthOf(
        log.filter((line) => line === `waiting ${OTHER} ${HOME}`),
        3,
      );
      assert.deepStrictEqual(yield* rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("carries the last word back until it arrived, and forgets it only then", () =>
    Effect.gen(function* () {
      let deaf = true;
      const heard: Array<string> = [];
      const tried = new Set<string>();
      const { runs, next, rest } = yield* setup({
        waiting: () => Effect.succeed([]),
        report: (on, { report }) =>
          Effect.suspend(() => {
            tried.add(report.state);
            if (deaf) return Effect.fail(lost);
            heard.push(`${on} ${report.state}`);
            return Effect.succeed({});
          }),
      });
      const done = { state: "done", result: "good", note: null, owed: [] } as const;
      yield* SubscriptionRef.set(runs, [run(done)]);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* rest, [], "it is kept");
      deaf = false;
      yield* TestClock.adjust("20 seconds");
      assert.deepStrictEqual(yield* next(1), ["told 1"]);
      assert.deepStrictEqual(heard, [`${OTHER} done`]);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* rest, []);
      assert.lengthOf(heard, 1);
      assert.deepStrictEqual([...tried], ["done"]);
    }).pipe(Effect.scoped),
  );

  it.effect("starts nothing when the ticket's server did not hear that it starts", () =>
    Effect.gen(function* () {
      const { next, rest } = yield* setup({ report: () => Effect.fail(lost) });
      assert.deepStrictEqual(yield* next(1), [`claim ${OTHER} ABC-160 ${HOME}`]);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* rest, []);
      const other = yield* setup({ claim: () => Effect.fail(refused("taken")) });
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* other.rest, []);
    }).pipe(Effect.scoped),
  );

  it.effect("says when its own server could not start it", () =>
    Effect.gen(function* () {
      const { next } = yield* setup({ start: () => Effect.fail(refused("unexpected")) });
      assert.deepStrictEqual((yield* next(3)).slice(1), [
        `report ${OTHER} 1 started`,
        `report ${OTHER} 1 notStarted`,
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("never says that nothing ran when it does not know", () =>
    Effect.gen(function* () {
      let asked = 0;
      const { next, rest } = yield* setup({
        // The chat may well have started: only the answer is lost.
        start: () => Effect.suspend(() => ((asked += 1), Effect.fail(lost))),
      });
      assert.deepStrictEqual((yield* next(2)).slice(1), [`report ${OTHER} 1 started`]);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* rest, []);
      assert.isAbove(asked, 1, "asking twice starts no second chat");
    }).pipe(Effect.scoped),
  );

  it.effect("drops what the ticket's server no longer knows", () =>
    Effect.gen(function* () {
      const { runs, next } = yield* setup({
        waiting: () => Effect.succeed([]),
        report: () => Effect.fail(refused("taken")),
      });
      yield* SubscriptionRef.set(runs, [run({ state: "stopped", command: "ssh x", note: null })]);
      assert.deepStrictEqual(yield* next(1), ["told 1"]);
    }).pipe(Effect.scoped),
  );

  it.effect("is on while a merge takes long, and off while its own server is", () =>
    Effect.gen(function* () {
      const merged = yield* Deferred.make<void>();
      let claims = 0;
      const { log, next, rest } = yield* setup({
        claim: () =>
          Effect.suspend(() => {
            claims += 1;
            return Deferred.await(merged).pipe(Effect.as(JOB));
          }),
      });
      yield* TestClock.adjust("1 minute");
      assert.isAtLeast(log.filter((line) => line.startsWith(`waiting ${OTHER}`)).length, 3);
      assert.deepStrictEqual(yield* rest, []);
      assert.strictEqual(claims, 1);
      yield* Deferred.succeed(merged, undefined);
      assert.deepStrictEqual(yield* next(2), [
        `report ${OTHER} 1 started`,
        `start ${OTHER} ssh app 'bin/smoke'`,
      ]);
      const alone = yield* setup({ runs: Stream.fail(lost) });
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(alone.log, []);
    }).pipe(Effect.scoped),
  );
});

/** What a server says to the owner's own app. */
const OWNER = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: [AuthAccessWriteScope],
};

describe("the mounted courier", () => {
  it.effect("asks the ticket's server about the step and its own about the chat", () =>
    Effect.gen(function* () {
      const called = yield* Queue.unbounded<readonly [string, string, object]>();
      const runs = yield* SubscriptionRef.make<ReadonlyArray<HarnessLiveRun>>([]);
      const supervisors = new Map<string, EnvironmentSupervisor["Service"]>();
      for (const on of [HOME, OTHER]) {
        const answers = (tag: string, answer: Effect.Effect<unknown>) => ({
          [tag]: (input: object) =>
            Queue.offer(called, [on, tag, input]).pipe(Effect.andThen(answer)),
        });
        const client = {
          ...answers(L.waiting, Effect.succeed([AT])),
          ...answers(L.claim, Effect.succeed(JOB)),
          ...answers(L.report, Effect.succeed({})),
          ...answers(L.start, Effect.succeed(run({ state: "started" }))),
          ...answers(L.told, Effect.succeed({})),
          [L.runs]: () => (on === HOME ? SubscriptionRef.changes(runs) : Stream.die("not here")),
        } as unknown as RpcSession["client"];
        supervisors.set(
          on,
          EnvironmentSupervisor.of({
            target: { environmentId: on, label: on },
            state: yield* SubscriptionRef.make({
              ...AVAILABLE_CONNECTION_STATE,
              phase: "connected" as const,
            }),
            session: yield* SubscriptionRef.make(Option.some({ client, closed: Effect.never })),
            prepared: yield* SubscriptionRef.make(
              Option.some({
                environmentId: on,
                label: on,
                httpBaseUrl: `https://${on}.example.test`,
                socketUrl: `wss://${on}.example.test/ws`,
                httpAuthorization: null,
              }),
            ),
          } as unknown as EnvironmentSupervisor["Service"]),
        );
      }
      const reached = new Set<string>();
      const environments = EnvironmentRegistry.of({
        run: (id, effect) => {
          reached.add(id);
          return Effect.provideService(effect, EnvironmentSupervisor, supervisors.get(id)!);
        },
        followStream: (id, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor, supervisors.get(id)!),
      } as Pick<
        EnvironmentRegistry["Service"],
        "run" | "followStream"
      > as EnvironmentRegistry["Service"]);
      const registry = yield* Effect.acquireRelease(
        Effect.sync(() => AtomRegistry.make()),
        (atoms) => Effect.sync(() => atoms.dispose()),
      );
      const computer = (environmentId: EnvironmentId, connected: boolean) => ({
        environmentId,
        name: environmentId,
        connected,
        isOwn: true,
      });
      const courier = createLiveCourierAtom(
        Atom.runtime(
          Layer.merge(
            Layer.succeed(EnvironmentRegistry, environments),
            layerRemoteHttpClient(async () => Response.json(OWNER)),
          ),
        ),
        {
          liveAtom: Atom.make({
            environmentId: HOME,
            name: "Mac B",
            takesFrom: [OTHER, THIRD].map((environmentId) => ({ environmentId, name: "Mac" })),
          }),
          computersAtom: Atom.make([
            computer(HOME, true),
            // The owner has not put this one on the list.
            computer(FOURTH, true),
            computer(OTHER, true),
            computer(THIRD, false),
          ]),
        },
      );
      registry.mount(courier);
      const { ticket, run: test } = AT;
      assert.deepStrictEqual(yield* Queue.takeN(called, 4), [
        [OTHER, L.waiting, { computer: HOME }],
        [OTHER, L.claim, { ticket, run: test, computer: HOME }],
        [OTHER, L.report, { ticket, run: test, claim: JOB.claim, report: { state: "started" } }],
        [HOME, L.start, { from: OTHER, job: JOB }],
      ]);
      const stopped = { state: "stopped", command: "ssh x", note: null } as const;
      yield* SubscriptionRef.set(runs, [run(stopped)]);
      assert.deepStrictEqual(yield* Queue.takeN(called, 2), [
        [OTHER, L.report, { ticket, run: test, claim: JOB.claim, report: stopped }],
        [HOME, L.told, { claim: JOB.claim }],
      ]);
      assert.sameMembers([...reached], [HOME, OTHER], "one is not connected");
    }).pipe(Effect.scoped),
  );
});
