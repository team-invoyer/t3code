import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AccountRouter } from "../accounts/AccountRouter.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import * as OwnerNotices from "../waiting/OwnerNotices.ts";
import { make as makeEngine } from "./engineLive.ts";
import { baseLayer } from "./testEngine.testkit.ts";

// The live engine over T3 services that only record what they were asked: what the owner is
// told must reach Waiting on you, never a thread, where only the agent would read it.

const services = () => {
  const dispatched: Array<unknown> = [];
  const launched: Array<{ readonly threadId?: string }> = [];
  const unattended: Array<string> = [];
  const order: Array<string> = [];
  const layer = Layer.mergeAll(
    Layer.succeed(Orchestrator.OrchestratorV2, {
      dispatch: (command: unknown) =>
        Effect.sync(() => {
          dispatched.push(command);
          return {};
        }),
    } as never),
    Layer.succeed(ThreadManagementService, {} as never),
    Layer.succeed(ThreadLaunchService, {
      launch: (input: { readonly threadId?: string }) =>
        Effect.sync(() => {
          order.push("launch");
          launched.push(input);
          return { threadId: input.threadId };
        }),
    } as never),
    Layer.succeed(ProviderSessionManagerV2, {} as never),
    Layer.succeed(ProjectService, {
      getByWorkspaceRoot: () => Effect.succeedSome({ id: ProjectId.make("project-1") }),
    } as never),
    Layer.succeed(ServerSettingsService, {
      getSettings: Effect.succeed({
        defaultModelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
        defaultRuntimeMode: "full-access",
      }),
    } as never),
    Layer.succeed(ProjectFolders, {} as never),
    Layer.succeed(AccountRouter, {
      markUnattended: (threadId: string) =>
        Effect.sync(() => {
          order.push("mark");
          unattended.push(threadId);
        }),
    } as never),
    OwnerNotices.layer.pipe(Layer.provideMerge(baseLayer("harness-engine-live-test-"))),
  );
  return { dispatched, launched, unattended, order, layer };
};

describe("live HarnessEngine", () => {
  it.effect("an owner notice is stored for Waiting on you and sent into no thread", () => {
    const recorded = services();
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const notices = yield* OwnerNotices.OwnerNotices;
      // What notify_user hands the engine for a session blocked on the owner.
      yield* engine.notifyOwner({
        topic: "thread t1: smoke-pass click",
        title: "INVR-595 · smoke-pass click",
        body: 'From the session "t1": Step 3 needs you',
        threadId: "t1",
      });
      // The parked batch of a ticket goes the same way, not to its coordinator.
      yield* engine.notifyOwner({
        topic: "parked:INVR-595",
        title: "INVR-595: 1 parked question",
        body: "1. Unit A: CSV or XLSX?",
        threadId: "coordinator",
      });
      assert.deepStrictEqual(recorded.dispatched, []);
      assert.deepStrictEqual(
        (yield* notices.list()).map((notice) => [notice.id, notice.threadId]),
        [
          ["thread t1: smoke-pass click", "t1"],
          ["parked:INVR-595", "coordinator"],
        ],
      );
      yield* engine.withdrawOwnerNotice("thread t1: smoke-pass click");
      assert.deepStrictEqual(
        (yield* notices.list()).map((notice) => notice.id),
        ["parked:INVR-595"],
      );
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("a night-queue session is marked unattended before it launches", () => {
    const recorded = services();
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const threadId = yield* engine.startTicketSession({
        code: "INVR-7",
        title: "INVR-7 Night work",
        folder: "/work/invr",
        unattended: true,
      });
      assert.deepStrictEqual(recorded.order, ["mark", "launch"]);
      assert.deepStrictEqual(recorded.unattended, [threadId]);
      assert.strictEqual(recorded.launched[0]?.threadId, ThreadId.make(threadId));
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("the owner's New session is not marked unattended, so it keeps Chrome", () => {
    const recorded = services();
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      yield* engine.startTicketSession({
        code: "INVR-7",
        title: "INVR-7 Day work",
        folder: "/work/invr",
        unattended: false,
      });
      assert.deepStrictEqual(recorded.order, ["launch"]);
      assert.deepStrictEqual(recorded.unattended, []);
    }).pipe(Effect.provide(recorded.layer));
  });
});
