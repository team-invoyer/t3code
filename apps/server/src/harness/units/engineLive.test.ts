import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_MODEL_BY_PROVIDER,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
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
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import * as OwnerNotices from "../waiting/OwnerNotices.ts";
import { make as makeEngine } from "./engineLive.ts";
import { baseLayer } from "./testEngine.testkit.ts";

// The live engine over T3 services that only record what they were asked: what the owner is
// told must reach Waiting on you, never a thread, where only the agent would read it.

interface Launch {
  readonly threadId?: string;
  readonly ticketCode?: string;
  readonly createdBy?: string;
  readonly creationSource?: string;
  readonly initialMessage?: { readonly text: string };
  readonly modelSelection?: unknown;
}

const shell = (
  id: string,
  options: {
    readonly code?: string | undefined;
    readonly at?: number;
    readonly parent?: string;
    readonly archived?: boolean;
    readonly running?: boolean;
    readonly asking?: boolean;
  } = {},
) => ({
  id,
  issues:
    options.code === undefined
      ? []
      : [
          invoyerIssueLink({
            code: options.code,
            projectId: ProjectId.make("project-1"),
            createdBy: "user",
            linkedAt: "2026-12-21T00:00:00.000Z",
          }),
        ],
  lineage: {
    parentThreadId: options.parent ?? null,
    relationshipToParent: options.parent === undefined ? null : "subagent",
    rootThreadId: options.parent ?? id,
  },
  createdAt: DateTime.makeUnsafe(options.at ?? 0),
  archivedAt: options.archived === true ? DateTime.makeUnsafe(1) : null,
  activeRunId: options.running === true ? "run-1" : null,
  pendingRuntimeRequest: options.asking === true ? { id: "request-1" } : null,
});

