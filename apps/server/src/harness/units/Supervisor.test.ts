import { assert, describe, it } from "@effect/vitest";
import { ALWAYS_RESERVED_TICKET_PREFIXES } from "@t3tools/contracts/harnessAccounts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { AccountRouter, MAIN_ACCOUNT_ID } from "../accounts/AccountRouter.ts";
import { EMPTY_METER } from "../accounts/meter.ts";
import { HANDOFF_REQUEST } from "../accounts/rollover.ts";
import type { Account } from "../accounts/router.ts";
import { testHome } from "../accounts/testHome.testkit.ts";
import { CutRuns } from "./CutRuns.ts";
import { pushNoticeTopic } from "./HarnessEngine.ts";
import {
  HarnessSupervisor,
  layer as supervisorLayer,
  type TurnFailed,
  type TurnSettled,
} from "./Supervisor.ts";
import { line, recordingEngine, supervisorLayerTest as testLayer } from "./testEngine.testkit.ts";

const LATER = 4_000_000_000;

/** A unit's needs: no Chrome, so it may move to a token account. */
const needs = { ticketCode: "JKLM-1", chrome: false } as const;
/** The ticket's main session: the only kind that rolls over. */
const mainNeeds = { ticketCode: "JKLM-1", chrome: true } as const;
const turn = (patch: Partial<TurnSettled> = {}): TurnSettled => ({
  threadId: "t1",
  needs,
  isError: false,
  result: "Done.",
  fill: 0.3,
  backgroundWork: false,
  claudeSessionId: "claude-1",
  cwd: "/work/jklm",
  authFailed: false,
  waits: false,
  mainSession: false,
  ...patch,
});

const failed = (id: string, patch: Partial<TurnFailed> = {}): TurnFailed => ({
  threadId: id,
  runId: `${id}-run`,
  needs,
  unreachable: false,
  limitRefused: false,
  workedMs: 0,
  environment: {},
  ...patch,
});

type Recorded = ReturnType<typeof recordingEngine>;

/** One look at the waiting threads; `over` tells that what the test waits for was recorded. */
const look = (recorded: Recorded, after: Duration.Input, over: () => boolean) =>
  TestClock.adjust(after).pipe(Effect.andThen(recorded.cuts.until(over)));
const HALF_MINUTE = "30 seconds";
/** How often the outage notice was taken back. */
const outageEnds = (recorded: Recorded) =>
  recorded.withdrawn.filter((topic) => topic === "claude_unreachable").length;

/** The turn ends refused for a limit, as the adapter tells it: first the failure, then the turn. */
const refuse = Effect.fnUntraced(function* (
  id: string,
  patch: Partial<TurnFailed> = {},
  settled: Partial<TurnSettled> = {},
) {
  const supervisor = yield* HarnessSupervisor;
  const waits = yield* supervisor.onTurnFailed(failed(id, { limitRefused: true, ...patch }));
  yield* supervisor.onTurnSettled(turn({ threadId: id, isError: true, waits, ...settled }));
  return waits;
});

