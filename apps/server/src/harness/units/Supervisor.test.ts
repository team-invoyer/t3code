import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ProcessRunner from "../../processRunner.ts";
import {
  AccountRouter,
  layer as accountRouterLayer,
  MAIN_ACCOUNT_ID,
} from "../accounts/AccountRouter.ts";
import { CONTINUE_AFTER_LIMIT, HANDOFF_REQUEST } from "../accounts/rollover.ts";
import { HarnessEngine } from "./HarnessEngine.ts";
import { HarnessSupervisor, layer as supervisorLayer, type TurnSettled } from "./Supervisor.ts";
import { layer as unitBoardLayer } from "./UnitBoard.ts";
import { baseLayer, recordingEngine } from "./testEngine.testkit.ts";

const LATER = 4_000_000_000;

/** `security` over an in-memory Keychain. */
const keychainRunner = () => {
  const items = new Map<string, string>();
  const done = (code: number, stdout = "") =>
    Effect.succeed({
      stdout,
      stderr: "",
      code: ChildProcessSpawner.ExitCode(code),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    });
  return ProcessRunner.ProcessRunner.of({
    run: (input) => {
      const service = input.args[input.args.indexOf("-s") + 1] ?? "";
      if (input.args[0] === "find-generic-password") {
        const token = items.get(service);
        return token === undefined ? done(44) : done(0, `${token}\n`);
      }
      const line = /-s "([^"]+)" -a "harness" -w "((?:[^"\\]|\\.)*)"/.exec(input.stdin ?? "");
      if (line === null) return done(1);
      items.set(line[1]!, line[2]!);
      return done(0);
    },
  });
};

const testLayer = (recorded: ReturnType<typeof recordingEngine>) =>
  supervisorLayer.pipe(
    Layer.provideMerge(unitBoardLayer),
    Layer.provideMerge(accountRouterLayer),
    Layer.provideMerge(Layer.succeed(HarnessEngine, recorded.engine)),
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(ProcessRunner.ProcessRunner, keychainRunner()),
        Layer.succeed(HostProcess.Environment, { HOME: "/home/owner" }),
        Layer.succeed(HostProcess.HomeDirectory, "/home/owner"),
        NodeCrypto.layer,
      ),
    ),
    Layer.provideMerge(baseLayer("harness-supervisor-test-")),
  );

/** A unit's needs: no Chrome, so it may move to a token account. */
const needs = { ticketCode: "INVR-1", chrome: false } as const;
/** The ticket's main session: the only kind that rolls over. */
const mainNeeds = { ticketCode: "INVR-1", chrome: true } as const;
const turn = (patch: Partial<TurnSettled> = {}): TurnSettled => ({
  threadId: "t1",
  needs,
  isError: false,
  result: "Done.",
  fill: 0.3,
  backgroundWork: false,
  claudeSessionId: "claude-1",
  cwd: "/work/invr",
  authFailed: false,
  limitRefused: false,
  mainSession: false,
  ...patch,
});

/** Main and a second token account; t1 runs on Main. */
const setUp = Effect.gen(function* () {
  const router = yield* AccountRouter;
  const supervisor = yield* HarnessSupervisor;
  const placed = yield* router.placeThread({ threadId: "t1", needs });
  const second = yield* router.addTokenAccount({
    label: "Second",
    reservedFor: null,
    token: "tok-2",
  });
  assert.strictEqual(placed.accountId, MAIN_ACCOUNT_ID);
  yield* supervisor.onQueryPlaced({ threadId: "t1", accountId: placed.accountId });
  return { router, supervisor, second };
});

