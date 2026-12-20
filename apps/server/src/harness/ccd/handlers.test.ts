// oxlint-disable effecttsgo/node-builtin-import -- the worktree test drives real git in a temp folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  GitCommandError,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestratorMcpDelegateTaskInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as Toolkit from "effect/ai/Toolkit";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { recordingEngine } from "../units/testEngine.testkit.ts";
import * as CcdHandlers from "./handlers.ts";
import { CcdSessionMgmtToolkit, CcdSessionToolkit, CcdTurnToolkit } from "./tools.ts";

const COORD = ThreadId.make("thread-coordinator");
const CHILD_A = ThreadId.make("thread-child-a");
const CHILD_B = ThreadId.make("thread-child-b");
const STRANGER = ThreadId.make("thread-stranger");

const shell = (
  id: ThreadId,
  over: {
    readonly parent?: ThreadId;
    readonly working?: boolean;
    readonly branch?: string;
    readonly worktreePath?: string;
    readonly code?: string;
  } = {},
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(id, { activeRunId: over.working === false ? null : RunId.make("run:x") }),
  title: `Session ${id}`,
  branch: over.branch ?? null,
  worktreePath: over.worktreePath ?? null,
  lineage: {
    rootThreadId: over.parent ?? id,
    parentThreadId: over.parent ?? null,
    relationshipToParent: over.parent === undefined ? null : "subagent",
  },
  issues:
    over.code === undefined
      ? []
      : [
          invoyerIssueLink({
            code: over.code,
            projectId: ProjectId.make("project:mcp-test"),
            createdBy: "user",
            linkedAt: "2026-12-21T00:00:00.000Z",
          }),
        ],
});

const SHELLS: Record<string, OrchestrationV2ThreadShell> = {
  [COORD]: shell(COORD, { branch: "feature/INVR-595-2", code: "INVR-595" }),
  [CHILD_A]: shell(CHILD_A, {
    parent: COORD,
    working: false,
    branch: "feature/INVR-595-2-u2",
    worktreePath: "/wt/a",
  }),
  [CHILD_B]: shell(CHILD_B, { parent: COORD, branch: "feature/INVR-595-2-u1" }),
  [STRANGER]: shell(STRANGER),
};
const CHILDREN: Record<string, ReadonlyArray<ThreadId>> = { [COORD]: [CHILD_A, CHILD_B] };

const scopeFor = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("harness-environment"),
  requestNamespace: "harness-provider-session",
  thread: {
    threadId,
    providerSessionId: "harness-provider-session",
    providerInstanceId: liveThreadShell(threadId).providerInstanceId,
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
});

interface Seen {
  readonly delegated: Array<{
    readonly input: OrchestratorMcpDelegateTaskInput;
    readonly worktree:
      | { readonly branch?: string | undefined; readonly baseRef?: string | undefined }
      | undefined;
  }>;
  readonly sent: Array<{ readonly threadId: string; readonly message: string }>;
  readonly dispatched: Array<{ readonly type: string; readonly threadId?: string }>;
  readonly git: Array<string>;
  readonly removed: Array<string>;
}