/** Every account is out until `resetsAt`, in seconds since the test began. */
const allOut = Effect.fnUntraced(function* (resetsAt: number) {
  const router = yield* AccountRouter;
  for (const account of yield* router.list()) {
    yield* router.recordRateLimit(account.id, {
      status: "rejected",
      rateLimitType: "five_hour",
      utilization: 1,
      resetsAt,
    });
  }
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
      yield* refuse("t1", { limitRefused: false }, { result: "You've hit your limit" });
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);

      assert.deepStrictEqual(recorded.reopened, ["t1"]);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(recorded.cuts.reasons, ["limit"]);
      const now = yield* router.placeThread({ threadId: "t1", needs });
      assert.deepStrictEqual(now, { accountId: second.id, token: "tok-2", needs, login: null });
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
      const ends = Effect.fnUntraced(function* (result: string, limitRefused = false) {
        const waits = yield* supervisor.onTurnFailed(failed("t1", { limitRefused }));
        yield* supervisor.onTurnSettled(turn({ isError: true, result, waits }));
      });
      yield* ends("The test for the rate limit middleware failed.");
      // Paid overage lets the turn through, so its event refuses nothing either.
      yield* supervisor.onRateLimitEvent({
        threadId: "t1",
        info: { status: "rejected", overageStatus: "allowed", rateLimitType: "five_hour" },
      });
      yield* ends("Tool failed.");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.reopened, []);
      yield* ends("x", true);
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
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
        assert.include(prompt, "Ticket: JKLM-1");
        const home = yield* testHome;
        assert.include(prompt, `${home}/.claude/projects/-work-jklm/claude-1.jsonl`);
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
  const cut = (id: string, patch: Partial<TurnFailed> = {}) =>
    failed(id, { unreachable: true, ...patch });

  it.effect("a session cut off by a long outage goes on once, when Claude answers again", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const router = yield* AccountRouter;
      assert.isTrue(yield* supervisor.onTurnFailed(cut("t1")));
      yield* supervisor.onTurnSettled(turn({ isError: true, waits: true }));
      assert.isTrue((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      // Every half minute for ten minutes, then every other minute.
      for (let check = 1; check <= 25; check++) {
        yield* look(
          recorded,
          check <= 20 ? HALF_MINUTE : "2 minutes",
          () => outage.checks === check,
        );
      }
      assert.deepStrictEqual(recorded.cuts.continued, []);
      // One notice for the whole outage, however long it lasts.
      assert.strictEqual(recorded.notified.length, 1);

      outage.up = true;
      yield* look(recorded, "2 minutes", () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("1 hour");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(recorded.cuts.reasons, ["unreachable"]);
      assert.strictEqual(outageEnds(recorded), 1);
      assert.isFalse((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded, outage)));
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
      assert.strictEqual(outage.checks, 0);
      // A session held by an open question cannot go on, so nothing is checked for it.
      recorded.cuts.standing.set("t1-run", "held");
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* look(recorded, "5 minutes", () => recorded.cuts.asked.length >= 10);
      assert.strictEqual(outage.checks, 0);
      // Answered, it goes on like any other.
      outage.up = true;
      recorded.cuts.standing.set("t1-run", "ready");
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.continued.length === 1);
      assert.strictEqual(outage.checks, 1);
    }).pipe(Effect.provide(testLayer(recorded, outage)));
  });

  it.effect("many waiting sessions share one check and one notice, and start one by one", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    const ids = Array.from({ length: 12 }, (_, index) => `s${index}`);
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      for (const id of ids) yield* supervisor.onTurnFailed(cut(id));
      yield* look(recorded, HALF_MINUTE, () => outage.checks === 1);
      outage.up = true;
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      assert.strictEqual(outage.checks, 2);
      assert.deepStrictEqual(recorded.cuts.continued, ["s0-run"]);
      for (let started = 2; started <= ids.length; started++) {
        yield* look(recorded, "3 seconds", () => recorded.cuts.released.length === started);
      }
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(
        recorded.cuts.continued,
        ids.map((id) => `${id}-run`),
      );
      const starts = recorded.cuts.continuedAt;
      assert.isTrue(starts.every((at, index) => index === 0 || at - starts[index - 1]! >= 3000));
      assert.strictEqual(outage.checks, 2);
      assert.strictEqual(recorded.notified.length, 1);
      assert.strictEqual(outageEnds(recorded), 1);
    }).pipe(Effect.provide(testLayer(recorded, outage)));
  });

  it.effect("a session the owner stopped, archived or wrote to is let go, never continued", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const router = yield* AccountRouter;
      yield* supervisor.onTurnFailed(cut("t1"));
      recorded.cuts.standing.set("t1-run", "over");
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, []);
      assert.deepStrictEqual(recorded.notified, []);
      // One put up before a restart would otherwise stay.
      assert.strictEqual(outageEnds(recorded), 1);
      assert.isFalse((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("the owner's own message, cut off as well, is the one that goes on", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* supervisor.onTurnFailed(cut("t1", { runId: "owner-run" }));
      assert.isFalse((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      outage.up = true;
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["owner-run"]);
    }).pipe(Effect.provide(testLayer(recorded, outage)));
  });

  it.effect("a restart during the wait resumes it with one message", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.setWaiting("t9", needs, { runId: "t9-run", reason: "unreachable", tries: 1 });
      yield* Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        // Known before anything asks, so a coordinator recovering its units is not told it failed.
        assert.isTrue((yield* CutRuns).waits({ threadId: "t9", runId: "t9-run" }));
        yield* look(recorded, HALF_MINUTE, () => outage.checks === 1);
        outage.up = true;
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
      assert.deepStrictEqual(recorded.sent, []);
      assert.deepStrictEqual(recorded.cuts.continued, ["t9-run"]);
      assert.deepStrictEqual(recorded.cuts.reasons, ["unreachable"]);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded, outage)));
  });

  it.effect("a line that keeps dropping waits longer each time, then stops with one note", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const holds = [0, 2, 5, 15, 30];
      for (const [index, minutes] of holds.entries()) {
        const runId = `run-${index + 1}`;
        assert.isTrue(yield* supervisor.onTurnFailed(cut("t1", { runId })));
        yield* supervisor.onTurnSettled(turn({ isError: true, waits: true }));
        // Nothing before its time; an account is asked for only once it is due.
        const chosen = recorded.cuts.chosen.length;
        yield* TestClock.adjust(`${Math.max(minutes * 60 - 30, 0)} seconds`);
        assert.strictEqual(recorded.cuts.chosen.length, chosen);
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.includes(runId));
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
      }
      assert.deepStrictEqual(recorded.notified, []);
      assert.isFalse(yield* supervisor.onTurnFailed(cut("t1", { runId: "run-6" })));
      yield* supervisor.onTurnSettled(turn({ isError: true }));
      yield* TestClock.adjust("2 hours");
      yield* supervisor.idle;
      assert.strictEqual(recorded.cuts.continued.length, holds.length);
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
          const workedMs = progress === "a long stretch of work" ? 10 * 60_000 : 0;
          assert.isTrue(yield* supervisor.onTurnFailed(cut("t1", { runId, workedMs })));
          yield* supervisor.onTurnSettled(turn({ isError: true, waits: true }));
          yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.includes(runId));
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
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* supervisor.onTurnSettled(
        turn({ isError: true, waits: true, fill: 0.9, mainSession: true }),
      );
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.sent, []);
      assert.deepStrictEqual(recorded.reopened, []);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect.each([{ unreachable: true }, { unreachable: false, limitRefused: true }])(
    "a handoff cut off (%o) fails its rollover instead of waiting",
    (patch) => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const { supervisor } = yield* setUp;
        yield* supervisor.onTurnSettled(turn({ fill: 0.85, mainSession: true }));
        assert.isFalse(yield* supervisor.onTurnFailed(cut("t1", patch)));
        yield* supervisor.onTurnSettled(turn({ isError: true, fill: 0.85, mainSession: true }));
        yield* supervisor.idle;
        assert.deepStrictEqual(recorded.rolled, []);
        assert.deepStrictEqual(recorded.cuts.continued, []);
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("a session moved to the other account while it waits still goes on once", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor, second } = yield* setUp;
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* router.setPin("t1", second.id);
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.strictEqual((yield* router.placements()).t1?.accountId, second.id);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("the outage notice goes when Claude answers, even with a session holding off", () => {
    const recorded = recordingEngine();
    const outage = line();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onTurnFailed(cut("t1", { runId: "run-1" }));
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      // Cut again at once, t1 holds off for two minutes; t2 is cut for the first time.
      yield* supervisor.onTurnFailed(cut("t1", { runId: "run-2" }));
      yield* supervisor.onTurnFailed(cut("t2"));
      outage.up = false;
      yield* look(recorded, HALF_MINUTE, () => recorded.notified.length === 1);
      outage.up = true;
      const before = outageEnds(recorded);
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.includes("t2-run"));
      assert.notInclude(recorded.cuts.continued, "run-2");
      assert.strictEqual(outageEnds(recorded), before + 1);
      yield* TestClock.adjust("3 seconds");
      yield* look(recorded, "3 minutes", () => recorded.cuts.released.includes("run-2"));
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.strictEqual(recorded.notified.length, 1);
    }).pipe(Effect.provide(testLayer(recorded, outage)));
  });

  it.effect("a question that opens while others start holds its session back", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* supervisor.onTurnFailed(cut("t2"));
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      const asked = recorded.cuts.asked.length;
      recorded.cuts.standing.set("t2-run", "held");
      yield* look(recorded, "3 seconds", () => recorded.cuts.asked.length === asked + 1);
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.asked.length === asked + 2);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.isTrue((yield* CutRuns).waits({ threadId: "t2", runId: "t2-run" }));
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a check that breaks strands nobody", () => {
    const recorded = recordingEngine();
    const outage = line("broken");
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* look(recorded, HALF_MINUTE, () => recorded.notified.length === 1);
      outage.up = true;
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
    }).pipe(Effect.provide(testLayer(recorded, outage)));
  });
});