const services = (
  shells: Array<ReturnType<typeof shell>> = [],
  /** The launched thread shows in the shells only when the test adds it, as a lagging projection does. */
  lagging = false,
  defaultModelSelection: unknown = { instanceId: "claudeAgent", model: "claude-opus-5-5" },
) => {
  const dispatched: Array<unknown> = [];
  const launched: Array<Launch> = [];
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
    Layer.succeed(ThreadManagementService, {
      getShellSnapshot: () => Effect.sync(() => ({ threads: [...shells] })),
      getThreadShell: (threadId: string) =>
        Effect.sync(() => shells.find((entry) => entry.id === threadId) ?? null),
    } as never),
    Layer.succeed(ThreadLaunchService, {
      // Yields before the thread exists, as a real launch does, so a concurrent caller can run.
      launch: (input: Launch) =>
        Effect.yieldNow.pipe(
          Effect.andThen(
            Effect.sync(() => {
              order.push("launch");
              launched.push(input);
              if (!lagging) {
                shells.push(shell(input.threadId ?? "", { code: input.ticketCode, at: 100 }));
              }
              return { threadId: input.threadId };
            }),
          ),
        ),
    } as never),
    Layer.succeed(ProviderSessionManagerV2, {} as never),
    Layer.succeed(ProjectService, {
      getByWorkspaceRoot: () => Effect.succeedSome({ id: ProjectId.make("project-1") }),
    } as never),
    Layer.succeed(ServerSettingsService, {
      getSettings: Effect.succeed({
        defaultModelSelection,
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
      // The night queue's first message stays the server's, never the owner's.
      assert.isTrue(threadId.startsWith("thread:harness-night:"));
      assert.strictEqual(recorded.launched[0]?.createdBy, "agent");
      assert.strictEqual(recorded.launched[0]?.creationSource, "server");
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

  it.effect("with no default model, owner and night starts both run on Claude's default", () => {
    const recorded = services([], false, null);
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      for (const unattended of [false, true]) {
        yield* engine.startTicketSession({
          code: "INVR-7",
          title: "INVR-7 Work",
          folder: "/work/invr",
          unattended,
        });
      }
      const claudeDefault = {
        instanceId: "claudeAgent",
        model: DEFAULT_MODEL_BY_PROVIDER[ProviderDriverKind.make("claudeAgent")],
      };
      assert.deepStrictEqual(
        recorded.launched.map((launch) => launch.modelSelection),
        [claudeDefault, claudeDefault],
      );
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("Continue reopens the ticket's newest open root session and starts none", () => {
    const recorded = services([
      shell("older", { code: "INVR-7", at: 1 }),
      shell("newer", { code: "INVR-7", at: 2 }),
      shell("archived", { code: "INVR-7", at: 3, archived: true }),
      shell("child", { code: "INVR-7", at: 4, parent: "newer" }),
      shell("other", { code: "INVR-8", at: 5 }),
    ]);
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const result = yield* engine.continueTicketSession({
        code: "INVR-7",
        title: "INVR-7 Day work",
        folder: "/work/invr",
      });
      assert.deepStrictEqual(result, { threadId: "newer", reopened: true });
      assert.deepStrictEqual(recorded.launched, []);
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("Continue without an open coordinator starts one as the owner's own turn", () => {
    const recorded = services([
      shell("archived", { code: "INVR-7", archived: true }),
      shell("child", { code: "INVR-7", parent: "elsewhere" }),
    ]);
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const result = yield* engine.continueTicketSession({
        code: "INVR-7",
        title: "INVR-7 Day work",
        folder: "/work/invr",
      });
      assert.isFalse(result.reopened);
      assert.isFalse(result.threadId.startsWith("thread:harness-night:"));
      const [launch] = recorded.launched;
      assert.strictEqual(launch?.threadId, result.threadId);
      assert.strictEqual(launch?.initialMessage?.text, "INVR-7");
      assert.strictEqual(launch?.createdBy, "user");
      assert.strictEqual(launch?.creationSource, "web");
      assert.deepStrictEqual(recorded.unattended, []);
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("two Continue clicks at once start one coordinator", () => {
    const recorded = services();
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const input = { code: "INVR-7", title: "INVR-7 Day work", folder: "/work/invr" };
      const [first, second] = yield* Effect.all(
        [engine.continueTicketSession(input), engine.continueTicketSession(input)],
        { concurrency: 2 },
      );
      assert.strictEqual(recorded.launched.length, 1);
      assert.strictEqual(first.threadId, second.threadId);
      assert.deepStrictEqual([first.reopened, second.reopened].sort(), [false, true]);
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("a Continue right after a launch the shells do not show yet starts none", () => {
    const shells: Array<ReturnType<typeof shell>> = [];
    const recorded = services(shells, true);
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const input = { code: "INVR-7", title: "INVR-7 Day work", folder: "/work/invr" };
      const first = yield* engine.continueTicketSession(input);
      const second = yield* engine.continueTicketSession(input);
      assert.strictEqual(recorded.launched.length, 1);
      assert.deepStrictEqual(second, { threadId: first.threadId, reopened: true });
      // Once it shows and is archived, Continue starts a new one.
      shells.push({
        ...shell(first.threadId, { code: "INVR-7", at: 100 }),
        archivedAt: DateTime.makeUnsafe(2),
      });
      const third = yield* engine.continueTicketSession(input);
      assert.strictEqual(recorded.launched.length, 2);
      assert.isFalse(third.reopened);
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("a launched coordinator present and open but not yet listed starts no second", () => {
    const shells: Array<ReturnType<typeof shell>> = [];
    const recorded = services(shells, true);
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const input = { code: "INVR-7", title: "INVR-7 Day work", folder: "/work/invr" };
      const first = yield* engine.continueTicketSession(input);
      // The thread reads as open, but the active snapshot does not list it as a coordinator yet.
      shells.push(shell(first.threadId, { at: 100 }));
      const second = yield* engine.continueTicketSession(input);
      assert.strictEqual(recorded.launched.length, 1);
      assert.deepStrictEqual(second, { threadId: first.threadId, reopened: true });
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("coordinators report working, waiting on the owner, or idle", () => {
    const recorded = services([
      shell("a", { code: "INVR-1", running: true }),
      shell("b", { code: "INVR-2", running: true, asking: true }),
      shell("c", { code: "INVR-3" }),
      shell("free"),
    ]);
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      assert.deepStrictEqual(yield* engine.ticketCoordinators(), [
        { code: "INVR-1", threadId: "a", state: "working" },
        { code: "INVR-2", threadId: "b", state: "waiting" },
        { code: "INVR-3", threadId: "c", state: "idle" },
      ]);
    }).pipe(Effect.provide(recorded.layer));
  });
});