const makeCcd = Effect.fn("makeCcd")(function* (git: {
  readonly status: string;
  readonly merged: boolean;
}) {
  const seen: Seen = { delegated: [], sent: [], dispatched: [], git: [], removed: [] };
  const threads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (threadId) => Effect.succeed(SHELLS[threadId] ?? null),
        listAppOwnedChildThreadIds: (threadId) => Effect.succeed(CHILDREN[threadId] ?? []),
        dispatch: (command) =>
          Effect.sync(() => {
            seen.dispatched.push(command as Seen["dispatched"][number]);
            return { sequence: 1, storedEvents: [] } as never;
          }),
      }),
    ),
  ).pipe(Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "ccd-mcp" })));
  const orchestrator = Layer.succeed(
    OrchestratorMcpService.OrchestratorMcpService,
    OrchestratorMcpService.OrchestratorMcpService.of({
      delegateTask: (_scope: unknown, input: OrchestratorMcpDelegateTaskInput) =>
        Effect.gen(function* () {
          seen.delegated.push({ input, worktree: yield* OrchestratorMcpService.DelegatedWorktree });
          return {
            taskId: NodeId.make("node-task"),
            childThreadId: ThreadId.make("thread-new-child"),
            childRunId: null,
            childNodeId: NodeId.make("node-child"),
            status: "starting",
          } as never;
        }),
      sendToThread: (
        _scope: unknown,
        input: { readonly threadId: string; readonly message: string },
      ) =>
        Effect.sync(() => {
          seen.sent.push({ threadId: input.threadId, message: input.message });
          return {} as never;
        }),
      readThread: () =>
        Effect.succeed({
          items: [
            {
              position: 7,
              createdBy: "agent",
              type: "assistant_message",
              title: null,
              text: "Done.",
            },
            { position: 6, createdBy: "agent", type: "user_message", title: null, text: "Brief" },
          ],
          earlierPosition: 5,
        } as never),
    } as unknown as OrchestratorMcpService.OrchestratorMcpServiceShape),
  );
  const gitLayer = Layer.succeed(
    GitVcsDriver.GitVcsDriver,
    GitVcsDriver.GitVcsDriver.of({
      execute: (input: GitVcsDriver.ExecuteGitInput) =>
        Effect.sync(() => {
          seen.git.push(`${input.cwd} ${input.args.join(" ")}`);
          const [verb] = input.args;
          const exitCode = verb === "merge-base" ? (git.merged ? 0 : 1) : 0;
          const stdout =
            verb === "status" ? git.status : verb === "rev-parse" ? "/repo/.git\n" : "";
          return { exitCode, stdout } as never;
        }),
      removeWorktree: (input: { readonly path: string }) =>
        Effect.sync(() => void seen.removed.push(input.path)),
    } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
  );
  const engine = recordingEngine();
  const context = yield* Layer.build(
    Layer.mergeAll(
      threads,
      orchestrator,
      gitLayer,
      Layer.succeed(HarnessEngine, engine.engine),
      NodeCrypto.layer,
    ),
  );
  const build = <Tools extends Record<string, never>>(
    toolkit: Toolkit.Toolkit<Tools>,
    handlers: McpToolAccess.HandlersLayer<Tools, never, never>,
  ) =>
    toolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(handlers)),
      Effect.provideContext(context),
    );
  const kits = {
    session: yield* build(CcdSessionToolkit as never, CcdHandlers.sessionLayer as never),
    mgmt: yield* build(CcdSessionMgmtToolkit as never, CcdHandlers.sessionMgmtLayer as never),
    turn: yield* build(CcdTurnToolkit as never, CcdHandlers.turnLayer as never),
  };
  const call = (
    kit: keyof typeof kits,
    name: string,
    params: Record<string, unknown>,
    threadId: ThreadId = COORD,
  ) =>
    (kits[kit] as unknown as Toolkit.WithHandler<never>)
      .handle(name as never, params as never)
      .pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((parts) => parts.at(-1)?.result as unknown as Record<string, unknown>),
        Effect.catch((error) => Effect.succeed(error as unknown as Record<string, unknown>)),
        Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(threadId)),
        Effect.provideContext(context),
      );
  return { call, seen, engine };
});

const refusal = (result: Record<string, unknown>) =>
  result._tag === "OrchestratorMcpFailure" ? String(result.message) : null;

