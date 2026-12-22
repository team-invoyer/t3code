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
import { ClaudeReach } from "./ClaudeReach.ts";
import { CutRuns } from "./CutRuns.ts";
import { HarnessEngine, pushNoticeTopic } from "./HarnessEngine.ts";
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

/** Claude's side of the line, up or down as the test says. */
const line = (up = true) => {
  const state = { up, checks: 0 };
  return {
    state,
    layer: Layer.succeed(ClaudeReach, {
      answers: () =>
        Effect.sync(() => {
          state.checks++;
          return state.up;
        }),
    }),
  };
};

const testLayer = (recorded: ReturnType<typeof recordingEngine>, reach = line().layer) =>
  supervisorLayer.pipe(
    Layer.provideMerge(reach),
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
  waitsForClaude: false,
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

describe("HarnessSupervisor while Claude is out of reach", () => {
  const cut = (
    id: string,
    patch: { readonly runId?: string; readonly workedMs?: number } = {},
  ) => ({
    threadId: id,
    runId: `${id}-run`,
    needs,
    workedMs: 0,
    environment: {},
    ...patch,
  });
  const HALF_MINUTE = "30 seconds";

  it.effect("a session cut off by a long outage goes on once, when Claude answers again", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const router = yield* AccountRouter;
      assert.isTrue(yield* supervisor.onClaudeUnreachable(cut("t1")));
      yield* supervisor.onTurnSettled(turn({ isError: true, waitsForClaude: true }));
      assert.isTrue((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      yield* TestClock.adjust("20 minutes");
      yield* recorded.cuts.until(() => recorded.cuts.asked.length >= 20);
      assert.deepStrictEqual(recorded.cuts.continued, []);
      // Every half minute at first, then every other minute.
      assert.strictEqual(outage.state.checks, 25);
      // One notice for the whole outage, however long it lasts.
      assert.strictEqual(recorded.notified.length, 1);

      outage.state.up = true;
      yield* TestClock.adjust("2 minutes");
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("1 hour");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(recorded.withdrawn, ["claude_unreachable"]);
      assert.isFalse((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded, outage.layer)));
  });

  it.effect("checks the line only while a session waits for it", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      // A cut the CLI bridged by itself ends as an ordinary turn.
      yield* supervisor.onTurnSettled(turn());
      yield* TestClock.adjust("1 hour");
      yield* supervisor.idle;
      assert.strictEqual(outage.state.checks, 0);
      // A session held by an open question cannot go on, so nothing is checked for it.
      recorded.cuts.standing.set("t1-run", "held");
      yield* supervisor.onClaudeUnreachable(cut("t1"));
      yield* TestClock.adjust("5 minutes");
      yield* recorded.cuts.until(() => recorded.cuts.asked.length >= 10);
      assert.strictEqual(outage.state.checks, 0);
      // Answered, it goes on like any other.
      outage.state.up = true;
      recorded.cuts.standing.set("t1-run", "ready");
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.continued.length === 1);
      assert.strictEqual(outage.state.checks, 1);
    }).pipe(Effect.provide(testLayer(recorded, outage.layer)));
  });

  it.effect("many waiting sessions share one check and one notice, and start one by one", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    const ids = Array.from({ length: 12 }, (_, index) => `s${index}`);
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      for (const id of ids) yield* supervisor.onClaudeUnreachable(cut(id));
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.asked.length === ids.length);
      assert.strictEqual(outage.state.checks, 1);
      outage.state.up = true;
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      assert.strictEqual(outage.state.checks, 2);
      assert.deepStrictEqual(recorded.cuts.continued, ["s0-run"]);
      for (let started = 2; started <= ids.length; started++) {
        yield* TestClock.adjust("3 seconds");
        yield* recorded.cuts.until(() => recorded.cuts.released.length === started);
      }
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(
        recorded.cuts.continued,
        ids.map((id) => `${id}-run`),
      );
      const starts = recorded.cuts.continuedAt;
      assert.isTrue(starts.every((at, index) => index === 0 || at - starts[index - 1]! >= 3000));
      assert.strictEqual(outage.state.checks, 2);
      assert.strictEqual(recorded.notified.length, 1);
      assert.deepStrictEqual(recorded.withdrawn, ["claude_unreachable"]);
    }).pipe(Effect.provide(testLayer(recorded, outage.layer)));
  });

  it.effect("a session the owner stopped, archived or wrote to is let go, never continued", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const router = yield* AccountRouter;
      yield* supervisor.onClaudeUnreachable(cut("t1"));
      recorded.cuts.standing.set("t1-run", "over");
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, []);
      assert.deepStrictEqual(recorded.notified, []);
      // One put up before a restart would otherwise stay.
      assert.deepStrictEqual(recorded.withdrawn, ["claude_unreachable"]);
      assert.isFalse((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("the owner's own message, cut off as well, is the one that goes on", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onClaudeUnreachable(cut("t1"));
      yield* supervisor.onClaudeUnreachable(cut("t1", { runId: "owner-run" }));
      assert.isFalse((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      outage.state.up = true;
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["owner-run"]);
    }).pipe(Effect.provide(testLayer(recorded, outage.layer)));
  });

  it.effect("a restart during the wait resumes it with one message", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.setWaiting("t9", needs, { runId: "t9-run", tries: 1 });
      yield* Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        // Known before anything asks, so a coordinator recovering its units is not told it failed.
        assert.isTrue((yield* CutRuns).waits({ threadId: "t9", runId: "t9-run" }));
        yield* TestClock.adjust("5 minutes");
        yield* recorded.cuts.until(() => recorded.cuts.asked.length >= 10);
        outage.state.up = true;
        yield* TestClock.adjust(HALF_MINUTE);
        yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
      // No account wait's message goes out beside it.
      assert.deepStrictEqual(recorded.sent, []);
      assert.deepStrictEqual(recorded.cuts.continued, ["t9-run"]);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded, outage.layer)));
  });

  it.effect("a line that keeps dropping waits longer each time, then stops with one note", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const waits = ["30 seconds", "2 minutes", "5 minutes", "15 minutes", "30 minutes"] as const;
      for (const [index, wait] of waits.entries()) {
        const runId = `run-${index + 1}`;
        assert.isTrue(yield* supervisor.onClaudeUnreachable(cut("t1", { runId })));
        yield* supervisor.onTurnSettled(turn({ isError: true, waitsForClaude: true }));
        if (index > 0) {
          yield* TestClock.adjust(waits[index - 1]!);
          yield* recorded.cuts.until(() => recorded.cuts.asked.includes(runId));
          assert.notInclude(recorded.cuts.continued, runId);
        }
        yield* TestClock.adjust(wait);
        yield* recorded.cuts.until(() => recorded.cuts.released.includes(runId));
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
      }
      assert.deepStrictEqual(recorded.notified, []);
      assert.isFalse(yield* supervisor.onClaudeUnreachable(cut("t1", { runId: "run-6" })));
      yield* supervisor.onTurnSettled(turn({ isError: true }));
      yield* TestClock.adjust("2 hours");
      yield* supervisor.idle;
      assert.strictEqual(recorded.cuts.continued.length, waits.length);
      // It ends with the owner's next turn in the session, as a notification of its own would.
      assert.deepStrictEqual(
        recorded.notified.map((notice) => notice.topic),
        [pushNoticeTopic("t1")],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect.each(["a finished turn", "a long stretch of work"] as const)(
    "%s starts the count of cuts again",
    (progress) => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        for (let round = 1; round <= 8; round++) {
          const runId = `run-${round}`;
          assert.isTrue(
            yield* supervisor.onClaudeUnreachable(
              cut("t1", {
                runId,
                workedMs: progress === "a long stretch of work" ? 10 * 60_000 : 0,
              }),
            ),
          );
          yield* supervisor.onTurnSettled(turn({ isError: true, waitsForClaude: true }));
          yield* TestClock.adjust(HALF_MINUTE);
          yield* recorded.cuts.until(() => recorded.cuts.released.includes(runId));
          yield* TestClock.adjust("3 seconds");
          yield* supervisor.idle;
          if (progress === "a finished turn") yield* supervisor.onTurnSettled(turn());
        }
        assert.strictEqual(recorded.cuts.continued.length, 8);
        assert.deepStrictEqual(recorded.notified, []);
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("a cut main session neither rolls over nor moves while it waits", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      yield* supervisor.onClaudeUnreachable(cut("t1"));
      yield* supervisor.onTurnSettled(
        turn({ isError: true, waitsForClaude: true, fill: 0.9, mainSession: true }),
      );
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.sent, []);
      assert.deepStrictEqual(recorded.reopened, []);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a handoff cut off fails its rollover instead of waiting for Claude", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      yield* supervisor.onTurnSettled(turn({ fill: 0.85, mainSession: true }));
      assert.isFalse(yield* supervisor.onClaudeUnreachable(cut("t1")));
      yield* supervisor.onTurnSettled(turn({ isError: true, fill: 0.85, mainSession: true }));
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.rolled, []);
      assert.deepStrictEqual(recorded.cuts.continued, []);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a session moved to the other account while it waits still goes on once", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor, second } = yield* setUp;
      yield* supervisor.onClaudeUnreachable(cut("t1"));
      yield* router.setPin("t1", second.id);
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.strictEqual((yield* router.placements()).t1?.accountId, second.id);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect(
    "an account wait that starts while an older cut is on file outlives its cleanup",
    () => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const { router, supervisor } = yield* setUp;
        yield* supervisor.onClaudeUnreachable(cut("t1"));
        // The owner's next message is refused for a limit, on every account.
        for (const account of yield* router.list()) {
          yield* router.recordRateLimit(account.id, {
            status: "rejected",
            rateLimitType: "five_hour",
            utilization: 1,
            resetsAt: LATER,
          });
        }
        recorded.cuts.standing.set("t1-run", "over");
        yield* supervisor.onTurnSettled(turn({ isError: true, limitRefused: true }));
        yield* Effect.promise(() => recorded.firstNotice);
        yield* TestClock.adjust(HALF_MINUTE);
        // The router writes in turn, so this write follows whatever the cleanup wrote.
        yield* router.setWaiting("later", needs);
        assert.deepStrictEqual(yield* router.waits(), { t1: needs, later: needs });
        yield* router.dropThread("t1");
        yield* TestClock.adjust("61 seconds");
        yield* supervisor.idle;
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("the outage notice goes when Claude answers, even with a session holding off", () => {
    const recorded = recordingEngine();
    const outage = line();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onClaudeUnreachable(cut("t1", { runId: "run-1" }));
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      // Cut again at once, t1 holds off for two minutes; t2 is cut for the first time.
      yield* supervisor.onClaudeUnreachable(cut("t1", { runId: "run-2" }));
      yield* supervisor.onClaudeUnreachable(cut("t2"));
      outage.state.up = false;
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.notified.length === 1);
      outage.state.up = true;
      const before = recorded.withdrawn.length;
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.includes("t2-run"));
      assert.notInclude(recorded.cuts.continued, "run-2");
      assert.strictEqual(recorded.withdrawn.length, before + 1);
      yield* TestClock.adjust("3 seconds");
      yield* TestClock.adjust("3 minutes");
      yield* recorded.cuts.until(() => recorded.cuts.released.includes("run-2"));
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.strictEqual(recorded.notified.length, 1);
    }).pipe(Effect.provide(testLayer(recorded, outage.layer)));
  });

  it.effect("a question that opens while others start holds its session back", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onClaudeUnreachable(cut("t1"));
      yield* supervisor.onClaudeUnreachable(cut("t2"));
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      const asked = recorded.cuts.asked.length;
      recorded.cuts.standing.set("t2-run", "held");
      yield* TestClock.adjust("3 seconds");
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.asked.length >= asked + 2);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.isTrue((yield* CutRuns).waits({ threadId: "t2", runId: "t2-run" }));
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a check that breaks strands nobody", () => {
    const recorded = recordingEngine();
    let broken = true;
    const reach = Layer.succeed(ClaudeReach, {
      answers: () =>
        Effect.suspend(() => {
          if (!broken) return Effect.succeed(true);
          broken = false;
          return Effect.die("the check broke");
        }),
    });
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onClaudeUnreachable(cut("t1"));
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.notified.length === 1);
      yield* TestClock.adjust(HALF_MINUTE);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
    }).pipe(Effect.provide(testLayer(recorded, reach)));
  });
});