/** An open login with room, confirmed as an account its folder is not signed in as. */
const workLogin: Account = {
  id: "login-work",
  label: "Work",
  kind: "signedIn",
  reservedFor: null,
  identity: { email: "me@work.example", organizationId: "org-work" },
  meter: EMPTY_METER,
};

describe("HarnessSupervisor with extra logins", () => {
  const otherSignedIn = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = `${yield* testHome}/.claude-logins/work/.claude`;
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(
      `${dir}/.claude.json`,
      JSON.stringify({ oauthAccount: { emailAddress: "else@x.example", organizationUuid: "o" } }),
    );
  });
  const onLogin = Effect.gen(function* () {
    const { router, supervisor } = yield* setUp;
    yield* router.saveLogin(workLogin);
    yield* otherSignedIn;
    yield* supervisor.onQueryPlaced({ threadId: "t1", accountId: workLogin.id });
    return { router, supervisor };
  });

  it.effect("a login signed in as someone else stops its chat when the turn has ended", () => {
    const recorded = recordingEngine();
    // The run still counts as active when its turn settles.
    recorded.closing.push(false, false);
    return Effect.gen(function* () {
      const { router, supervisor } = yield* onLogin;
      yield* supervisor.onTurnSettled(turn({ fill: 0.9, mainSession: true, needs: mainNeeds }));
      yield* TestClock.adjust("2 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(
        recorded.closed,
        Array.from({ length: 3 }, () => ({ threadId: "t1", force: false })),
      );
      const status = (yield* router.list()).find(({ id }) => id === workLogin.id)?.meter.status;
      assert.strictEqual(status, "needsSignIn");
      // Neither a rollover nor a move goes out on the wrong account.
      assert.deepStrictEqual([recorded.sent, recorded.reopened], [[], []]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a turn that runs on under the wrong account is cut after ten seconds", () => {
    const recorded = recordingEngine();
    recorded.closing.push(...Array.from({ length: 10 }, () => false));
    return Effect.gen(function* () {
      const { supervisor } = yield* onLogin;
      yield* supervisor.onTurnSettled(turn({ isError: true, result: "x" }));
      yield* TestClock.adjust("9 seconds");
      assert.isFalse(recorded.closed.some(({ force }) => force));
      yield* TestClock.adjust("1 second");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.closed.at(-1), { threadId: "t1", force: true });
      assert.lengthOf(recorded.closed, 11);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  // Held for the limit, but the login is no longer the owner's account: no reset brings it back.
  it.effect.each(["limit", "unreachable"] as const)(
    "a turn held for a %s on a login that is somebody else's now ends in a notice",
    (reason) => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const router = yield* AccountRouter;
        const supervisor = yield* HarnessSupervisor;
        yield* router.saveLogin(workLogin);
        yield* otherSignedIn;
        yield* router.setPin("t1", workLogin.id);
        yield* supervisor.onQueryPlaced({ threadId: "t1", accountId: workLogin.id });
        yield* router.recordRateLimit(workLogin.id, {
          status: "rejected",
          rateLimitType: "five_hour",
          utilization: 1,
          resetsAt: 10_000_000,
        });
        const waits = yield* supervisor.onTurnFailed(
          failed("t1", {
            needs: mainNeeds,
            limitRefused: reason === "limit",
            unreachable: reason === "unreachable",
          }),
        );
        assert.isTrue(waits);
        yield* supervisor.onTurnSettled(turn({ isError: true, waits, needs: mainNeeds }));
        yield* look(recorded, "2 minutes", () => recorded.cuts.released.length === 1);
        yield* supervisor.idle;
        assert.deepStrictEqual(recorded.cuts.continued, []);
        assert.strictEqual(recorded.notified.at(-1)?.topic, pushNoticeTopic("t1"));
        assert.notProperty(yield* router.waits(), "t1");
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("a Chrome answer is kept for the account the chat runs on", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor } = yield* onLogin;
      const tool = "mcp__claude-in-chrome__navigate";
      const said = (threadId: string, output: string, isError = false) =>
        supervisor.onChromeTool({ threadId, tool, output, isError });
      yield* said("t1", "Navigated");
      // A chat without an account, and an error that says nothing, record nothing.
      yield* said("t2", "Navigated");
      yield* said("t1", "Navigation timed out", true);
      const seen = yield* router.chromeSeen();
      assert.deepStrictEqual(Object.keys(seen), [workLogin.id]);
      assert.strictEqual(seen[workLogin.id]?.state, "answered");
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a Chrome chat at its limit goes on waiting while another login has room", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      const supervisor = yield* HarnessSupervisor;
      yield* router.placeThread({ threadId: "t1", needs: mainNeeds });
      yield* supervisor.onQueryPlaced({ threadId: "t1", accountId: MAIN_ACCOUNT_ID });
      yield* router.saveLogin(workLogin);
      yield* router.recordRateLimit(MAIN_ACCOUNT_ID, {
        status: "rejected",
        rateLimitType: "five_hour",
        utilization: 1,
        resetsAt: 200,
      });
      assert.isTrue(yield* refuse("t1", { needs: mainNeeds }, { needs: mainNeeds }));
      for (let asked = 1; asked <= 6; asked++) {
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.chosen.length === asked);
      }
      assert.deepStrictEqual(new Set(recorded.cuts.chosen), new Set(["Wait"]));
      assert.deepStrictEqual(recorded.cuts.continued, []);
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.strictEqual((yield* router.placements()).t1?.accountId, MAIN_ACCOUNT_ID);
    }).pipe(Effect.provide(testLayer(recorded)));
  });
});