describe("ccd_session", () => {
  it.effect("start_session starts a worktree sub-session from the brief", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      const result = yield* call("session", "start_session", {
        initiation: "user_asked",
        title: "U2 ccd tools",
        prompt: "Build U2.",
        background: "Ticket INVR-595-2 makes Harness run Parts like desktop.",
        branch_name: "feature/INVR-595-2-u2",
        source_branch: "feature/INVR-595-2",
      });
      assert.strictEqual(result.session_id, "thread-new-child");
      assert.deepStrictEqual(seen.delegated, [
        {
          input: {
            task: "Ticket INVR-595-2 makes Harness run Parts like desktop.\n\nBuild U2.",
            title: "U2 ccd tools",
            isolation: "worktree",
            mode: "async",
          },
          worktree: { branch: "feature/INVR-595-2-u2", baseRef: "feature/INVR-595-2" },
        },
      ]);
    }),
  );

  it.effect("start_session refuses nesting, cards, forks and other places", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      const brief = { prompt: "x" };
      for (const [params, caller] of [
        [brief, CHILD_A],
        [{ ...brief, initiation: "offer" }, COORD],
        [{ ...brief, initiation: "own_initiative" }, COORD],
        [{ ...brief, context: "fork" }, COORD],
        [{ ...brief, target: "cloud" }, COORD],
        [{ ...brief, host: "devbox" }, COORD],
        [{ ...brief, preset: "staging" }, COORD],
      ] as const) {
        const result = yield* call("session", "start_session", params, caller);
        assert.isNotNull(refusal(result), JSON.stringify(params));
      }
      assert.deepStrictEqual(seen.delegated, []);
    }),
  );

  it.effect("PushNotification notifies the owner as the session's words", () =>
    Effect.gen(function* () {
      const { call, engine } = yield* makeCcd({ status: "", merged: true });
      const result = yield* call("session", "PushNotification", { message: "ready for Part 3" });
      assert.deepStrictEqual(result.event, { type: "owner.notify", message: "ready for Part 3" });
      assert.strictEqual(engine.notified[0]?.title, "INVR-595: ready for Part 3");
      assert.strictEqual(engine.notified[0]?.threadId, COORD);
      const chapter = yield* call("session", "mark_chapter", { title: "Coding" });
      assert.deepStrictEqual(chapter.event, { type: "turn.chapter", title: "Coding" });
      const dismissed = yield* call("session", "dismiss_task", { task_id: "t" });
      assert.isTrue(dismissed.dismissed);
    }),
  );
});

describe("ccd_session_mgmt", () => {
  it.effect("acts only on the caller's family", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      yield* call("mgmt", "send_message", { session_id: CHILD_A, message: "go" });
      // A running child reaches its parent and its sibling.
      yield* call("mgmt", "send_message", { session_id: "parent", message: "q" }, CHILD_B);
      yield* call("mgmt", "send_message", { session_id: CHILD_A, message: "hi" }, CHILD_B);
      assert.deepStrictEqual(seen.sent, [
        { threadId: CHILD_A, message: "go" },
        { threadId: COORD, message: "q" },
        { threadId: CHILD_A, message: "hi" },
      ]);
      for (const [name, params, caller] of [
        ["send_message", { session_id: STRANGER, message: "x" }, COORD],
        ["send_message", { session_id: COORD, message: "x" }, STRANGER],
        ["list_events", { session_id: STRANGER }, COORD],
        ["get_session", { session_id: STRANGER }, COORD],
        ["archive_session", { session_id: STRANGER }, COORD],
      ] as const) {
        assert.isNotNull(refusal(yield* call("mgmt", name, params, caller)), name);
      }
      assert.lengthOf(seen.sent, 3);

      const listed = yield* call("mgmt", "list_sessions", { linked: true });
      assert.deepStrictEqual(
        (listed.sessions as ReadonlyArray<Record<string, unknown>>).map((row) => [
          row.session_id,
          row.state,
          row.parent_session_id,
        ]),
        [
          [CHILD_A, "idle", COORD],
          [CHILD_B, "working", COORD],
        ],
      );
      const own = yield* call("mgmt", "get_session", { session_id: "self" }, CHILD_B);
      assert.strictEqual(own.branch, "feature/INVR-595-2-u1");
      const events = yield* call("mgmt", "list_events", { session_id: CHILD_A });
      assert.strictEqual(events.transcript, "[agent] Brief\n\n[agent] Done.");
      assert.strictEqual(events.before_uuid, "5");
    }),
  );

  it.effect("archive_session removes a clean merged worktree and keeps the branch", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      const result = yield* call("mgmt", "archive_session", { session_id: CHILD_A });
      assert.strictEqual(result.worktree, "removed");
      assert.deepStrictEqual(
        seen.dispatched.map(({ type, threadId }) => ({ type, threadId })),
        [{ type: "thread.archive", threadId: CHILD_A }],
      );
      assert.deepStrictEqual(seen.removed, ["/wt/a"]);
      assert.include(
        seen.git,
        "/wt/a merge-base --is-ancestor refs/heads/feature/INVR-595-2-u2 refs/heads/feature/INVR-595-2",
      );
      assert.isFalse(seen.git.some((line) => line.includes("branch -d") || line.includes("-D")));
    }),
  );

  it.effect("archive_session keeps a dirty or unmerged worktree and refuses a working one", () =>
    Effect.gen(function* () {
      for (const git of [
        { status: " M src/a.ts\n", merged: true },
        { status: "?? new.ts\n", merged: true },
        { status: "", merged: false },
      ]) {
        const { call, seen } = yield* makeCcd(git);
        const result = yield* call("mgmt", "archive_session", { session_id: CHILD_A });
        assert.strictEqual(result.worktree, "kept", JSON.stringify(git));
        assert.isTrue(result.archived);
        assert.deepStrictEqual(seen.removed, []);
      }
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      assert.isNotNull(refusal(yield* call("mgmt", "archive_session", { session_id: CHILD_B })));
      // A child archives no parent or sibling.
      assert.isNotNull(
        refusal(yield* call("mgmt", "archive_session", { session_id: "parent" }, CHILD_B)),
      );
      assert.deepStrictEqual(seen.dispatched, []);
    }),
  );
});

