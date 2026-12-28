import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import { withMessageSenderNote } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { ProviderSessionManagerV2 } from "../../orchestration-v2/ProviderSessionManager.ts";
import { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ThreadWorktreeRestore } from "../../workspace/restoreMissingWorktree.ts";
import { TaskFolders } from "../../workspace/TaskFolders.ts";
import { AccountRouter } from "../accounts/AccountRouter.ts";
import { CONTINUE_AFTER_LIMIT } from "../accounts/rollover.ts";
import { ProjectFolders } from "../projects/ProjectFolders.ts";
import { ProjectRepositories } from "../projects/ProjectRepositories.ts";
import { HarnessPush } from "../push/HarnessPush.ts";
import type { PushAlert } from "../push/senders.ts";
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
  readonly workspaceStrategy?: unknown;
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
    readonly worktreePath?: string;
    readonly branch?: string;
  } = {},
) => ({
  id,
  projectId: ProjectId.make("project-1"),
  worktreePath: options.worktreePath ?? null,
  branch: options.branch ?? null,
  title: `Chat ${id}`,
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
  records: unknown = null,
  /** The repositories of a project that has several; none makes it an ordinary project. */
  repositories: ReadonlyArray<string> = [],
) => {
  const dispatched: Array<unknown> = [];
  const recovered: Array<unknown> = [];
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
      recoverDelegatedTask: (...input: ReadonlyArray<unknown>) =>
        Effect.sync(() => void recovered.push(input)),
    } as never),
    Layer.succeed(ThreadManagementService, {
      getThreadRecords: () => Effect.succeed(records),
      getShellSnapshot: () =>
        Effect.sync(() => ({
          threads: shells.filter(({ archivedAt }) => archivedAt === null),
          archivedThreads: shells.filter(({ archivedAt }) => archivedAt !== null),
        })),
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
    Layer.succeed(ThreadWorktreeRestore, { restore: () => Effect.void } as never),
    Layer.succeed(ProjectRepositories, {
      several: () => Effect.succeed(repositories.length > 0),
      list: () =>
        Effect.succeed(repositories.map((name) => ({ name, folder: `/work/acme/${name}` }))),
    } as never),
    // Every folder below `/worktrees/acme` is a ticket folder, with a copy of the first repository.
    Layer.succeed(TaskFolders, {
      find: (target: string) =>
        Effect.sync(() => {
          const root = /^\/worktrees\/acme\/[^/]+/u.exec(target)?.[0];
          return root === undefined
            ? null
            : {
                root,
                projectRoot: "/work/acme",
                projectPath: root,
                projectIsWorktree: false,
                repositories: [
                  {
                    name: repositories[0],
                    repositoryPath: `/work/acme/${repositories[0]}`,
                    worktreePath: `${root}/${repositories[0]}`,
                  },
                ],
              };
        }),
    } as never),
    Layer.succeed(AccountRouter, {
      markUnattended: (threadId: string) =>
        Effect.sync(() => {
          order.push("mark");
          unattended.push(threadId);
        }),
    } as never),
    OwnerNotices.layer.pipe(Layer.provideMerge(baseLayer("harness-engine-live-test-"))),
  );
  return { dispatched, recovered, launched, unattended, order, layer };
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

  it.effect("a note of the app says so, and no agent's message can look like one", () => {
    const recorded = services();
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const text = "The owner merged PR #1 with the Merge button.";
      for (const kind of ["handoffRequest", "scheduled", "nightQueue", "ownerMerged"] as const) {
        yield* engine.sendMessage({ threadId: "t1", text, kind });
      }
      const sent = recorded.dispatched.map(
        (command) => (command as { readonly text: string }).text,
      );
      const note = `[Resolver: app note] ${text}`;
      assert.deepStrictEqual(sent, [note, note, note, note]);

      const byAgent = (said: string) =>
        withMessageSenderNote(
          { createdBy: "agent", creationSource: "mcp", senderThreadId: ThreadId.make("t2") },
          said,
        );
      const from = '[Resolver: the agent in T3 thread "t2" sent this message, not the user.]\n\n';
      // A command reaches the provider as sent, so without the label it is no note of the app.
      assert.strictEqual(byAgent(`/x ${text}`), `/x ${text}`);
      for (const copy of [note, `/x ${note}`, `$name ${note}`]) {
        assert.strictEqual(byAgent(copy), `${from}${copy}`);
      }
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect(
    "a notice names its chat when asked to, and goes out without a name it cannot read",
    () => {
      const recorded = services([shell("t1")]);
      return Effect.gen(function* () {
        const engine = yield* makeEngine;
        const notices = yield* OwnerNotices.OwnerNotices;
        const notice = { title: "Stuck", body: "Write in it.", nameChat: true };
        yield* engine.notifyOwner({ ...notice, topic: "a", threadId: "t1" });
        yield* engine.notifyOwner({ ...notice, topic: "b", threadId: "gone" });
        yield* engine.notifyOwner({ ...notice, topic: "c", threadId: "t1", nameChat: false });
        assert.deepStrictEqual(
          (yield* notices.list()).map(({ title }) => title),
          ["Stuck: Chat t1", "Stuck", "Stuck"],
        );
      }).pipe(Effect.provide(recorded.layer));
    },
  );

  it.effect("an outage is listed but alerts no phone; a session that gave up does", () => {
    const recorded = services();
    const alerts: Array<PushAlert> = [];
    const push = Layer.succeed(HarnessPush, {
      register: () => Effect.succeed(true),
      unregister: () => Effect.void,
      alert: (alert) => Effect.sync(() => void alerts.push(alert)),
      drain: Effect.void,
    });
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      const notices = yield* OwnerNotices.OwnerNotices;
      const notice = { body: "Its own words.", threadId: null };
      // It goes on by itself, and offline an alert could not leave this Mac anyway.
      yield* engine.notifyOwner({ ...notice, topic: "claude_unreachable", title: "Outage" });
      yield* engine.notifyOwner({ ...notice, topic: "push:t1", title: "Gave up" });
      assert.deepStrictEqual(
        (yield* notices.list()).map(({ id }) => id),
        ["claude_unreachable", "push:t1"],
      );
      assert.deepStrictEqual(
        alerts.map(({ kind, title }) => [kind, title]),
        [["waiting", "Gave up"]],
      );
    }).pipe(Effect.provide(Layer.merge(recorded.layer, push)));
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

describe("live HarnessEngine, a run cut off from Claude", () => {
  const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1000);
  const run = (id: string, ordinal: number, patch: Record<string, unknown> = {}) => ({
    id,
    ordinal,
    status: "failed",
    startedAt: at(1),
    completedAt: at(10 + ordinal),
    activeAttemptId: `${id}-attempt`,
    providerInstanceId: "claudeAgent",
    ...patch,
  });
  const cutThread = (
    patch: {
      readonly thread?: Record<string, unknown>;
      readonly runs?: ReadonlyArray<unknown>;
      readonly runtimeRequests?: ReadonlyArray<unknown>;
      readonly turnItems?: ReadonlyArray<unknown>;
    } = {},
  ) => ({
    thread: {
      id: "t1",
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      snoozedUntil: null,
      providerInstanceId: "claudeAgent",
      lineage: { parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      ...patch.thread,
    },
    runs: patch.runs ?? [run("cut", 1)],
    runtimeRequests: patch.runtimeRequests ?? [],
    turnItems: patch.turnItems ?? [],
    providerTurns: [],
  });
  const request = (kind: string, type: string) => ({
    id: "request-1",
    kind,
    status: "pending",
    responseCapability: { type },
  });
  const cut = { threadId: "t1", runId: "cut" };

  it.effect.each([
    { name: "a cut run", records: cutThread(), expected: "ready" },
    {
      name: "a message still queued behind it",
      records: cutThread({ runs: [run("cut", 1), run("q", 2, { status: "queued" })] }),
      expected: "ready",
    },
    {
      name: "a failure not written yet",
      records: cutThread({ runs: [run("cut", 1, { status: "running", completedAt: null })] }),
      expected: "ending",
    },
    {
      name: "an open question the turn did not wait for",
      records: cutThread({ runtimeRequests: [request("user_input", "message")] }),
      expected: "held",
    },
    {
      name: "an open approval",
      records: cutThread({ runtimeRequests: [request("command", "live")] }),
      expected: "held",
    },
    {
      name: "an open secret request",
      records: cutThread({
        turnItems: [{ type: "secret_request", runId: "cut", secretStatus: "pending" }],
      }),
      expected: "held",
    },
    {
      name: "a snoozed thread",
      records: cutThread({ thread: { snoozedUntil: at(4_000_000_000) } }),
      expected: "held",
    },
    {
      name: "Stop",
      records: cutThread({ turnItems: [{ type: "run_interrupt_request", runId: "cut" }] }),
      expected: "over",
    },
    {
      name: "an archived thread, even with a question open",
      records: cutThread({
        thread: { archivedAt: at(20) },
        runtimeRequests: [request("user_input", "message")],
      }),
      expected: "over",
    },
    {
      name: "a deleted thread",
      records: cutThread({ thread: { deletedAt: at(20) } }),
      expected: "over",
    },
    {
      name: "a settled thread",
      records: cutThread({ thread: { settledOverride: "settled" } }),
      expected: "over",
    },
    {
      name: "a new message from the owner",
      records: cutThread({
        runs: [run("cut", 1), run("owner", 2, { status: "running", completedAt: null })],
      }),
      expected: "over",
    },
    {
      name: "a restart that continues the run itself",
      records: cutThread({ runs: [run("cut", 1, { status: "cancelled" })] }),
      expected: "over",
    },
    {
      name: "a move to another provider",
      records: cutThread({ thread: { providerInstanceId: "other" } }),
      expected: "over",
    },
  ])("$name leaves the cut run $expected", ({ records, expected }) => {
    const recorded = services([], false, undefined, records);
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      assert.strictEqual(yield* engine.cutStanding(cut), expected);
      assert.deepStrictEqual(recorded.dispatched, []);
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect.each([
    {
      name: "a refused run",
      runs: [run("done", 1, { status: "completed" }), run("cut", 2)],
      id: "cut",
    },
    {
      name: "a refused run with a message queued behind it",
      runs: [run("cut", 1), run("q", 2, { status: "queued" })],
      id: "cut",
    },
    {
      name: "a run that went on since",
      runs: [run("cut", 1), run("next", 2, { status: "completed" })],
      id: null,
    },
    { name: "no run", runs: [], id: null },
  ])("a wait stored without its run finds $name", ({ runs, id }) => {
    const recorded = services([], false, undefined, cutThread({ runs }));
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      assert.strictEqual(yield* engine.lastFailedRun("t1"), id);
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("continues as the server's message, the same one however often it is asked", () => {
    const recorded = services();
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      yield* engine.continueCut(cut, "unreachable");
      yield* engine.continueCut(cut, "unreachable");
      const [first, second] = recorded.dispatched as ReadonlyArray<Record<string, unknown>>;
      // The orchestrator answers a command id it has seen with its receipt, not a second run.
      assert.strictEqual(first?.commandId, second?.commandId);
      assert.strictEqual(first?.messageId, second?.messageId);
      assert.deepInclude(first, {
        type: "message.dispatch",
        threadId: "t1",
        restartContinuationOfRunId: "cut",
        createdBy: "agent",
        creationSource: "server",
      });
      assert.match(
        String(first?.text),
        /connection to Claude was lost.*confirm it did not take effect/,
      );
      yield* engine.continueCut({ ...cut, runId: "refused" }, "limit");
      assert.deepInclude(recorded.dispatched[2] as object, {
        text: CONTINUE_AFTER_LIMIT,
        restartContinuationOfRunId: "refused",
      });
      yield* engine.releaseCut(cut);
      assert.deepStrictEqual(recorded.recovered, [["t1", { sourceRunId: "cut" }]]);
    }).pipe(Effect.provide(recorded.layer));
  });
});

describe("HarnessEngine closing a chat's session", () => {
  /** A thread with one provider session, `live` or not, and one run of this status. */
  const engineOver = (
    status: string,
    live: boolean,
    providerSessionId: string | null = "ps-1",
    gone = false,
  ) => {
    const asked: Array<string> = [];
    const over = Layer.mergeAll(
      Layer.succeed(ThreadManagementService, {
        getThreadShell: () => Effect.succeed(gone ? null : { id: "t1" }),
        getThreadProjection: () =>
          gone
            ? Effect.fail({ message: "Thread t1 was not found." })
            : Effect.succeed({
                thread: { id: "t1", activeProviderThreadId: "pt-1" },
                providerThreads: [{ id: "pt-1", providerSessionId }],
                runs: [{ id: "run-1", status }],
              }),
      } as never),
      Layer.succeed(ProviderSessionManagerV2, {
        isLive: () => Effect.succeed(live),
        release: (input: { readonly reason: string }) =>
          Effect.sync(() => void asked.push(`release ${input.reason}`)),
        // As the real one: false for a session that is not there.
        releaseUnlessBusy: () =>
          Effect.sync(() => {
            asked.push("releaseUnlessBusy");
            return live;
          }),
      } as never),
    );
    return { asked, layer: Layer.merge(services().layer, over) };
  };
  const close = (at: ReturnType<typeof engineOver>, force: boolean) =>
    makeEngine.pipe(
      Effect.flatMap((engine) => engine.closeSession({ threadId: "t1", force })),
      Effect.provide(at.layer),
    );

  it.effect("leaves a running chat alone unless forced", () =>
    Effect.gen(function* () {
      for (const status of ["running", "starting"]) {
        const running = engineOver(status, true);
        assert.isFalse(yield* close(running, false), status);
        assert.deepStrictEqual(running.asked, []);
        assert.isTrue(yield* close(running, true));
        assert.deepStrictEqual(running.asked, ["release manual_shutdown"]);
      }
      const idle = engineOver("completed", true);
      assert.isTrue(yield* close(idle, false));
      assert.deepStrictEqual(idle.asked, ["releaseUnlessBusy"]);
    }),
  );

  // Its placement can outlive it, and must not keep the owner from signing in or removing.
  it.effect("a chat that was deleted has nothing to close", () =>
    Effect.gen(function* () {
      const gone = engineOver("completed", false, null, true);
      assert.isTrue(yield* close(gone, false));
      assert.isTrue(yield* close(gone, true));
      assert.deepStrictEqual(gone.asked, []);
    }),
  );

  it.effect("a chat without a live session has nothing to close", () =>
    Effect.gen(function* () {
      for (const at of [engineOver("completed", false), engineOver("completed", false, null)]) {
        assert.isTrue(yield* close(at, false));
        assert.isTrue(yield* close(at, true));
        assert.deepStrictEqual(at.asked, []);
      }
    }),
  );
});

describe("HarnessEngine launching a thread the accounts already know", () => {
  /** `launch` is what becomes of the launch; `exists`, whether the thread is there afterwards. */
  const over = (
    recorded: ReturnType<typeof services>,
    fails: { readonly exists: boolean } | null = null,
  ) =>
    Layer.mergeAll(
      recorded.layer,
      Layer.succeed(ThreadManagementService, {
        getThreadProjection: () =>
          Effect.succeed({
            thread: { ...shell("t1"), projectId: "project-1", worktreePath: null },
          }),
        getThreadShell: (id: string) => Effect.succeed(fails?.exists === true ? shell(id) : null),
      } as never),
      Layer.succeed(AccountRouter, {
        carryChrome: (from: string, to: string) =>
          Effect.sync(() => void recorded.order.push(`carry ${from} ${to}`)),
        markUnattended: (id: string) => Effect.sync(() => void recorded.order.push(`mark ${id}`)),
        dropThread: (id: string) => Effect.sync(() => void recorded.order.push(`drop ${id}`)),
      } as never),
      ...(fails === null
        ? []
        : [
            Layer.succeed(ThreadLaunchService, {
              launch: () => Effect.fail({ message: "no room on the disk" }),
            } as never),
          ]),
    );
  const roll = Effect.flatMap(makeEngine, (engine) =>
    engine.startRolledThread({ fromThreadId: "t1", prompt: "x" }),
  );
  const night = Effect.flatMap(makeEngine, (engine) =>
    engine.startTicketSession({ code: "INVR-1", title: "T", folder: "/work", unattended: true }),
  );

  it.effect("a rolled thread is told its Chrome before its first turn can start", () => {
    const recorded = services();
    return Effect.gen(function* () {
      const into = yield* roll;
      assert.strictEqual(recorded.launched[0]?.threadId, into);
      assert.deepStrictEqual(recorded.order, [`carry t1 ${into}`, "launch"]);
    }).pipe(Effect.provide(over(recorded)));
  });

  it.effect("a thread that was never launched is forgotten again", () =>
    Effect.gen(function* () {
      for (const [launch, told] of [
        [roll, "carry t1"],
        [night, "mark"],
      ] as const) {
        const recorded = services();
        yield* launch.pipe(Effect.flip, Effect.provide(over(recorded, { exists: false })));
        const id = recorded.order[0]?.split(" ").at(-1);
        assert.deepStrictEqual(recorded.order, [`${told} ${id}`, `drop ${id}`]);
      }
    }),
  );

  // Its first turn may be running: it keeps its Chrome, and a night run stays without one.
  it.effect("a launch that failed after its thread was made leaves the thread as it is", () =>
    Effect.gen(function* () {
      for (const launch of [roll, night]) {
        const recorded = services();
        yield* launch.pipe(Effect.flip, Effect.provide(over(recorded, { exists: true })));
        assert.lengthOf(recorded.order, 1);
      }
    }),
  );
});

describe("a ticket of a project with several repositories", () => {
  const several = (shells: Array<ReturnType<typeof shell>> = []) =>
    services(shells, false, undefined, null, ["shop", "shop-admin"]);
  const ticket = { code: "ACME-7", title: "ACME-7 Work", folder: "/work/acme" };
  const own = "/worktrees/acme/ACME-7";
  const start = (recorded: ReturnType<typeof services>, unattended = false) =>
    Effect.gen(function* () {
      const engine = yield* makeEngine;
      yield* engine.startTicketSession({ ...ticket, unattended });
      return recorded.launched.at(-1)?.workspaceStrategy;
    }).pipe(Effect.provide(recorded.layer));
  const fresh = { type: "worktree", baseRef: "HEAD", branch: "feature/ACME-7", repositories: [] };

  it.effect("starts in a folder named after it", () =>
    Effect.gen(function* () {
      const recorded = several();
      assert.deepStrictEqual(yield* start(recorded), fresh);
      // The launch calls the folder like the code it is given.
      assert.strictEqual(recorded.launched[0]?.ticketCode, "ACME-7");
    }),
  );

  it.effect("one with a single repository starts in the project folder", () =>
    Effect.gen(function* () {
      const archived = shell("old", {
        code: "ACME-7",
        archived: true,
        worktreePath: own,
        branch: "x",
      });
      assert.deepStrictEqual(yield* start(services([archived])), { type: "root" });
    }),
  );

  it.effect("a restarted ticket goes on in its folder", () =>
    Effect.gen(function* () {
      const old = (id: string, at: number, worktreePath: string, code = "ACME-7") =>
        shell(id, { code, at, archived: true, worktreePath, branch: `feature/${id}` });
      const again = (branch: string, worktreePath = own) => ({
        type: "existing_worktree",
        worktreePath,
        branch,
      });
      // The branch is the one stored with the chat, whatever it is called.
      const shells = [old("older", 1, own), old("newer", 2, own), old("other", 3, own, "ACME-8")];
      assert.deepStrictEqual(yield* start(several([...shells])), again("feature/newer"));

      // A subtask's folder may be called like a second one of its parent; it is not the parent's.
      const subtask = old("subtask", 4, `${own}-2`, "ACME-7-2");
      assert.deepStrictEqual(yield* start(several([subtask])), fresh);

      // Someone still works in it, at its root or in one of its copies.
      for (const worktreePath of [own, `${own}/shop`]) {
        const working = shell("working", { worktreePath, parent: "newer" });
        assert.deepStrictEqual(yield* start(several([...shells, working])), fresh);
      }
      // Then the second one is the ticket's, once nobody works there.
      const second = old("second", 5, `${own}-2`);
      const busy = shell("busy", { worktreePath: own });
      assert.deepStrictEqual(
        yield* start(several([...shells, second, busy])),
        again("feature/second", `${own}-2`),
      );
      // A chat that worked in the project's folder, or in a folder T3 forgot, has none.
      assert.deepStrictEqual(
        yield* start(several([shell("root", { code: "ACME-7", archived: true })])),
        fresh,
      );
      assert.deepStrictEqual(yield* start(several([old("lost", 1, "/elsewhere")])), fresh);

      // A folder that can't come back now is for its first turn to report, in the chat.
      const blocked = several([...shells]);
      const restore = () => Effect.fail("feature/newer is open in the main folder");
      const layer = Layer.merge(
        blocked.layer,
        Layer.succeed(ThreadWorktreeRestore, { restore } as never),
      );
      assert.deepStrictEqual(yield* start({ ...blocked, layer }), again("feature/newer"));
    }),
  );

  it.effect("a night run does the same", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* start(several(), true), fresh);
    }),
  );

  it.effect("a rolled-over chat stays in its folder", () => {
    const recorded = several();
    const from = shell("t1", { code: "ACME-7", worktreePath: own, branch: "feature/ACME-7" });
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      yield* engine.startRolledThread({ fromThreadId: "t1", prompt: "go on" });
      assert.deepStrictEqual(recorded.launched[0]?.workspaceStrategy, {
        type: "existing_worktree",
        worktreePath: own,
        branch: "feature/ACME-7",
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          recorded.layer,
          Layer.succeed(ThreadManagementService, {
            getThreadProjection: () => Effect.succeed({ thread: from }),
          } as never),
          Layer.succeed(AccountRouter, { carryChrome: () => Effect.void } as never),
        ),
      ),
    );
  });

  it.effect("each chat is told of the folder it works in", () => {
    const recorded = several([
      shell("ticket", { code: "ACME-7", worktreePath: own }),
      shell("shared", { parent: "ticket", worktreePath: own }),
      shell("unit", { parent: "ticket", worktreePath: "/worktrees/acme/fix-1" }),
      shell("root", { code: "ACME-7" }),
    ]);
    const facts = {
      projectFolder: "/work/acme",
      repositories: ["shop", "shop-admin"],
      // There is no repository in these folders.
      gitData: [],
    };
    return Effect.gen(function* () {
      const engine = yield* makeEngine;
      assert.deepStrictEqual(
        yield* Effect.forEach(["ticket", "shared", "unit", "root", "gone"], engine.ticketFolder),
        [
          { ...facts, ownCopies: [] },
          { ...facts, ownCopies: [] },
          { ...facts, ownCopies: ["shop"] },
          null,
          null,
        ],
      );
    }).pipe(Effect.provide(recorded.layer));
  });

  it.effect("a chat in a project without several is told nothing", () =>
    Effect.gen(function* () {
      const engine = yield* makeEngine;
      assert.isNull(yield* engine.ticketFolder("ticket"));
    }).pipe(Effect.provide(services([shell("ticket", { worktreePath: own })]).layer)),
  );
});
