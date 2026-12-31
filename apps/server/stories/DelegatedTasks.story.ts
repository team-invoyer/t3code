import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  RunId,
  RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { WAITS_FOR_PROVIDER_CODE } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import {
  AccountRouter,
  AccountWait,
  MAIN_ACCOUNT_ID,
} from "../src/harness/accounts/AccountRouter.ts";
import { ProjectFolders } from "../src/harness/projects/ProjectFolders.ts";
import { ProjectRepositories } from "../src/harness/projects/ProjectRepositories.ts";
import { make as makeEngine } from "../src/harness/units/engineLive.ts";
import { HarnessEngine } from "../src/harness/units/HarnessEngine.ts";
import { HarnessSupervisor } from "../src/harness/units/Supervisor.ts";
import {
  line,
  recordingEngine,
  supervisorLayerTest,
} from "../src/harness/units/testEngine.testkit.ts";
import { OwnerNotices } from "../src/harness/waiting/OwnerNotices.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import type { ProjectionStoreV2Shape } from "../src/orchestration-v2/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../src/orchestration-v2/ProviderSessionManager.ts";
import { ThreadLaunchService } from "../src/orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../src/orchestration-v2/ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "../src/orchestration-v2/UsageLimitRecoveryWorker.ts";
import { ProjectService } from "../src/project/ProjectService.ts";
import * as Scheduler from "../src/scheduling/Scheduler.ts";
import { ServerSettingsService } from "../src/serverSettings.ts";
import { ThreadWorktreeRestore } from "../src/workspace/restoreMissingWorktree.ts";
import { TaskFolders } from "../src/workspace/TaskFolders.ts";
import { StepFailed } from "../testkit/story/Report.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";

/** Settlement by age or a merged pull request, which must not close a thread that goes on. */
const rejectedAutoSettle = (threadId: ThreadId): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: "thread.auto-settle",
  threadId,
  build: Effect.fnUntraced(function* (ctx, id) {
    return {
      type: "thread.auto-settle" as const,
      commandId: ctx.nextCommandId("auto-settle"),
      threadId: id,
      snapshotAt: yield* DateTime.now,
    };
  }),
});

const remoteChild = {
  environmentId: EnvironmentId.make("box"),
  threadId: Thread.ref("remote"),
  label: "Box",
};