describe("HarnessSupervisor after a usage limit", () => {
  const cutRun = { threadId: "t1", runId: "t1-run" };
  const dry = "accounts_dry:t1";

  it.effect("holds a refused session until an account has room, then goes on once", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      const cutRuns = yield* CutRuns;
      yield* allOut(100);
      // Held before the failure goes out, so no coordinator hears of it.
      const waits = yield* supervisor.onTurnFailed(failed("t1", { limitRefused: true }));
      assert.isTrue(waits);
      assert.isTrue(cutRuns.waits(cutRun));
      yield* supervisor.onTurnSettled(turn({ isError: true, waits }));
      yield* recorded.cuts.until(() => recorded.notified.length === 1);
      assert.strictEqual(recorded.notified[0]?.topic, dry);
      for (let asked = 1; asked <= 3; asked++) {
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.chosen.length === asked);
      }
      assert.deepStrictEqual(recorded.cuts.chosen, ["Wait", "Wait", "Wait"]);
      assert.isTrue(cutRuns.waits(cutRun));
      assert.deepStrictEqual(recorded.cuts.released, []);

      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("1 hour");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(recorded.cuts.reasons, ["limit"]);
      // The next turn opens under the account it was placed on meanwhile.
      assert.deepStrictEqual(recorded.reopened, ["t1"]);
      assert.isFalse(cutRuns.waits(cutRun));
      assert.strictEqual(recorded.notified.length, 1);
      assert.include(recorded.withdrawn, dry);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("goes on at once on another account, held until the refused turn has ended", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, second } = yield* setUp;
      const cutRuns = yield* CutRuns;
      recorded.cuts.standing.set("t1-run", "ending");
      assert.isTrue(yield* refuse("t1"));
      yield* recorded.cuts.until(() => recorded.cuts.asked.length === 1);
      assert.deepStrictEqual(recorded.cuts.continued, []);
      assert.isTrue(cutRuns.waits(cutRun));
      recorded.cuts.standing.set("t1-run", "ready");
      yield* look(recorded, "1 second", () => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(recorded.cuts.reasons, ["limit"]);
      assert.deepStrictEqual(recorded.reopened, ["t1"]);
      assert.isFalse(cutRuns.waits(cutRun));
      // Nobody had to wait, so nobody is told.
      assert.deepStrictEqual(recorded.notified, []);
      assert.strictEqual((yield* router.placements()).t1?.accountId, second.id);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("lets go of a session that was stopped, closed or written to, and says so once", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      yield* allOut(LATER);
      yield* refuse("t1");
      yield* recorded.cuts.until(() => recorded.notified.length === 1);
      recorded.cuts.standing.set("t1-run", "over");
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, []);
      assert.deepStrictEqual(recorded.cuts.released, ["t1-run"]);
      // The owner did that, so nobody is told.
      assert.strictEqual(recorded.notified.length, 1);
      assert.include(recorded.withdrawn, dry);
      assert.isFalse((yield* CutRuns).waits(cutRun));
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("an open question holds it, on another account too, until it is answered", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor, second } = yield* setUp;
      yield* supervisor.onPrompt({ threadId: "t1", requestId: "q1", text: "Which list?" });
      recorded.cuts.standing.set("t1-run", "held");
      yield* refuse("t1");
      yield* recorded.cuts.until(() => recorded.cuts.asked.length === 1);
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.asked.length === 2);
      assert.deepStrictEqual(recorded.cuts.continued, []);
      assert.deepStrictEqual(recorded.reopened, []);
      yield* supervisor.onPromptClosed({ threadId: "t1", requestId: "q1" });
      recorded.cuts.standing.set("t1-run", "ready");
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.strictEqual((yield* router.placements()).t1?.accountId, second.id);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a session no account may take any more is let go", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      yield* allOut(100);
      // Kept apart, and no account takes it.
      yield* refuse("t1", {
        needs: { ticketCode: `${ALWAYS_RESERVED_TICKET_PREFIXES[0]}-1`, chrome: true },
      });
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.chosen, ["NoEligibleAccount"]);
      assert.deepStrictEqual(recorded.cuts.continued, []);
      // Its failure said that it waits, so the owner hears that it no longer does.
      assert.strictEqual(recorded.notified.at(-1)?.topic, pushNoticeTopic("t1"));
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a session on no account of ours has nowhere to go on and is let go at once", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      yield* refuse("stranger");
      yield* recorded.cuts.until(() => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.released, ["stranger-run"]);
      assert.deepStrictEqual(recorded.cuts.continued, []);
      assert.deepStrictEqual(
        recorded.notified.map((notice) => notice.topic),
        [pushNoticeTopic("stranger")],
      );
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect.each(["waiting", "cut short before the turn settled"] as const)(
    "a restart (%s) resumes the hold and sends one message",
    (when) => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const { router } = yield* setUp;
        yield* allOut(100);
        // The server that went away: its supervisor ends with it.
        yield* Effect.gen(function* () {
          const supervisor = yield* HarnessSupervisor;
          if (when === "waiting") yield* refuse("t1");
          else yield* supervisor.onTurnFailed(failed("t1", { limitRefused: true }));
        }).pipe(Effect.provide(Layer.fresh(supervisorLayer)), Effect.scoped);
        assert.deepStrictEqual(Object.keys(yield* router.waits()), ["t1"]);

        yield* Effect.gen(function* () {
          const supervisor = yield* HarnessSupervisor;
          // Known before anything asks, so a coordinator recovering its units hears nothing.
          assert.isTrue((yield* CutRuns).waits(cutRun));
          yield* look(recorded, HALF_MINUTE, () => recorded.cuts.chosen.at(-1) === "Wait");
          yield* TestClock.adjust("70 seconds");
          yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
          yield* TestClock.adjust("3 seconds");
          yield* supervisor.idle;
        }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
        assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
        assert.deepStrictEqual(recorded.cuts.reasons, ["limit"]);
        assert.deepStrictEqual(recorded.sent, []);
        assert.include(recorded.withdrawn, dry);
        assert.deepStrictEqual(yield* router.waits(), {});
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("cleaning up after the run before never wipes the newer wait from disk", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      yield* allOut(LATER);
      yield* refuse("t1");
      recorded.cuts.standing.set("t1-run", "over");
      // The owner's run is refused in the very moment the watch lets the old one go.
      const refused = yield* supervisor
        .onTurnFailed(failed("t1", { runId: "owner-run", limitRefused: true }))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* recorded.cuts.until(() => recorded.cuts.stored.includes("owner-run"));
      yield* TestClock.adjust(HALF_MINUTE);
      assert.isTrue(yield* Fiber.join(refused));
      // The router writes in turn, so nothing of the cleanup is still to come.
      yield* router.setWaiting("nobody", null);
      assert.strictEqual((yield* router.waits()).t1?.cut?.runId, "owner-run");
      assert.isTrue((yield* CutRuns).waits({ threadId: "t1", runId: "owner-run" }));
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("an account notice from before a restart goes, whatever cut the run off", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router } = yield* setUp;
      yield* allOut(100);
      yield* router.setWaiting("t1", needs, { runId: "t1-run", reason: "unreachable", tries: 1 });
      yield* TestClock.adjust("2 minutes");
      yield* Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
      // Told by the server that went away; this one never had to.
      assert.deepStrictEqual(recorded.notified, []);
      assert.include(recorded.withdrawn, dry);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a wait an older build left on disk goes on with the run it was for", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      // Older builds stored only what the thread needs, not which run was refused.
      yield* router.setWaiting("t1", needs);
      yield* router.setWaiting("moved-on", needs);
      recorded.cuts.lastFailed.set("moved-on", null);
      yield* Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        yield* recorded.cuts.until(() => recorded.withdrawn.includes("accounts_dry:moved-on"));
        // The router writes in turn, so the run it found is on file once this returns.
        yield* router.setWaiting("nobody", null);
        assert.isTrue((yield* CutRuns).waits(cutRun));
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(recorded.cuts.reasons, ["limit"]);
      assert.include(recorded.withdrawn, dry);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("room comes back during an outage: one wait, one message once Claude answers", () => {
    const recorded = recordingEngine();
    const outage = line(false);
    return Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      yield* allOut(40);
      yield* refuse("t1");
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.chosen.at(-1) === "Wait");
      assert.strictEqual(outage.checks, 0);
      yield* look(recorded, HALF_MINUTE, () => outage.checks === 1);
      assert.deepStrictEqual(recorded.cuts.continued, []);
      assert.strictEqual(Object.keys(yield* router.waits()).length, 1);
      outage.up = true;
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.sameMembers(
        [...new Set(recorded.withdrawn)],
        [dry, "cut_stuck:t1", "claude_unreachable"],
      );
    }).pipe(Effect.provide(testLayer(recorded, outage)));
  });

  it.effect("the accounts run out during an outage: it goes on once both are back", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      yield* supervisor.onTurnFailed(failed("t1", { unreachable: true }));
      yield* supervisor.onTurnSettled(turn({ isError: true, waits: true }));
      yield* allOut(40);
      yield* look(recorded, HALF_MINUTE, () => recorded.notified.length === 1);
      assert.strictEqual(recorded.notified[0]?.topic, dry);
      assert.deepStrictEqual(recorded.cuts.continued, []);
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.include(recorded.withdrawn, dry);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect.each([
    { before: { limitRefused: true }, owner: { unreachable: true } },
    { before: { unreachable: true }, owner: { limitRefused: true } },
  ])("the owner's own message ($owner) replaces the wait of the run before ($before)", (cuts) => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      const cutRuns = yield* CutRuns;
      yield* allOut(100);
      for (const patch of [cuts.before, { ...cuts.owner, runId: "owner-run" }]) {
        const waits = yield* supervisor.onTurnFailed(failed("t1", patch));
        yield* supervisor.onTurnSettled(turn({ isError: true, waits }));
      }
      assert.isFalse(cutRuns.waits(cutRun));
      assert.isTrue(cutRuns.waits({ ...cutRun, runId: "owner-run" }));
      assert.strictEqual((yield* router.waits()).t1?.cut?.runId, "owner-run");
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.chosen.length === 1);
      yield* TestClock.adjust("70 seconds");
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["owner-run"]);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });
});