describe("HarnessSupervisor", () => {
  it.effect("a rate limit at 98% settles the turn and continues on the other account", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor, second } = yield* setUp;
      yield* supervisor.onRateLimitEvent({
        threadId: "t1",
        info: {
          status: "rejected",
          rateLimitType: "five_hour",
          utilization: 0.98,
          resetsAt: LATER,
        },
      });
      yield* supervisor.onTurnSettled(turn({ isError: true, result: "You've hit your limit" }));
      yield* supervisor.idle;

      assert.deepStrictEqual(recorded.reopened, ["t1"]);
      assert.deepStrictEqual(recorded.sent, [
        { threadId: "t1", text: CONTINUE_AFTER_LIMIT, kind: "continueAfterLimit" },
      ]);
      const now = yield* router.placeThread({ threadId: "t1", needs });
      assert.deepStrictEqual(now, { accountId: second.id, token: "tok-2", needs });
      const main = (yield* router.list()).find((account) => account.id === MAIN_ACCOUNT_ID);
      assert.strictEqual(main?.meter.status, "dry");
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("an auth failure marks the thread's account for sign-in", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      const status = () =>
        router
          .list()
          .pipe(
            Effect.map(
              (all) => all.find((account) => account.id === MAIN_ACCOUNT_ID)?.meter.status,
            ),
          );
      // Text that merely mentions a 401 is not the SDK's auth failure.
      yield* supervisor.onTurnSettled(turn({ isError: true, result: "curl said 401" }));
      assert.strictEqual(yield* status(), "usable");
      yield* supervisor.onTurnSettled(turn({ isError: true, result: "x", authFailed: true }));
      yield* supervisor.idle;
      assert.strictEqual(yield* status(), "needsSignIn");
      // The next turn that runs clears it: sessions are not locked out for good.
      yield* supervisor.onTurnSettled(turn());
      assert.strictEqual(yield* status(), "usable");
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("only the SDK's own limit shapes count as a limit hit", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      yield* supervisor.onTurnSettled(
        turn({ isError: true, result: "The test for the rate limit middleware failed." }),
      );
      // Paid overage lets the turn through, so its event refuses nothing either.
      yield* supervisor.onRateLimitEvent({
        threadId: "t1",
        info: { status: "rejected", overageStatus: "allowed", rateLimitType: "five_hour" },
      });
      yield* supervisor.onTurnSettled(turn({ isError: true, result: "Tool failed." }));
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.reopened, []);
      yield* supervisor.onTurnSettled(turn({ isError: true, result: "x", limitRefused: true }));
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.reopened, ["t1"]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("an unattended night run is still a main session and rolls over", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      // No Chrome (unattended), but it is the ticket's main session.
      yield* supervisor.onTurnSettled(turn({ fill: 0.85, mainSession: true }));
      yield* supervisor.onTurnSettled(turn({ fill: 0.86, result: "Handoff.", mainSession: true }));
      yield* supervisor.idle;
      assert.deepStrictEqual(
        recorded.sent.map((entry) => entry.kind),
        ["handoffRequest"],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a unit at 85% context does not roll over; it ends on its own", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      yield* supervisor.onTurnSettled(turn({ fill: 0.85 }));
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.sent, []);
      assert.deepStrictEqual(recorded.rolled, []);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a wait ends when its thread is archived", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      // Every account is out until long after the test.
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "rejected",
        rateLimitType: "five_hour",
        utilization: 1,
        resetsAt: LATER,
      });
      yield* router.setWaiting("t9", needs);
      yield* Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        yield* Effect.promise(() => recorded.firstNotice);
        yield* router.dropThread("t9");
        for (let i = 0; i < 10; i++) yield* Effect.yieldNow;
        yield* TestClock.adjust("61 seconds");
        yield* supervisor.idle;
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
      assert.deepStrictEqual(recorded.sent, []);
      assert.deepStrictEqual(recorded.withdrawn, ["accounts_dry:t9"]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a wait for an account survives a restart and ends with its notice withdrawn", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.setWaiting("t9", needs);
      // A fresh supervisor over the same router stands for the server after a restart.
      yield* Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        yield* supervisor.idle;
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
      assert.deepStrictEqual(recorded.sent, [
        { threadId: "t9", text: CONTINUE_AFTER_LIMIT, kind: "continueAfterLimit" },
      ]);
      // The notice from before the restart leaves Waiting on you once the session goes on,
      // and only after the continuation went out.
      assert.deepStrictEqual(recorded.log, ["send continueAfterLimit", "withdraw accounts_dry:t9"]);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect(
    "rolls over at 80% context: asks for the handoff, then continues in a fresh thread",
    () => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const { supervisor } = yield* setUp;
        yield* supervisor.onTurnSettled(turn({ fill: 0.82, needs: mainNeeds, mainSession: true }));
        // The handoff turn answers the request; it is not planned as a turn of its own.
        yield* supervisor.onTurnSettled(
          turn({ fill: 0.84, result: "Goal: X. Next: Y.", needs: mainNeeds, mainSession: true }),
        );
        yield* supervisor.idle;

        assert.deepStrictEqual(recorded.sent, [
          { threadId: "t1", text: HANDOFF_REQUEST, kind: "handoffRequest" },
        ]);
        assert.strictEqual(recorded.rolled.length, 1);
        const prompt = recorded.rolled[0]!.prompt;
        assert.include(prompt, "Handoff:\nGoal: X. Next: Y.");
        assert.include(prompt, "Ticket: INVR-1");
        assert.include(prompt, "/home/owner/.claude/projects/-work-invr/claude-1.jsonl");
        assert.deepStrictEqual(recorded.stopped, ["t1"]);
        // The old thread never rolls over twice.
        yield* supervisor.onTurnSettled(turn({ fill: 0.9, needs: mainNeeds, mainSession: true }));
        yield* supervisor.idle;
        assert.strictEqual(recorded.sent.length, 1);
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("does not cut a smoke run with a rollover", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      // Step 2 of 5 asked and answered: the run is not finished, so no rollover.
      yield* supervisor.onPrompt({
        threadId: "t1",
        requestId: "q1",
        text: "smoke-step a1b2c3d4 2/5 Open the page",
      });
      yield* supervisor.onPromptClosed({ threadId: "t1", requestId: "q1" });
      yield* supervisor.onTurnSettled(turn({ fill: 0.85, needs: mainNeeds, mainSession: true }));
      yield* supervisor.onTurnSettled(turn({ fill: 0.86, needs: mainNeeds, mainSession: true }));
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.sent, []);

      // The last step, answered in an earlier turn: now the rollover may go.
      yield* supervisor.onPrompt({
        threadId: "t1",
        requestId: "q5",
        text: "smoke-step a1b2c3d4 5/5 Last",
      });
      yield* supervisor.onPromptClosed({ threadId: "t1", requestId: "q5" });
      yield* supervisor.onTurnSettled(turn({ fill: 0.87, needs: mainNeeds, mainSession: true }));
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.sent, []);
      yield* supervisor.onTurnSettled(turn({ fill: 0.88, needs: mainNeeds, mainSession: true }));
      yield* supervisor.onTurnSettled(
        turn({ fill: 0.89, result: "Handoff.", needs: mainNeeds, mainSession: true }),
      );
      yield* supervisor.idle;
      assert.deepStrictEqual(
        recorded.sent.map((entry) => entry.kind),
        ["handoffRequest"],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("an open question holds the thread where it is", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      yield* supervisor.onPrompt({ threadId: "t1", requestId: "q1", text: "Which list?" });
      yield* supervisor.onTurnSettled(turn({ fill: 0.95, needs: mainNeeds, mainSession: true }));
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.sent, []);
    }).pipe(Effect.provide(testLayer(recorded)));
  });
});