describe("ccd_turn", () => {
  it.effect("update_plan keeps the pinned list and wrap_up fills the card", () =>
    Effect.gen(function* () {
      const { call } = yield* makeCcd({ status: "", merged: true });
      assert.isNotNull(refusal(yield* call("turn", "update_plan", { advance: true })));
      const items = [
        { content: "Read", status: "in_progress" },
        { content: "Build", status: "pending" },
        { content: "Test", status: "pending" },
      ];
      yield* call("turn", "update_plan", { items });
      const advanced = yield* call("turn", "update_plan", { advance: true });
      assert.deepStrictEqual(
        (advanced.event as { items: ReadonlyArray<{ status: string }> }).items.map(
          (item) => item.status,
        ),
        ["completed", "in_progress", "pending"],
      );
      const jumped = yield* call("turn", "update_plan", { done: [2], start: 3 });
      assert.deepStrictEqual(
        (jumped.event as { items: ReadonlyArray<{ status: string }> }).items.map(
          (item) => item.status,
        ),
        ["completed", "completed", "in_progress"],
      );
      const wrap = yield* call("turn", "wrap_up", {
        recap: "U2 is built.",
        ask: "Merge it?",
        actions: [{ label: "Merge U2" }],
      });
      assert.deepStrictEqual(wrap.event, {
        type: "turn.wrapUp",
        recap: "U2 is built.",
        ask: "Merge it?",
        actions: [{ label: "Merge U2" }],
      });
    }),
  );
});

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" });

describe("disposeWorktree", () => {
  it.effect("on a real repository: removes only a clean, merged worktree; keeps branches", () =>
    Effect.gen(function* () {
      const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ccd-")));
      const repo = NodePath.join(root, "repo");
      NodeFS.mkdirSync(repo);
      git(repo, "init", "-q", "-b", "main");
      git(
        repo,
        "-c",
        "user.email=t@t",
        "-c",
        "user.name=t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "a",
      );
      const worktree = NodePath.join(root, "wt");
      git(repo, "worktree", "add", "-q", "-b", "unit", worktree);
      const run: CcdHandlers.GitRun = (cwd, args) =>
        Effect.try({
          try: () => {
            const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
            return { exitCode: result.status ?? 1, stdout: result.stdout };
          },
          catch: (cause) =>
            new GitCommandError({ operation: "t", command: "git", cwd, detail: String(cause) }),
        });
      const remove = (cwd: string, path: string) =>
        Effect.try({
          try: () => void git(cwd, "worktree", "remove", path),
          catch: (cause) =>
            new GitCommandError({ operation: "t", command: "git", cwd, detail: String(cause) }),
        });
      const dispose = () =>
        CcdHandlers.disposeWorktree({
          run,
          remove,
          worktreePath: worktree,
          branch: "unit",
          parentBranch: "main",
        });

      NodeFS.writeFileSync(NodePath.join(worktree, "work.txt"), "x");
      assert.strictEqual((yield* dispose()).worktree, "kept");
      git(worktree, "add", "work.txt");
      git(worktree, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "work");
      // Committed but not merged into main.
      assert.strictEqual((yield* dispose()).worktree, "kept");
      git(repo, "merge", "-q", "--ff-only", "unit");
      assert.strictEqual((yield* dispose()).worktree, "removed");
      assert.isFalse(NodeFS.existsSync(worktree));
      assert.include(git(repo, "branch", "--list", "unit"), "unit");
      NodeFS.rmSync(root, { recursive: true, force: true });
    }),
  );
});