describe("HarnessSupervisor with a wait that does not end", () => {
  const cut = (id: string, patch: Partial<TurnFailed> = {}) =>
    failed(id, { unreachable: true, ...patch });
  const stuck = "cut_stuck:t1";
  const notes = (recorded: Recorded, topic: string) =>
    recorded.notified.filter((notice) => notice.topic === topic);

  it.effect.each(["ending", "accounts", "chat"] as const)(
    "tells the owner once after ten minutes (%s), and goes on trying",
    (what) => {
      const recorded = recordingEngine();
      const { broken, standing } = recorded.cuts;
      return Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        if (what === "ending") standing.set("t1-run", "ending");
        else broken.add(what);
        yield* supervisor.onTurnFailed(cut("t1"));
        yield* TestClock.adjust("9 minutes");
        assert.deepStrictEqual(recorded.notified, []);
        yield* look(recorded, "2 minutes", () => recorded.notified.length === 1);
        assert.deepInclude(recorded.notified[0], {
          topic: stuck,
          threadId: "t1",
          nameChat: true,
        });
        yield* TestClock.adjust("2 hours");
        assert.strictEqual(recorded.notified.length, 1);
        assert.deepStrictEqual(recorded.cuts.continued, []);

        const withdrawn = recorded.withdrawn.length;
        if (what === "ending") standing.set("t1-run", "ready");
        else broken.delete(what);
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
        assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
        assert.include(recorded.withdrawn.slice(withdrawn), stuck);
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("tells the owner once when its next turn cannot be started, and goes on trying", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      recorded.cuts.broken.add("start");
      yield* supervisor.onTurnFailed(cut("t1"));
      for (let tries = 1; tries <= 40; tries++) {
        yield* look(recorded, "33 seconds", () => recorded.cuts.starting.length === tries);
        if (tries === 18) assert.deepStrictEqual(recorded.notified, []);
      }
      assert.deepStrictEqual(
        recorded.notified.map((notice) => notice.topic),
        [stuck],
      );
      recorded.cuts.broken.clear();
      yield* look(recorded, "33 seconds", () => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.include(recorded.withdrawn, stuck);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a start that failed once is no reason while no account has room", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      recorded.cuts.broken.add("start");
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.starting.length === 1);
      yield* allOut(LATER);
      for (let looks = 2; looks <= 30; looks++) {
        yield* look(recorded, "33 seconds", () => recorded.cuts.chosen.length === looks);
      }
      assert.deepStrictEqual(notes(recorded, stuck), []);
      assert.strictEqual(notes(recorded, "accounts_dry:t1").length, 1);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a refused turn that never ends is no longer looked at every second", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      yield* setUp;
      recorded.cuts.standing.set("t1-run", "ending");
      yield* refuse("t1");
      yield* look(recorded, "11 minutes", () => recorded.notified.length === 1);
      yield* TestClock.adjust("2 seconds");
      const asked = recorded.cuts.asked.length;
      yield* TestClock.adjust("1 minute");
      assert.isAtMost(recorded.cuts.asked.length - asked, 3);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("takes the note back once the wait is an ordinary one again", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      yield* allOut(LATER);
      recorded.cuts.broken.add("accounts");
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* look(recorded, "11 minutes", () => recorded.notified.length === 1);
      assert.notInclude(recorded.withdrawn, stuck);
      recorded.cuts.broken.clear();
      yield* look(recorded, HALF_MINUTE, () => recorded.withdrawn.includes(stuck));
      assert.isTrue((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      // Once per wait, however often it gets stuck.
      recorded.cuts.broken.add("accounts");
      yield* TestClock.adjust("1 hour");
      assert.strictEqual(notes(recorded, stuck).length, 1);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("takes a note from before a restart back, once, when nothing is stuck any more", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router } = yield* setUp;
      yield* allOut(LATER);
      yield* router.setWaiting("t1", needs, { runId: "t1-run", reason: "unreachable", tries: 1 });
      yield* Effect.gen(function* () {
        yield* HarnessSupervisor;
        const takenBack = () => recorded.withdrawn.filter((topic) => topic === stuck).length;
        yield* look(recorded, "2 minutes", () => takenBack() === 1);
        const looks = recorded.cuts.chosen.length;
        for (let next = 1; next <= 3; next++) {
          yield* look(recorded, "33 seconds", () => recorded.cuts.chosen.length === looks + next);
        }
        // It still waits, for an account.
        assert.isTrue((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
        assert.strictEqual(takenBack(), 1);
        // Stuck for real now, it says so and takes that back as well.
        recorded.cuts.broken.add("accounts");
        yield* look(recorded, "11 minutes", () => notes(recorded, stuck).length === 1);
        recorded.cuts.broken.clear();
        yield* look(recorded, "2 minutes", () => takenBack() === 2);
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a note that could not be sent is sent at the next look", () => {
    const recorded = recordingEngine({ failNotifies: 1 });
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      recorded.cuts.broken.add("accounts");
      yield* supervisor.onTurnFailed(cut("t1"));
      yield* look(recorded, "12 minutes", () => recorded.notified.length === 1);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a wait an older build left on disk is looked for until its chat can be read", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const router = yield* AccountRouter;
      yield* router.setWaiting("t1", needs);
      recorded.cuts.broken.add("chat");
      yield* Effect.gen(function* () {
        const supervisor = yield* HarnessSupervisor;
        yield* TestClock.adjust("9 minutes");
        assert.deepStrictEqual(recorded.notified, []);
        yield* look(recorded, "2 minutes", () => recorded.notified.length === 1);
        assert.strictEqual(recorded.notified[0]?.topic, stuck);
        yield* TestClock.adjust("1 hour");
        assert.strictEqual(recorded.notified.length, 1);
        recorded.cuts.broken.clear();
        yield* look(recorded, "2 minutes", () => recorded.withdrawn.includes(stuck));
        yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
        yield* TestClock.adjust("3 seconds");
        yield* supervisor.idle;
      }).pipe(Effect.provide(Layer.fresh(supervisorLayer)));
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(yield* router.waits(), {});
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect(
    "an account that shows room and refuses again is tried less often, then no more",
    () => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const { router, supervisor } = yield* setUp;
        // Chrome keeps it on Main, whose other sessions still get through.
        const refused = (runId: string) => refuse("t1", { runId, needs: mainNeeds });
        const showsRoom = router.recordRateLimit(MAIN_ACCOUNT_ID, {
          status: "allowed",
          rateLimitType: "five_hour",
          utilization: 0.1,
          resetsAt: LATER,
        });
        const holds = [0, 2, 5, 15, 30];
        for (const [index, minutes] of holds.entries()) {
          const runId = `run-${index + 1}`;
          assert.isTrue(yield* refused(runId));
          yield* showsRoom;
          assert.strictEqual((yield* router.waits()).t1?.cut?.tries, index + 1);
          yield* TestClock.adjust(`${Math.max(minutes * 60 - 30, 0)} seconds`);
          assert.strictEqual(recorded.cuts.continued.length, index);
          yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.includes(runId));
          yield* TestClock.adjust("3 seconds");
          yield* supervisor.idle;
        }
        assert.deepStrictEqual(notes(recorded, pushNoticeTopic("t1")), []);
        // Refused before it starts, so no turn settles after it.
        const refusedStart = (runId: string) =>
          supervisor.onTurnFailed(failed("t1", { runId, limitRefused: true, needs: mainNeeds }));
        assert.isFalse(yield* refusedStart("run-6"));
        yield* showsRoom;
        yield* TestClock.adjust("2 hours");
        yield* supervisor.idle;
        assert.strictEqual(recorded.cuts.continued.length, holds.length);
        assert.strictEqual(notes(recorded, pushNoticeTopic("t1")).length, 1);
        // The owner writes in it: that one waits like any first one.
        assert.isTrue(yield* refusedStart("owner-run"));
        assert.strictEqual((yield* router.waits()).t1?.cut?.tries, 1);
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("going through the accounts is no loop: each may refuse once without a delay", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router, supervisor, second } = yield* setUp;
      const third = yield* router.addTokenAccount({
        label: "Third",
        reservedFor: null,
        token: "tok-3",
      });
      yield* refuse("t1", { runId: "run-1" });
      yield* recorded.cuts.until(() => recorded.cuts.released.includes("run-1"));
      yield* supervisor.onQueryPlaced({ threadId: "t1", accountId: second.id });
      yield* refuse("t1", { runId: "run-2" });
      yield* recorded.cuts.until(() => recorded.cuts.released.includes("run-2"));
      yield* supervisor.onQueryPlaced({ threadId: "t1", accountId: third.id });
      assert.deepStrictEqual(recorded.cuts.continued, ["run-1", "run-2"]);
      // Back on one that refused before, it is the second time, wherever else there is room.
      yield* supervisor.onQueryPlaced({ threadId: "t1", accountId: MAIN_ACCOUNT_ID });
      for (const { id } of [second, third]) {
        yield* router.recordRateLimit(id, { status: "allowed" });
      }
      yield* refuse("t1", { runId: "run-3" });
      yield* TestClock.adjust("90 seconds");
      assert.strictEqual(recorded.cuts.continued.length, 2);
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.includes("run-3"));
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect.each(["a finished turn", "a long stretch of work"] as const)(
    "%s starts the count of refusals again",
    (progress) => {
      const recorded = recordingEngine();
      return Effect.gen(function* () {
        const { router, supervisor } = yield* setUp;
        for (let round = 1; round <= 8; round++) {
          const runId = `run-${round}`;
          const workedMs = progress === "a long stretch of work" ? 10 * 60_000 : 0;
          assert.isTrue(yield* refuse("t1", { runId, workedMs, needs: mainNeeds }));
          yield* router.recordRateLimit(MAIN_ACCOUNT_ID, { status: "allowed" });
          yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.includes(runId));
          yield* TestClock.adjust("3 seconds");
          yield* supervisor.idle;
          if (progress === "a finished turn") yield* supervisor.onTurnSettled(turn());
        }
        assert.strictEqual(recorded.cuts.continued.length, 8);
      }).pipe(Effect.provide(testLayer(recorded)));
    },
  );

  it.effect("after a good turn its account's limits are read, after a failed one not", () =>
    Effect.gen(function* () {
      const { router, supervisor } = yield* setUp;
      const asked: Array<string> = [];
      yield* router.readLimitsWith((account) =>
        Effect.sync(() => {
          asked.push(account.id);
          return null;
        }),
      );
      yield* supervisor.onTurnSettled(turn({ isError: true }));
      yield* supervisor.idle;
      assert.deepStrictEqual(asked, []);
      yield* supervisor.onTurnSettled(turn());
      yield* supervisor.idle;
      assert.deepStrictEqual(asked, [MAIN_ACCOUNT_ID]);
    }).pipe(Effect.provide(testLayer(recordingEngine()))),
  );

  it.effect("a session on its way is not started a second time", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      recorded.cuts.start.takes = Duration.seconds(40);
      // The refused turn's own way on is still under way when the watch looks.
      yield* refuse("t1");
      yield* recorded.cuts.until(() => recorded.cuts.starting.length === 1);
      // Its new turn shows already, which is not the owner moving on.
      recorded.cuts.standing.set("t1-run", "over");
      yield* TestClock.adjust("35 seconds");
      assert.isTrue((yield* CutRuns).waits({ threadId: "t1", runId: "t1-run" }));
      assert.deepStrictEqual(recorded.reopened, ["t1"]);
      yield* look(recorded, "5 seconds", () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("1 minute");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
      assert.deepStrictEqual(recorded.reopened, ["t1"]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a session that went on while the watch looked gets no note any more", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { router } = yield* setUp;
      recorded.cuts.standing.set("t1-run", "ending");
      yield* refuse("t1");
      yield* TestClock.adjust("29500 millis");
      recorded.cuts.standing.set("t1-run", "ready");
      recorded.cuts.choosing.meanwhile = recorded.cuts
        .until(() => recorded.cuts.released.length === 1)
        .pipe(
          Effect.andThen(allOut(LATER)),
          Effect.provideService(AccountRouter, router),
          Effect.orDie,
        );
      yield* look(recorded, "500 millis", () => recorded.cuts.chosen.length === 1);
      yield* (yield* HarnessSupervisor).idle;
      assert.deepStrictEqual(recorded.cuts.chosen, ["Wait"]);
      assert.deepStrictEqual(recorded.notified, []);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a session found ready twice in the same moment is started once", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      yield* setUp;
      recorded.cuts.start.takes = Duration.seconds(40);
      recorded.cuts.standing.set("t1-run", "ending");
      yield* refuse("t1");
      yield* TestClock.adjust("29500 millis");
      recorded.cuts.standing.set("t1-run", "ready");
      yield* look(
        recorded,
        "500 millis",
        () => recorded.cuts.starting.length > 0 && recorded.cuts.chosen.length === 1,
      );
      yield* look(recorded, "50 seconds", () => recorded.cuts.released.length === 1);
      assert.deepStrictEqual(recorded.cuts.starting, ["t1-run"]);
      assert.deepStrictEqual(recorded.reopened, ["t1"]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a start that failed is tried again at the next look", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const { supervisor } = yield* setUp;
      recorded.cuts.broken.add("start");
      yield* refuse("t1");
      yield* TestClock.adjust("10 seconds");
      assert.deepStrictEqual(recorded.reopened, ["t1"]);
      recorded.cuts.broken.clear();
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.released.length === 1);
      yield* TestClock.adjust("3 seconds");
      yield* supervisor.idle;
      assert.deepStrictEqual(recorded.cuts.continued, ["t1-run"]);
    }).pipe(Effect.provide(testLayer(recorded)));
  });

  it.effect("a turn cut off while its session is still being started is no new wait", () => {
    const recorded = recordingEngine();
    return Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const router = yield* AccountRouter;
      recorded.cuts.start.takes = Duration.seconds(5);
      yield* supervisor.onTurnFailed(cut("t1", { runId: "run-1" }));
      yield* look(recorded, HALF_MINUTE, () => recorded.cuts.starting.length === 1);
      yield* supervisor.onTurnFailed(cut("t1", { runId: "run-2" }));
      assert.strictEqual((yield* router.waits()).t1?.cut?.tries, 2);
    }).pipe(Effect.provide(testLayer(recorded)));
  });
});