describe("Spec: Delegated Completion Delivery", () => {
  const story = Story.make({ name: "delegated-completion" });

  const referenceStory = Story.make({
    name: "delegated-references",
    providers: { codex: { prefersMessageReferences: true } },
  });

  const taskReference = /^.*task_status .*"taskId":"node:delegated-task:[^"]+"}$/;

  it.effect("waits for an unread child steer before waking the parent", () => {
    const parent = Thread.ref("steer-parent");
    const child = Thread.ref("steer-child");
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(Provider.assistantMessage(child, "DIFF_REVIEWED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /DIFF_REVIEWED/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(child, "review the follow-up")),
      Story.turnStarts(child, "review the follow-up"),
      Story.when(Thread.steer(child, "check the tests too")),
      Story.call(Provider.steerTurn, { threadId: child }),
      Story.succeed(Provider.steerTurn),
      Story.emit(Provider.steerUpdated(child, { status: "pending" })),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(child, "check the tests too"),
      Story.projection(parent, (p) => {
        assert.lengthOf(p.subagents, 2);
        assert.isNull(p.subagents[1]?.result);
      }),
      Story.emit(Provider.assistantMessage(child, "TESTS_REVIEWED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /TESTS_REVIEWED/),
      Story.emit(Provider.turnCompleted(parent)),
    );
  });

  it.effect("an approval answered for a child reaches it once, and none that was stopped", () => {
    const parent = Thread.ref("approving-parent");
    const cart = Thread.ref("approving-cart");
    const menu = Thread.ref("approving-menu");
    const accept = { decision: "accept" } as const;
    return story(
      Story.runningTurn(parent, "delegate both"),
      Story.when(Thread.delegate(parent, "build the cart", { as: cart, completionWake: "always" })),
      Story.turnStarts(cart),
      Story.when(Thread.delegate(parent, "build the menu", { as: menu, completionWake: "always" })),
      Story.turnStarts(menu),
      Story.emit(Provider.approvalRequest(cart, { id: "req-cart" })),
      Story.emit(Provider.approvalRequest(menu, { id: "req-menu" })),

      Story.when(Thread.respond(cart, "req-cart", accept)),
      Story.call(Provider.respondToRuntimeRequest, {
        requestId: RuntimeRequestId.make("req-cart"),
        decision: "accept",
      }),
      Story.succeed(Provider.respondToRuntimeRequest),
      // The same card, clicked in another window.
      Story.when(Thread.respond(cart, "req-cart", accept)),
      Story.rejected("OrchestratorDispatchError", /has already been answered/),
      Story.projection(menu, (p) => {
        assert.deepEqual(
          p.runtimeRequests.map(({ status }) => status),
          ["pending"],
        );
      }),

      Story.when(Thread.stop(menu)),
      Story.turnInterrupts(menu),
      Story.call(Provider.steerTurn, { threadId: parent }),
      Story.succeed(Provider.steerTurn),
      Story.when(Thread.respond(menu, "req-menu", accept)),
      Story.rejected("OrchestratorDispatchError", /is no longer open/),
    );
  });

  it.effect(
    "wakes an idle parent when an async delegated child finishes and marks delivery delivered",
    () => {
      const parent = Thread.ref("wake-parent");
      const child = Thread.ref("wake-child");
      return referenceStory(
        Story.runningTurn(parent, "delegate a review"),
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /review diff/),

        // Parent finishes its own turn while the child is still running.
        Story.emit(Provider.turnCompleted(parent)),

        // Child produces its answer and completes -> continuation worker automatically wakes parent.
        Story.emit(Provider.assistantMessage(child, "FOUND_BUG_42")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, taskReference),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "completed");
          assert.equal(task.result, "FOUND_BUG_42");
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "batches sibling completions into one queued wake, rewrites on partial ack, and cancels once all are acked",
    () => {
      const parent = Thread.ref("batch-parent");
      const first = Thread.ref("batch-first");
      const second = Thread.ref("batch-second");
      return referenceStory(
        Story.runningTurn(parent, "spawn two workers"),
        Story.when(Thread.delegate(parent, "worker one", { as: first, completionWake: "always" })),
        Story.turnStarts(first, /worker one/),

        Story.when(Thread.delegate(parent, "worker two", { as: second, completionWake: "always" })),
        Story.turnStarts(second, /worker two/),

        // First child finishes while parent is running; provider declines live steer -> queues wake.
        Story.emit(Provider.assistantMessage(first, "RESULT_ONE")),
        Story.emit(Provider.turnCompleted(first)),
        Story.call(Provider.steerTurn, {
          threadId: parent,
          text: taskReference,
          delegatedCompletion: true,
        }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),

        // Second child finishes while wake is queued -> batched into the same queued wake.
        Story.emit(Provider.assistantMessage(second, "RESULT_TWO")),
        Story.emit(Provider.turnCompleted(second)),

        Story.runs(parent, ["running", "queued"]),

        // Acknowledging the first child rewrites the queued wake to contain only the second child.
        Story.when(Thread.acknowledgeDelegated(parent, first)),
        Story.projection(parent, (p) => {
          const queuedWake = p.runs.find((r) => r.status === "queued");
          assert.isDefined(queuedWake);
          const wakeMessage = p.messages.find((m) => m.id === queuedWake.userMessageId);
          assert.isDefined(wakeMessage);
          assert.notInclude(wakeMessage.text, "RESULT_ONE");
          assert.include(wakeMessage.text, "RESULT_TWO");
        }),

        // Acknowledging the second child cancels the queued wake completely.
        Story.when(Thread.acknowledgeDelegated(parent, second)),
        Story.runs(parent, ["running", "cancelled"]),
        Story.projection(parent, (p) => {
          assert.isNull(p.runs[0]?.delegatedCompletion?.delivery ?? null);
        }),

        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "treats repeated acknowledge and dispose with distinct command IDs as idempotent no-ops and never revives disposed",
    () => {
      const parent = Thread.ref("idempotent-parent");
      const child = Thread.ref("idempotent-child");
      return story(
        Story.runningTurn(parent, "start task"),
        Story.when(Thread.delegate(parent, "child job", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /child job/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "DONE_JOB")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /DONE_JOB/),
        Story.emit(Provider.turnCompleted(parent)),

        // Repeated acknowledge stays acknowledged.
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "acknowledged");
        }),

        // Repeated dispose stays disposed, and a stale acknowledge after dispose never revives it.
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.disposeDelegated(parent, child)),
        Story.when(Thread.acknowledgeDelegated(parent, child)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect.each(["interrupt", "stop"] as const)(
    "[#64596] a shared remote reply survives a turn interrupt but not Stop (%s)",
    (action) => {
      const parent = Thread.ref("shared-reply");
      const answer = RunId.make("run:answer");
      const stop = action === "stop";
      return story(
        Story.runningTurn(parent, "ask about docs"),
        Story.when(Thread.delegate(parent, "docs", { remoteChild })),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(Thread.send(parent, "ask about tests")),
        Story.turnStarts(parent),
        Story.when(Thread.delegate(parent, "tests", { remoteChild })),

        // Both follow-ups landed in one remote turn. The second caller claims its reply first.
        Story.when(Thread.completeRemoteDelegated(parent, 1, answer, "BOTH_DONE")),
        Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.when(Thread.completeRemoteDelegated(parent, 0, answer, "BOTH_DONE")),
        Story.when(Thread.interrupt(parent, { holdQueue: stop })),
        Story.turnInterrupts(parent),
        ...(stop
          ? []
          : [Story.turnStarts(parent, /BOTH_DONE/), Story.emit(Provider.turnCompleted(parent))]),
        Story.projection(parent, ({ subagents }) => {
          assert.deepEqual(
            subagents.map((task) => task.completionDelivery?.state),
            [stop ? "disposed" : "delivered", "disposed"],
          );
        }),
      );
    },
  );

  it.effect(
    "[#64596] an interrupted wake hands its shared remote reply back to its parent run",
    () => {
      const parent = Thread.ref("shared-wake-reply");
      const answer = RunId.make("run:answer");
      return story(
        Story.runningTurn(parent, "ask about docs and build"),
        Story.when(Thread.delegate(parent, "docs", { remoteChild })),
        Story.when(Thread.delegate(parent, "build", { remoteChild })),
        Story.emit(Provider.turnCompleted(parent)),
        Story.when(
          Thread.completeRemoteDelegated(parent, 1, RunId.make("run:build"), "BUILD_DONE"),
        ),
        Story.turnStarts(parent, /BUILD_DONE/),
        Story.when(Thread.delegate(parent, "tests", { remoteChild })),

        // The wake's own follow-up claims the reply that the first run also waits for.
        Story.when(Thread.completeRemoteDelegated(parent, 2, answer, "BOTH_DONE")),
        Story.call(Provider.steerTurn, { threadId: parent, delegatedCompletion: true }),
        Story.fail(Provider.steerTurn, Provider.steerDeclined()),
        Story.when(Thread.completeRemoteDelegated(parent, 0, answer, "BOTH_DONE")),
        Story.when(Thread.interrupt(parent, { holdQueue: false })),
        Story.turnInterrupts(parent),
        Story.turnStarts(parent, /BOTH_DONE/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "interrupting a completion wake disposes both cohorts and ignores late child results",
    () => {
      const parent = Thread.ref("interrupt-wake-parent");
      const round1 = Thread.ref("interrupt-wake-round1");
      const round2 = Thread.ref("interrupt-wake-round2");
      return story(
        Story.runningTurn(parent, "kick off round 1"),
        Story.when(Thread.delegate(parent, "round 1", { as: round1, completionWake: "always" })),
        Story.turnStarts(round1, /round 1/),
        Story.emit(Provider.turnCompleted(parent)),

        // Round 1 finishes -> wake run starts on parent and delegates round 2.
        Story.emit(Provider.assistantMessage(round1, "ROUND_1_DONE")),
        Story.emit(Provider.turnCompleted(round1)),
        Story.turnStarts(parent, /ROUND_1_DONE/),
        Story.when(Thread.delegate(parent, "round 2", { as: round2, completionWake: "always" })),
        Story.turnStarts(round2, /round 2/),

        // User interrupts the wake run -> both cohorts are stopped and both tasks are disposed.
        Story.when(Thread.interrupt(parent)),
        Story.turnInterrupts(parent),
        Story.projection(parent, (p) => {
          assert.equal(p.runs[0]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.runs[1]?.delegatedCompletion?.disposition, "stopped");
          assert.equal(p.subagents[0]?.completionDelivery?.state, "disposed");
          assert.equal(p.subagents[1]?.completionDelivery?.state, "disposed");
        }),

        // Round 2 finishes later -> records result while staying disposed and never wakes parent.
        Story.emit(Provider.assistantMessage(round2, "LATE_ROUND_2")),
        Story.emit(Provider.turnCompleted(round2)),
        Story.runs(parent, ["completed", "interrupted"]),
        Story.projection(parent, (p) => {
          const late = p.subagents[1];
          assert.equal(late?.status, "completed");
          assert.equal(late?.completionDelivery?.state, "disposed");
        }),
      );
    },
  );

  it.effect.each([
    { action: "interrupting a later turn keeps", stop: false, rows: ["running"] },
    { action: "Stop on a later turn ends", stop: true, rows: ["interrupted"] },
  ])("[#64706] $action the row of a task an earlier turn delegated", ({ stop, rows }) => {
    const parent = Thread.ref(`interrupt-later-parent-${stop}`);
    const child = Thread.ref(`interrupt-later-child-${stop}`);
    return story(
      Story.runningTurn(parent, "delegate a review"),
      Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /review diff/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.send(parent, "something else")),
      Story.turnStarts(parent, "something else"),

      Story.when(Thread.interrupt(parent, { holdQueue: stop })),
      Story.turnInterrupts(parent),
      ...(stop ? [Story.turnInterrupts(child)] : []),
      Story.runs(parent, ["completed", "interrupted"]),
      Story.projection(parent, (p) => {
        assert.deepEqual(
          p.turnItems.flatMap((item) => (item.type === "subagent" ? [item.status] : [])),
          rows,
        );
      }),
      ...(stop
        ? []
        : [
            Story.emit(Provider.assistantMessage(child, "DIFF_REVIEWED")),
            Story.emit(Provider.turnCompleted(child)),
            Story.turnStarts(parent, /DIFF_REVIEWED/),
            Story.emit(Provider.turnCompleted(parent)),
          ]),
    );
  });

  it.effect("waits for a child's self-queued run before settling and waking the parent", () => {
    const parent = Thread.ref("self-queued-parent");
    const child = Thread.ref("self-queued-child");
    return story(
      Story.runningTurn(parent, "delegate multi-step child"),
      Story.when(Thread.delegate(parent, "step 1", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /step 1/),
      Story.emit(Provider.turnCompleted(parent)),

      // Child queues a follow-up on its own thread before finishing step 1.
      Story.when(Thread.queue(child, "step 2")),
      Story.emit(Provider.assistantMessage(child, "INTERMEDIATE_STEP_1")),
      Story.emit(Provider.turnCompleted(child)),

      // Step 2 starts on child; parent's delegated task is still running (not settled on step 1).
      Story.turnStarts(child, "step 2"),
      Story.projection(parent, (p) => {
        assert.notEqual(p.subagents[0]?.status, "completed");
      }),

      // Once step 2 finishes, child settles and wakes parent with step 2's final answer.
      Story.emit(Provider.assistantMessage(child, "FINAL_STEP_2")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /FINAL_STEP_2/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.runs(parent, ["completed", "completed"]),
    );
  });
});

/**
 * High-consequence regression guards migrated from DelegatedCompletionDelivery & RestartContinuation.
 */
describe("Regressions: Delegated Completion & Restart Recovery", () => {
  const autoContinueStory = Story.make({
    name: "delegated-restart-regressions-on",
    continueThreadsAfterServerUpdate: true,
  });

  const noContinueStory = Story.make({
    name: "delegated-restart-regressions-off",
    continueThreadsAfterServerUpdate: false,
  });

  it.effect(
    "[PR #15323] holds a restart-cancelled child for its continuation's result before waking the parent",
    () => {
      const parent = Thread.ref("hold-child-parent");
      const child = Thread.ref("hold-child-worker");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate resilient worker"),
        Story.when(Thread.delegate(parent, "deep audit", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /deep audit/),
        Story.emit(Provider.turnCompleted(parent)),

        // Server restarts while child is running -> child continues; parent does NOT prematurely settle it.
        Story.reconcile("startup"),
        Story.turnStarts(child),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "running");
          assert.equal(p.runs.length, 1);
        }),

        // Continuation finishes -> parent wakes with the continuation's result.
        Story.emit(Provider.assistantMessage(child, "RESUMED_AUDIT_RESULT")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /RESUMED_AUDIT_RESULT/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect(
    "[#63204] holds a follow-up whose awaited command a restart cut after a later follow-up",
    () => {
      const parent = Thread.ref("cut-wait-parent");
      const child = Thread.ref("cut-wait-child");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate the build"),
        Story.when(Thread.delegate(parent, "get ready", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /get ready/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "READY")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /READY/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.send(child, "build and wait")),
        Story.turnStarts(child, "build and wait"),
        Story.emit(
          Provider.backgroundTasks(child, [{ taskId: "build", kind: "command", awaited: true }]),
        ),
        Story.emit(Provider.assistantMessage(child, "INTERIM")),
        Story.emit(Provider.turnCompleted(child)),

        Story.when(Thread.send(child, "one more note")),
        Story.turnStarts(child, "one more note"),
        Story.emit(Provider.assistantMessage(child, "NOTED")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /NOTED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.reconcile("startup"),
        Story.turnStarts(child, /build/),
        Story.projection(parent, (p) => {
          assert.deepEqual(
            p.subagents.map((task) => task.result),
            ["READY", null, "NOTED"],
          );
        }),
        Story.emit(Provider.assistantMessage(child, "FINAL")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /FINAL/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect.each([
    { asked: "only the first follow-up", first: { required: ["built"] }, second: undefined },
    { asked: "only the second follow-up", first: undefined, second: { required: ["note"] } },
  ])(
    "[#65222] a cut command's rerun owes its own follow-up's result when $asked asked for one",
    ({ first, second }) => {
      const parent = Thread.ref("cut-schema-parent");
      const child = Thread.ref("cut-schema-child");
      return autoContinueStory(
        Story.runningTurn(parent, "delegate the build"),
        Story.when(Thread.delegate(parent, "get ready", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /get ready/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "READY")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /READY/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(
          Thread.send(child, "build and wait", first === undefined ? {} : { outputSchema: first }),
        ),
        Story.turnStarts(child, /build and wait/),
        Story.emit(
          Provider.backgroundTasks(child, [{ taskId: "build", kind: "command", awaited: true }]),
        ),
        Story.emit(Provider.assistantMessage(child, "INTERIM")),
        Story.emit(Provider.turnCompleted(child)),

        Story.when(
          Thread.send(child, "one more note", second === undefined ? {} : { outputSchema: second }),
        ),
        Story.turnStarts(child, /one more note/),
        Story.emit(Provider.assistantMessage(child, "NOTED")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /NOTED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.reconcile("startup"),
        Story.turnStarts(child, /build/),
        Story.projection(child, (p) => {
          const rerun = p.runs.find((run) => run.restartContinuationOfRunId !== undefined);
          assert.isDefined(rerun);
          assert.deepEqual(rerun.outputSchema, first);
        }),
        Story.emit(Provider.assistantMessage(child, "FINAL")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /FINAL/),
        Story.emit(Provider.turnCompleted(parent)),
      );
    },
  );

  it.effect("[PR #15323] settles a restart-cancelled child when continuation is disabled", () => {
    const parent = Thread.ref("no-cont-child-parent");
    const child = Thread.ref("no-cont-child-worker");
    return noContinueStory(
      Story.runningTurn(parent, "delegate worker"),
      Story.when(Thread.delegate(parent, "work", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /work/),
      Story.emit(Provider.turnCompleted(parent)),

      // Restart with continuation disabled cancels child -> child settles and wakes parent.
      Story.reconcile("startup"),
      Story.turnStarts(parent),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        assert.notEqual(p.subagents[0]?.status, "running");
      }),
    );
  });

  it.effect(
    "stopping a delegated child with a queued message does not report the task ended until discarded",
    () => {
      const parent = Thread.ref("stop-race-parent");
      const child = Thread.ref("stop-race-child");
      return noContinueStory(
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),

        // User queues a follow-up in the child pane, then presses Stop there.
        Story.when(
          Thread.queue(child, "Actually, do it this way"),
          Thread.interrupt(child, { holdQueue: true }),
        ),
        Story.turnInterrupts(child),
        Story.runs(child, ["interrupted", "queued:held"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.notInclude(["completed", "failed", "cancelled", "interrupted"], task.status);
          assert.isFalse(
            p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
          );
        }),

        // Discarding the held message leaves the stopped run as the task's result.
        Story.when(Thread.cancelQueued(child)),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "interrupted");
        }),
      );
    },
  );

  it.effect(
    "stopping a usage-limited delegated child with a queued agent follow-up settles the parent task",
    () => {
      const parent = Thread.ref("stop-limit-agent-parent");
      const child = Thread.ref("stop-limit-agent-child");
      return noContinueStory(
        Story.runningTurn(parent, "Delegate the work"),
        Story.when(Thread.delegate(parent, "Do the work", { as: child, completionWake: "always" })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(parent)),

        // An agent follow-up (no delegatedTaskId) is queued while the child hits its usage limit.
        Story.when(
          Thread.queue(child, "Check one more case", {
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        Story.emit(
          Provider.turnFailed(child, {
            message: "Usage limit reached",
            class: "usage_limit",
            code: "usage_limit",
            resetInMs: 60 * 60_000,
          }),
        ),
        Story.runs(child, ["failed", "queued"]),

        // Stopping the child holds the queued agent run, so the parent must receive the failure.
        Story.when(Thread.stop(child)),
        Story.runs(child, ["failed", "queued:held"]),
        Story.turnStarts(parent),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.status, "failed");
          assert.isTrue(
            p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
          );
        }),
      );
    },
  );

  it.effect("a delegated child that fails to start reaches its parent after a failed read", () => {
    const parent = Thread.ref("terminal-retry-parent");
    const child = Thread.ref("terminal-retry-child");
    const childError = "Failed to initialize session: No space left on device";
    let failNextRead = false;
    const retryStory = Story.make({
      name: "delegated-terminal-retry",
      providers: { codex: { driver: "codex", scriptEnsureThread: true } },
      wrapProjectionStore: (store) => ({
        ...store,
        getThreadRecords: Effect.fn("test.getThreadRecords")(function* (threadId, fields, filter) {
          if (failNextRead && filter?.subagentChildThreadIds !== undefined) {
            failNextRead = false;
            return yield* new ProjectionStore.ProjectionStoreReadError({ threadId });
          }
          return yield* store.getThreadRecords(threadId, fields, filter);
        }),
      }),
    });
    return retryStory(
      Story.when(Thread.create(parent), Thread.send(parent, "Delegate a review")),
      Story.call(Provider.ensureThread, { threadId: parent }),
      Story.succeed(Provider.ensureThread),
      Story.turnStarts(parent, "Delegate a review"),

      Story.when(
        Thread.delegate(parent, "Review the change", { as: child, completionWake: "always" }),
      ),
      Story.call(Provider.ensureThread, { threadId: child }),
      Story.projection(parent, () => {
        failNextRead = true;
      }),
      // Child startup attempts fail until retries exhaust, and the first parent lookup fails once.
      Story.fail(Provider.ensureThread, Provider.ensureThreadError(new Error(childError))),
      ...[1, 2, 4, 8].flatMap((seconds) => [
        Story.advance(`${seconds} seconds`),
        Story.call(Provider.ensureThread, { threadId: child }),
        Story.fail(Provider.ensureThread, Provider.ensureThreadError(new Error(childError))),
      ]),
      Story.emit(Provider.turnCompleted(parent)),
      Story.advance("30 seconds"),

      Story.turnStarts(parent),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, (p) => {
        assert.isFalse(failNextRead, "the injected read failed once");
        const task = p.subagents[0];
        assert.isDefined(task);
        assert.equal(task.status, "failed");
        assert.equal(task.result, childError);
        assert.isTrue(
          p.messages.some((message) => message.delegatedCompletion?.taskIds.includes(task.id)),
        );
      }),
    );
  });

  it.effect(
    "retries a delegated completion wake after backoff when the delivery run fails before its prompt lands",
    () => {
      const parent = Thread.ref("wake-retry-parent");
      const child = Thread.ref("wake-retry-child");
      const startStory = Story.make({ name: "delegated-wake-start-retry" });
      return startStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        // First wake run fails before the provider accepts the prompt.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(Provider.startTurn, Provider.startError("transient session busy")),

        // Still claimed (not falsely marked delivered) while waiting for backoff.
        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "claimed");
        }),

        // After 5s backoff, the retry wake starts and delivers the child result.
        Story.advance("5 seconds"),
        Story.turnStarts(parent, /CHECKS_PASSED/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.runs(parent, ["completed", "failed", "completed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "stops retrying a delegated completion wake after the retry budget is exhausted",
    () => {
      const parent = Thread.ref("wake-retry-cap-parent");
      const child = Thread.ref("wake-retry-cap-child");
      const capStory = Story.make({ name: "delegated-wake-start-retry-cap" });
      return capStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        // Attempt 1 fails -> 5s backoff.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 1", { refusedBeforePrompt: true }),
        ),
        Story.advance("5 seconds"),

        // Attempt 2 fails -> 30s backoff.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 2", { refusedBeforePrompt: true }),
        ),
        Story.advance("30 seconds"),

        // Attempt 3 fails -> budget exhausted, no further retry.
        Story.call(Provider.startTurn, { threadId: parent, text: /CHECKS_PASSED/ }),
        Story.fail(
          Provider.startTurn,
          Provider.startError("transient failure 3", { refusedBeforePrompt: true }),
        ),
        Story.advance("10 minutes"),

        Story.runs(parent, ["completed", "failed", "failed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect(
    "does not retry a delegated completion wake that failed after the provider accepted its prompt",
    () => {
      const parent = Thread.ref("wake-delivered-fail-parent");
      const child = Thread.ref("wake-delivered-fail-child");
      const deliveredFailStory = Story.make({ name: "delegated-wake-delivered-fail" });
      return deliveredFailStory(
        Story.runningTurn(parent, "Delegate work"),
        Story.when(Thread.delegate(parent, "Run checks", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /Run checks/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, "CHECKS_PASSED")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /CHECKS_PASSED/),
        Story.emit(Provider.turnFailed(parent, { message: "mid-turn provider failure" })),
        Story.advance("1 minute"),

        Story.runs(parent, ["completed", "failed"]),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.completionDelivery?.state, "delivered");
        }),
      );
    },
  );

  it.effect("keeps a finished delegate's session until its detached command ends", () => {
    let commandRunning = true;
    const detachedCommandStory = Story.make({
      name: "delegate-detached-command",
      providers: {
        codex: {
          capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
          backgroundTasksEndWithProcess: true,
          idleTimeoutMs: 30 * 60_000,
          hasPendingBackgroundWork: Effect.succeed(false),
          hasRunningDetachedCommand: Effect.sync(() => commandRunning),
        },
      },
    });
    const parent = Thread.ref("detached-command-parent");
    const child = Thread.ref("detached-command-child");
    return detachedCommandStory(
      Story.runningTurn(parent, "delegate a build"),
      Story.when(Thread.delegate(parent, "start build", { as: child, completionWake: "always" })),
      Story.turnStarts(child, /start build/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(
        Provider.turnItem(child, {
          id: "build",
          type: "command_execution",
          status: "running",
          input: "make",
        }),
      ),
      Story.emit(Provider.assistantMessage(child, "BUILD_STARTED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /BUILD_STARTED/),
      Story.emit(Provider.turnCompleted(parent)),

      Story.when(Thread.autoSettle(child)),
      Story.rejected("OrchestratorDispatchError", /still has a running background command/),
      Story.projection(child, (p) => {
        assert.isNull(p.thread.settledAt);
        assert.lengthOf(p.providerSessions, 1);
        commandRunning = false;
      }),
      Story.when(Thread.autoSettle(child)),
      Story.projection(child, (p) => {
        assert.isNotNull(p.thread.settledAt);
        assert.isEmpty(p.providerSessions);
      }),
    );
  });
});

describe("Regressions: sub-sessions cut off by a usage limit or an outage", () => {
  const story = Story.make({ name: "delegated-cut-off", continueThreadsAfterServerUpdate: true });
  const needs = { ticketCode: "JKLM-1", chrome: false };
  type Reason = "limit" | "unreachable";

  /** The real supervisor and engine over the story's orchestrator; accounts and line are ours. */
  const makeKit = () => {
    const recorded = recordingEngine();
    const outage = line();
    const bound = Deferred.makeUnsafe<Orchestrator.OrchestratorV2["Service"]>();
    const live = Deferred.await(bound).pipe(
      Effect.flatMap((orchestrator) =>
        makeEngine.pipe(
          Effect.provideService(Orchestrator.OrchestratorV2, orchestrator),
          Effect.provideService(ThreadManagementService, {
            getThreadRecords: orchestrator.getThreadRecords,
          } as never),
          Effect.provideService(ThreadLaunchService, {} as never),
          Effect.provideService(ProviderSessionManagerV2, {} as never),
          Effect.provideService(ProjectService, {} as never),
          Effect.provideService(ServerSettingsService, {} as never),
          Effect.provideService(ProjectFolders, {} as never),
          Effect.provideService(ProjectRepositories, {} as never),
          Effect.provideService(TaskFolders, {} as never),
          Effect.provideService(ThreadWorktreeRestore, {} as never),
          Effect.provideService(FileSystem.FileSystem, {} as never),
          Effect.provideService(Path.Path, {} as never),
          Effect.provideService(OwnerNotices, {} as never),
        ),
      ),
    );
    const layer = supervisorLayerTest(
      {
        cuts: recorded.cuts,
        engine: HarnessEngine.of({
          ...recorded.engine,
          cutStanding: Effect.fn("HarnessEngine.cutStanding")(function* (cut) {
            return yield* (yield* live).cutStanding(cut);
          }),
          continueCut: Effect.fn("HarnessEngine.continueCut")(function* (cut, reason) {
            yield* (yield* live).continueCut(cut, reason);
            yield* recorded.engine.continueCut(cut, reason);
          }),
          releaseCut: Effect.fn("HarnessEngine.releaseCut")(function* (cut) {
            yield* (yield* live).releaseCut(cut);
            yield* recorded.engine.releaseCut(cut);
          }),
        }),
      },
      outage,
    );

    const steps = Effect.gen(function* () {
      const supervisor = yield* HarnessSupervisor;
      const router = yield* AccountRouter;
      const runs = new Map<ThreadId, string>();
      /** Something the supervisor does or is told, as a step on `threadId`. */
      const act = (
        label: string,
        threadId: ThreadId,
        run: (
          id: ThreadId,
          runId: string,
          orchestrator: Orchestrator.OrchestratorV2["Service"],
        ) => Effect.Effect<void, { readonly message: string }>,
      ): CommandBuilder => ({
        _tag: "CommandBuilder",
        label,
        threadId,
        build: Effect.fnUntraced(function* (ctx, id) {
          yield* Deferred.succeed(bound, ctx.orchestrator);
          const failed = (cause: { readonly message: string }) =>
            new StepFailed({ message: cause.message });
          if (!runs.has(id)) {
            const projection = yield* ctx.orchestrator
              .getThreadProjection(id)
              .pipe(Effect.mapError(failed));
            runs.set(id, projection.runs.at(-1)!.id);
          }
          yield* run(id, runs.get(id)!, ctx.orchestrator).pipe(Effect.mapError(failed));
          return {
            type: "thread.visit",
            commandId: ctx.nextCommandId("visit"),
            threadId: id,
            visitedAt: DateTime.formatIso(yield* DateTime.now),
          };
        }),
      });
      /** No account has room, or Claude does not answer, until `back`. */
      const gone = (reason: Reason) =>
        reason === "unreachable"
          ? Effect.sync(() => void (outage.up = false))
          : router
              .recordRateLimit(MAIN_ACCOUNT_ID, {
                status: "rejected",
                rateLimitType: "five_hour",
                utilization: 1,
                resetsAt: 300,
              })
              .pipe(Effect.orDie);
      /** The turn ends cut off, in the adapter's order: asked first, then told, then settled. */
      const cutOff = (
        threadId: ThreadId,
        reason: Reason,
        { blocked = true, resetInMs }: { blocked?: boolean; resetInMs?: number } = {},
      ) => [
        Story.when(
          act(`asks about its ${reason}`, threadId, (id, runId) =>
            Effect.gen(function* () {
              if (blocked) yield* gone(reason);
              const waits = yield* supervisor.onTurnFailed({
                threadId: id,
                runId,
                needs,
                unreachable: reason === "unreachable",
                limitRefused: reason === "limit",
                workedMs: 0,
                environment: {},
              });
              assert.isTrue(waits);
            }),
          ),
        ),
        Story.emit(
          Provider.turnFailed(
            threadId,
            reason === "limit"
              ? {
                  message: "Usage limit reached",
                  class: "usage_limit",
                  code: "usage_limit",
                  ...(resetInMs === undefined ? {} : { resetInMs }),
                }
              : { message: "No connection", class: "transport_error" },
          ),
        ),
        Story.when(
          act("settles", threadId, (id) =>
            supervisor.onTurnSettled({
              threadId: id,
              needs,
              isError: true,
              result: "cut off",
              fill: null,
              backgroundWork: false,
              claudeSessionId: null,
              cwd: null,
              authFailed: false,
              waits: true,
              mainSession: false,
            }),
          ),
        ),
      ];
      /** The turn that runs is placed on an account as its query would be. */
      const placed = (threadId: ThreadId) =>
        Story.when(
          act("runs on Main", threadId, (id) =>
            Effect.gen(function* () {
              const { runs: all } = yield* (yield* Deferred.await(bound)).getThreadProjection(id);
              runs.set(id, all.at(-1)!.id);
              yield* router.placeThread({ threadId: id, needs });
            }),
          ),
        );
      const starts = (threadId: ThreadId, text: RegExp) => [
        ...Story.turnStarts(threadId, text),
        placed(threadId),
      ];
      const signals = () =>
        recorded.cuts.chosen.length + recorded.cuts.released.length + outage.checks;
      /** The supervisor's looks at the waiting sessions until it is done with this one. */
      const untilReleased = (label: string, threadId: ThreadId, before = Effect.void) =>
        Story.when(
          act(label, threadId, (_id, runId) =>
            Effect.gen(function* () {
              yield* before;
              while (!recorded.cuts.released.includes(runId)) {
                const seen = signals();
                yield* TestClock.adjust("30 seconds");
                yield* recorded.cuts.until(() => signals() > seen);
              }
            }),
          ),
        );
      const back = (reason: Reason) =>
        reason === "unreachable"
          ? Effect.sync(() => void (outage.up = true))
          : TestClock.adjust("5 minutes");
      /** The turn never starts: no account has room for it, and the adapter says so first. */
      const refusedStart = (threadId: ThreadId, text: string) => [
        Story.call(Provider.startTurn, { threadId, text }),
        Story.when(
          act("is refused a start", threadId, (id) =>
            Effect.gen(function* () {
              const { runs: all } = yield* (yield* Deferred.await(bound)).getThreadProjection(id);
              const runId = all.at(-1)!.id;
              runs.set(id, runId);
              const waits = yield* supervisor.onTurnFailed({
                threadId: id,
                runId,
                needs,
                unreachable: false,
                limitRefused: true,
                workedMs: 0,
                environment: {},
              });
              assert.isTrue(waits);
            }),
          ),
        ),
        Story.fail(
          Provider.startTurn,
          Provider.startError(new AccountWait({ until: 300, onHold: true })),
        ),
      ];
      /** One look of T3's own timer, with its "Resume at reset" switched on. */
      const resetTimerLooks = (threadId: ThreadId, projections: () => ProjectionStoreV2Shape) =>
        Story.when(
          act("T3's reset timer looks", threadId, () =>
            Effect.gen(function* () {
              const orchestrator = yield* Deferred.await(bound);
              let look: Effect.Effect<void> = Effect.die("the timer is not registered");
              yield* Layer.build(
                UsageLimitRecoveryWorker.layer.pipe(
                  Layer.provide([
                    Layer.succeed(ProjectionStore.ProjectionStoreV2, projections()),
                    Layer.succeed(Orchestrator.OrchestratorV2, orchestrator),
                    Layer.succeed(ThreadManagementService, {
                      dispatch: orchestrator.dispatch,
                    } as never),
                    ServerSettingsService.layerTest({ autoResumeLimitedThreads: true }),
                    Layer.succeed(Scheduler.Scheduler, {
                      register: Effect.fn("Scheduler.register")(function* <E, R>(
                        _name: string,
                        work: Effect.Effect<void, E, R>,
                      ) {
                        const context = yield* Effect.context<R>();
                        look = work.pipe(Effect.provideContext(context), Effect.orDie);
                      }),
                    }),
                  ]),
                ),
              );
              yield* look;
            }).pipe(Effect.scoped, Effect.orDie),
          ),
        );
      return {
        act,
        router,
        starts,
        placed,
        cutOff,
        refusedStart,
        untilReleased,
        back,
        resetTimerLooks,
      };
    });
    return { recorded, layer, steps };
  };

  it.effect.each(["limit", "unreachable"] as const)(
    "a coordinator hears of neither unit (%s) until one finishes and the other is stopped",
    (reason) => {
      const parent = Thread.ref(`cut-parent-${reason}`);
      const first = Thread.ref(`cut-first-${reason}`);
      const second = Thread.ref(`cut-second-${reason}`);
      const kit = makeKit();
      const parentStillWaits = Story.projection(parent, (p) => {
        assert.deepEqual(
          p.subagents.map((task) => task.status),
          ["running", "running"],
        );
        assert.equal(p.runs.length, 1);
      });
      return Effect.gen(function* () {
        const { starts, cutOff, untilReleased, back } = yield* kit.steps;
        yield* story(
          Story.runningTurn(parent, "delegate two units"),
          Story.when(Thread.delegate(parent, "unit one", { as: first, completionWake: "always" })),
          ...starts(first, /unit one/),
          Story.when(Thread.delegate(parent, "unit two", { as: second, completionWake: "always" })),
          ...starts(second, /unit two/),
          Story.emit(Provider.turnCompleted(parent)),

          ...cutOff(first, reason),
          ...cutOff(second, reason),
          parentStillWaits,
          // A restart meanwhile neither reports them nor continues them by itself.
          Story.reconcile("startup"),
          Story.runs(first, ["failed"]),
          parentStillWaits,
          Story.when(rejectedAutoSettle(first)),
          Story.rejected("OrchestratorDispatchError", /waiting/),

          Story.when(Thread.stop(second)),
          untilReleased("is let go", second),
          Story.turnStarts(parent),
          Story.emit(Provider.turnCompleted(parent)),
          Story.projection(parent, (p) => {
            assert.deepEqual(
              p.subagents.map((task) => task.status),
              ["running", "failed"],
            );
          }),

          untilReleased("goes on", first, back(reason)),
          Story.turnStarts(first, reason === "limit" ? /usage limit/ : /connection to Claude/),
          Story.emit(Provider.assistantMessage(first, "UNIT_ONE_DONE")),
          Story.emit(Provider.turnCompleted(first)),
          Story.turnStarts(parent, /UNIT_ONE_DONE/),
          Story.emit(Provider.turnCompleted(parent)),
          Story.runs(first, ["failed", "completed"]),
          Story.runs(parent, ["completed", "completed", "completed"]),
        );
        assert.lengthOf(kit.recorded.cuts.continued, 1);
        assert.deepEqual(kit.recorded.cuts.reasons, [reason]);
        assert.deepEqual(kit.recorded.sent, []);
      }).pipe(Effect.provide(kit.layer));
    },
  );

  it.effect.each([
    { reason: "limit", first: "Resolver" },
    { reason: "limit", first: "T3" },
    { reason: "unreachable", first: "Resolver" },
  ] as const)(
    "a waiting chat ($reason) goes on once with T3's own reset timer on, $first first",
    ({ reason, first }) => {
      const chat = Thread.ref(`timer-${reason}-${first}`);
      const kit = makeKit();
      let store: ProjectionStoreV2Shape | undefined;
      const timedStory = Story.make({
        name: `cut-off-timer-${reason}-${first}`,
        continueThreadsAfterServerUpdate: true,
        wrapProjectionStore: (projections) => (store = projections),
      });
      return Effect.gen(function* () {
        const { placed, cutOff, untilReleased, back, resetTimerLooks } = yield* kit.steps;
        const timer = resetTimerLooks(chat, () => store!);
        yield* timedStory(
          Story.runningTurn(chat, "the work"),
          placed(chat),
          // The accounts have room again after five minutes.
          ...cutOff(chat, reason, { resetInMs: first === "T3" ? 10_000 : 300_000 }),
          timer,
          Story.projection(chat, (p) =>
            assert.equal(p.thread.limitRecovery?.autoResume ?? false, reason === "limit"),
          ),
          ...(first === "Resolver"
            ? [
                untilReleased("goes on", chat, back(reason)),
                Story.turnStarts(chat, reason === "limit" ? /usage limit/ : /connection to Claude/),
              ]
            : [
                Story.advance("10 seconds"),
                timer,
                Story.turnStarts(chat, /^Continue where you left off\.$/),
                untilReleased("is let go", chat),
              ]),
          timer,
          Story.runs(chat, ["failed", "running"]),
          Story.emit(Provider.turnCompleted(chat)),
          timer,
          Story.reconcile("startup"),
          Story.runs(chat, ["failed", "completed"]),
        );
        assert.lengthOf(kit.recorded.cuts.continued, first === "Resolver" ? 1 : 0);
      }).pipe(Effect.provide(kit.layer));
    },
  );

  it.effect.each(["limit", "unreachable"] as const)(
    "the owner's Stop ends the wait of a chat (%s), and nothing continues it",
    (reason) => {
      const chat = Thread.ref(`stop-waiting-${reason}`);
      const kit = makeKit();
      return Effect.gen(function* () {
        const { act, placed, cutOff, untilReleased, back } = yield* kit.steps;
        yield* story(
          Story.runningTurn(chat, "the work"),
          placed(chat),
          ...cutOff(chat, reason),
          Story.when(
            act("the owner presses Stop", chat, (id, runId, orchestrator) =>
              Effect.gen(function* () {
                const stopped = yield* orchestrator.interruptRunFollowingRestart({
                  type: "run.interrupt",
                  commandId: CommandId.make(`stop:${runId}`),
                  threadId: id,
                  runId: RunId.make(runId),
                });
                assert.isDefined(stopped.dispatch);
              }),
            ),
          ),
          untilReleased("is let go", chat, back(reason)),
          Story.runs(chat, ["failed"]),
        );
        assert.deepEqual(kit.recorded.cuts.continued, []);
      }).pipe(Effect.provide(kit.layer));
    },
  );

  it.effect("the owner's Stop ends a wait whose restart note was already dealt with", () => {
    const chat = Thread.ref("stop-waiting-lost-work");
    const kit = makeKit();
    const lostWorkStory = Story.make({
      name: "cut-off-lost-work",
      continueThreadsAfterServerUpdate: true,
      providers: {
        claudeAgent: { driver: "claudeAgent", backgroundTasksEndWithProcess: true },
      },
    });
    return Effect.gen(function* () {
      const { act, placed, cutOff, untilReleased, back } = yield* kit.steps;
      yield* lostWorkStory(
        Story.runningTurn(chat, "the work"),
        placed(chat),
        Story.emit(
          Provider.backgroundTasks(chat, [{ taskId: "build", kind: "command", awaited: true }]),
        ),
        ...cutOff(chat, "limit"),
        // Its process dies with the build, which writes a note for the run; a failed run takes none.
        Story.emit(Provider.streamFailed(chat, { cause: "process exited" })),
        Story.runs(chat, ["failed"]),
        Story.when(
          act("the owner presses Stop", chat, (id, runId, orchestrator) =>
            Effect.gen(function* () {
              const stopped = yield* orchestrator.interruptRunFollowingRestart({
                type: "run.interrupt",
                commandId: CommandId.make(`stop:${runId}`),
                threadId: id,
                runId: RunId.make(runId),
              });
              assert.isDefined(stopped.dispatch);
            }),
          ),
        ),
        untilReleased("is let go", chat, back("limit")),
        Story.runs(chat, ["failed"]),
      );
      assert.deepEqual(kit.recorded.cuts.continued, []);
    }).pipe(Effect.provide(kit.layer));
  });

  it.effect.each(["tagged", "of older data"] as const)(
    "Stop on the coordinator while a follow-up (%s) waits out a limit",
    (task) => {
      const parent = Thread.ref(`stop-waiting-parent-${task}`);
      const child = Thread.ref(`stop-waiting-child-${task}`);
      const kit = makeKit();
      let store: ProjectionStoreV2Shape | undefined;
      const stopStory = Story.make({
        name: `cut-off-parent-stop-${task}`,
        continueThreadsAfterServerUpdate: true,
        wrapProjectionStore: (projections) => (store = projections),
      });
      return Effect.gen(function* () {
        const { act, starts, cutOff, untilReleased, back } = yield* kit.steps;
        yield* stopStory(
          Story.runningTurn(parent, "delegate a unit"),
          Story.when(Thread.delegate(parent, "the unit", { as: child, completionWake: "always" })),
          ...starts(child, /the unit/),
          Story.emit(Provider.turnCompleted(parent)),
          Story.emit(Provider.assistantMessage(child, "UNIT_DONE")),
          Story.emit(Provider.turnCompleted(child)),
          Story.turnStarts(parent, /UNIT_DONE/),
          Story.when(
            Thread.send(child, "Now the tests", {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: parent,
            }),
          ),
          ...starts(child, /Now the tests/),
          Story.emit(Provider.turnCompleted(parent)),
          ...cutOff(child, "limit"),
          ...(task === "tagged"
            ? []
            : [
                Story.when(
                  act("its run names no task", child, (id, runId) =>
                    Effect.gen(function* () {
                      const run = yield* store!.getRun(id, RunId.make(runId));
                      const { delegatedTaskId, ...untagged } = run!;
                      assert.isDefined(delegatedTaskId);
                      yield* store!.apply({
                        id: EventId.make(`event:untagged:${runId}`),
                        type: "run.updated",
                        threadId: id,
                        runId: untagged.id,
                        occurredAt: yield* DateTime.now,
                        payload: untagged,
                      });
                    }),
                  ),
                ),
              ]),
          Story.when(Thread.stop(parent)),
          ...(task === "tagged"
            ? [
                untilReleased("is let go", child, back("limit")),
                Story.runs(child, ["completed", "failed"]),
              ]
            : [
                // Its unit is not idle: the task ends with it, not by this Stop's guess.
                Story.projection(parent, (p) => assert.equal(p.subagents[1]?.status, "running")),
                Story.call(Provider.interruptTurn, { threadId: parent }),
                Story.succeed(Provider.interruptTurn),
              ]),
        );
        assert.deepEqual(kit.recorded.cuts.continued, []);
      }).pipe(Effect.provide(kit.layer));
    },
  );

  it.effect("a unit that moves to another account at once is never reported as failed", () => {
    const parent = Thread.ref("moved-parent");
    const child = Thread.ref("moved-child");
    const kit = makeKit();
    return Effect.gen(function* () {
      const { router, starts, cutOff, untilReleased } = yield* kit.steps;
      yield* router.addTokenAccount({ label: "Second", reservedFor: null, token: "tok-2" });
      yield* story(
        Story.runningTurn(parent, "delegate a unit"),
        Story.when(Thread.delegate(parent, "the unit", { as: child, completionWake: "always" })),
        ...starts(child, /the unit/),
        Story.emit(Provider.turnCompleted(parent)),
        ...cutOff(child, "limit", { blocked: false }),
        untilReleased("goes on", child),
        Story.turnStarts(child, /usage limit/),
        Story.projection(parent, (p) => {
          assert.equal(p.subagents[0]?.status, "running");
          assert.equal(p.runs.length, 1);
        }),
        Story.emit(Provider.assistantMessage(child, "UNIT_DONE")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /UNIT_DONE/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(parent, ["completed", "completed"]),
      );
      assert.lengthOf(kit.recorded.reopened, 1);
      assert.deepEqual(kit.recorded.notified, []);
    }).pipe(Effect.provide(kit.layer));
  });

  it.effect.each(["limit", "unreachable"] as const)(
    "a unit the owner wrote to while it waited (%s) goes on with that message alone",
    (reason) => {
      const parent = Thread.ref(`cut-owner-parent-${reason}`);
      const child = Thread.ref(`cut-owner-child-${reason}`);
      const kit = makeKit();
      return Effect.gen(function* () {
        const { starts, cutOff, untilReleased } = yield* kit.steps;
        yield* story(
          Story.runningTurn(parent, "delegate a unit"),
          Story.when(Thread.delegate(parent, "the unit", { as: child, completionWake: "always" })),
          ...starts(child, /the unit/),
          Story.emit(Provider.turnCompleted(parent)),
          ...cutOff(child, reason),
          Story.when(Thread.send(child, "Skip the docs")),
          Story.turnStarts(child, "Skip the docs"),
          untilReleased("is let go", child),
          Story.runs(child, ["failed", "running"]),
          Story.runs(parent, ["completed"]),
          Story.emit(Provider.assistantMessage(child, "UNIT_DONE")),
          Story.emit(Provider.turnCompleted(child)),
          Story.turnStarts(parent, /UNIT_DONE/),
          Story.emit(Provider.turnCompleted(parent)),
        );
        assert.deepEqual(kit.recorded.cuts.continued, []);
      }).pipe(Effect.provide(kit.layer));
    },
  );

  it.effect("the owner's message goes on hold too when no account has room to start it", () => {
    const parent = Thread.ref("refused-start-parent");
    const child = Thread.ref("refused-start-child");
    const kit = makeKit();
    return Effect.gen(function* () {
      const { starts, cutOff, refusedStart, untilReleased, back } = yield* kit.steps;
      yield* story(
        Story.runningTurn(parent, "delegate a unit"),
        Story.when(Thread.delegate(parent, "the unit", { as: child, completionWake: "always" })),
        ...starts(child, /the unit/),
        Story.emit(Provider.turnCompleted(parent)),
        ...cutOff(child, "limit"),
        Story.when(Thread.send(child, "Skip the docs")),
        ...refusedStart(child, "Skip the docs"),
        Story.runs(child, ["failed", "failed"]),
        Story.shell(child, (shell) => {
          assert.equal(shell.lastErrorClass, "usage_limit");
          assert.equal(shell.lastErrorCode, WAITS_FOR_PROVIDER_CODE);
        }),
        Story.projection(parent, (p) => assert.equal(p.subagents[0]?.status, "running")),

        untilReleased("goes on", child, back("limit")),
        // Claude never saw the owner's words, so the continuation carries them.
        Story.turnStarts(child, /Skip the docs[\s\S]*usage limit/),
        Story.emit(Provider.assistantMessage(child, "UNIT_DONE")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /UNIT_DONE/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.runs(parent, ["completed", "completed"]),
      );
      assert.lengthOf(kit.recorded.cuts.continued, 1);
    }).pipe(Effect.provide(kit.layer));
  });

  it.effect("a waiting follow-up the owner writes over still tells its outcome, once", () => {
    const parent = Thread.ref("replaced-parent");
    const child = Thread.ref("replaced-child");
    const kit = makeKit();
    const statuses = (expected: ReadonlyArray<string>) =>
      Story.projection(parent, (p) =>
        assert.deepEqual(
          p.subagents.map((task) => task.status),
          expected,
        ),
      );
    return Effect.gen(function* () {
      const { starts, cutOff, refusedStart, untilReleased, back } = yield* kit.steps;
      yield* story(
        Story.runningTurn(parent, "delegate a unit"),
        Story.when(Thread.delegate(parent, "the unit", { as: child, completionWake: "always" })),
        ...starts(child, /the unit/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.emit(Provider.assistantMessage(child, "UNIT_DONE")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /UNIT_DONE/),
        Story.when(
          Thread.send(child, "Now the tests", {
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: parent,
          }),
        ),
        ...starts(child, /Now the tests/),
        Story.emit(Provider.turnCompleted(parent)),
        ...cutOff(child, "limit"),
        statuses(["completed", "running"]),

        // The new wait takes the old one's place, and nothing releases the old run by name.
        Story.when(Thread.send(child, "Skip the docs")),
        ...refusedStart(child, "Skip the docs"),
        Story.turnStarts(parent, /failed/),
        Story.emit(Provider.turnCompleted(parent)),
        statuses(["completed", "failed", "running"]),

        untilReleased("goes on", child, back("limit")),
        Story.turnStarts(child, /Skip the docs/),
        Story.emit(Provider.assistantMessage(child, "SKIPPED")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(parent, /SKIPPED/),
        Story.emit(Provider.turnCompleted(parent)),
        statuses(["completed", "failed", "completed"]),
        Story.runs(parent, ["completed", "completed", "completed", "completed"]),
      );
      assert.lengthOf(kit.recorded.cuts.released, 1);
    }).pipe(Effect.provide(kit.layer));
  });
});
