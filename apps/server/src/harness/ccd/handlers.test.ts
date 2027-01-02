// oxlint-disable effecttsgo/node-builtin-import -- the worktree test drives real git in a temp folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GitCommandError } from "@t3tools/contracts/git";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpDelegateTaskInput } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import type * as Toolkit from "effect/ai/Toolkit";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../mcp/OrchestratorMcpService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as HarnessCards from "../mcp/HarnessCards.ts";
import { WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../../vcs/VcsProcess.ts";
import { ProjectRepositories, ProjectRepositoriesError } from "../projects/ProjectRepositories.ts";
import { TicketCopies } from "../repositories/TicketCopies.ts";
import { invoyerIssueLink } from "../tickets/sessionRule.ts";
import { TicketService } from "../tickets/TicketService.ts";
import { HarnessEngine } from "../units/HarnessEngine.ts";
import { baseLayer, recordingEngine } from "../units/testEngine.testkit.ts";
import { UnitBoard } from "../units/UnitBoard.ts";
import * as CcdHandlers from "./handlers.ts";
import * as StartSession from "./startSession.ts";
import { CcdSessionMgmtToolkit, CcdSessionToolkit, CcdTurnToolkit } from "./tools.ts";

const COORD = ThreadId.make("thread-coordinator");
const CHILD_A = ThreadId.make("thread-child-a");
const CHILD_B = ThreadId.make("thread-child-b");
const STRANGER = ThreadId.make("thread-stranger");
const ASKING = ThreadId.make("thread-child-asking");
const IN_MY_FOLDER = ThreadId.make("thread-child-in-my-folder");
const NO_BRANCH = ThreadId.make("thread-no-branch");
const CHILD_NO_BRANCH = ThreadId.make("thread-child-no-branch");

const shell = (
  id: ThreadId,
  over: {
    readonly parent?: ThreadId;
    readonly working?: boolean;
    readonly branch?: string;
    readonly worktreePath?: string;
    readonly code?: string;
    readonly asking?: boolean;
  } = {},
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(id, { activeRunId: over.working === false ? null : RunId.make("run:x") }),
  ...(over.asking === true ? { pendingRuntimeRequest: { requestId: "r" } as never } : {}),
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
  [COORD]: shell(COORD, { branch: "feature/JKLM-595-2", code: "JKLM-595" }),
  [CHILD_A]: shell(CHILD_A, {
    parent: COORD,
    working: false,
    branch: "feature/JKLM-595-2-u2",
    worktreePath: "/wt/a",
  }),
  [CHILD_B]: shell(CHILD_B, { parent: COORD, branch: "feature/JKLM-595-2-u1" }),
  [STRANGER]: shell(STRANGER),
  [NO_BRANCH]: shell(NO_BRANCH, { code: "JKLM-595" }),
  [CHILD_NO_BRANCH]: shell(CHILD_NO_BRANCH, {
    parent: NO_BRANCH,
    working: false,
    worktreePath: "/wt/d",
  }),
  [ASKING]: shell(ASKING, { parent: COORD, working: false, asking: true, worktreePath: "/wt/c" }),
  [IN_MY_FOLDER]: shell(IN_MY_FOLDER, {
    parent: COORD,
    working: false,
    worktreePath: "/repo-link",
  }),
  // The second of its name.
  "thread-new-child": {
    ...shell(ThreadId.make("thread-new-child"), { parent: COORD }),
    title: "U2 ccd tools (2)",
  },
};
const CHILDREN: Record<string, ReadonlyArray<ThreadId>> = {
  [COORD]: [CHILD_A, CHILD_B, ASKING, IN_MY_FOLDER],
  [NO_BRANCH]: [CHILD_NO_BRANCH],
};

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
      | {
          readonly branch?: string | undefined;
          readonly baseRef?: string | undefined;
          readonly repository?:
            | { readonly name: string; readonly path: string; readonly copy: string }
            | undefined;
          readonly byOwner?: boolean | undefined;
        }
      | undefined;
  }>;
  /** The engine's name for each start. */
  readonly commands: Array<string>;
  readonly sent: Array<{ readonly threadId: string; readonly message: string }>;
  /** Chats whose folder archive_session said it tidies itself, and before which command. */
  readonly claimed: Array<string>;
  readonly dispatched: Array<{ readonly type: string; readonly threadId?: string }>;
  readonly git: Array<string>;
  readonly removed: Array<string>;
  readonly board: Array<string>;
}

const makeCcd = Effect.fn("makeCcd")(function* (git: {
  readonly status: string;
  readonly merged: boolean;
  /** What `rev-parse --abbrev-ref HEAD` prints in the coordinator's folder. */
  readonly head?: string;
  /** A project with several repositories, `api` and `web`: the ticket's copies, null in no folder. */
  readonly several?: ReadonlyArray<string> | null;
  /** Why a session's ticket folder stays; it goes when not given. */
  readonly kept?: ReadonlyArray<string>;
  /** Request keys whose start the engine answered already, and how. */
  readonly answered?: Readonly<Record<string, "accepted" | "rejected">>;
}) {
  const repository = (name: string) => ({ name, folder: `/repo/${name}` });
  const seen: Seen = {
    delegated: [],
    commands: [],
    sent: [],
    dispatched: [],
    git: [],
    removed: [],
    board: [],
    claimed: [],
  };
  /** A command's id ends with its request key. */
  const answerOf = (id: string) => git.answered?.[decodeURIComponent(id.split(":").at(-1)!)];
  const threads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (threadId) => Effect.succeed(SHELLS[threadId] ?? null),
        hasReceipt: (id) => Effect.succeed(answerOf(id) !== undefined),
        hasAcceptedReceipt: (id) => Effect.succeed(answerOf(id) === "accepted"),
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
      delegateTask: (
        scope: McpInvocationContext.McpInvocationScope,
        input: OrchestratorMcpDelegateTaskInput,
      ) =>
        Effect.gen(function* () {
          seen.commands.push(
            OrchestratorMcpService.stableCommandId({
              scope,
              requestKey: input.clientRequestId ?? "",
              operation: "delegate-task",
            }),
          );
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
            // An agent's page leaves unset fields out.
            { position: 6, createdBy: "agent", type: "user_message", text: "Brief" },
            { position: 5, type: "error", title: "Cut", text: "Limit" },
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
          const hardened = WORKSPACE_GIT_HARDENED_CONFIG_ARGS.length;
          assert.deepStrictEqual(
            input.args.slice(0, hardened),
            [...WORKSPACE_GIT_HARDENED_CONFIG_ARGS],
            "git in an agent's folder",
          );
          const args = input.args.slice(hardened);
          seen.git.push(`${input.cwd} ${args.join(" ")}`);
          const [verb] = args;
          const exitCode =
            verb === "merge-base"
              ? git.merged
                ? 0
                : 1
              : args.includes("--verify")
                ? args.at(-1) === "refs/heads/feature/JKLM-595-2"
                  ? 0
                  : 1
                : verb === "check-ref-format" && args.at(-1)!.includes("..")
                  ? 1
                  : 0;
          const stdout =
            verb === "status"
              ? git.status
              : args.includes("--abbrev-ref")
                ? `${git.head ?? "feature/JKLM-595-2-renamed"}\n`
                : verb === "rev-parse"
                  ? "/repo/.git\n"
                  : "";
          return { exitCode, stdout } as never;
        }),
      removeWorktree: (input: { readonly path: string }) =>
        Effect.sync(() => void seen.removed.push(input.path)),
    } as unknown as GitVcsDriver.GitVcsDriver["Service"]),
  );
  const engine = recordingEngine();
  const base = Layer.merge(baseLayer("t3-harness-ccd-"), NodeCrypto.layer);
  const context = yield* Layer.build(
    Layer.mergeAll(
      HarnessCards.layer.pipe(Layer.provide(base)),
      Layer.succeed(TicketService, {
        get: (code: string) => Effect.succeed({ code, project: { id: 15, name: "Shop" } }),
      } as never),
      Layer.succeed(ServerEnvironment.ServerEnvironment, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("harness-environment")),
      } as never),
      threads,
      orchestrator,
      gitLayer,
      Layer.succeed(HarnessEngine, engine.engine),
      Layer.succeed(ProjectRepositories, {
        several: () => Effect.succeed(git.several !== undefined),
        resolve: (_projectId: ProjectId, named: string) => {
          const name = named.split("/").at(-1)!;
          return name === "api" || name === "web"
            ? Effect.succeed(repository(name))
            : Effect.fail(
                new ProjectRepositoriesError({ detail: `"${named}" is not here: api, web.` }),
              );
        },
      } as unknown as ProjectRepositories["Service"]),
      Layer.succeed(TicketCopies, {
        archiving: <A, E>(threadId: ThreadId, archive: Effect.Effect<A, E>) =>
          Effect.suspend(() => {
            seen.claimed.push(`${threadId} before ${seen.dispatched.length + 1}`);
            return archive;
          }),
        ownWorktree: () => Effect.succeed(true),
        list: () =>
          Effect.succeed(
            git.several?.map((name) => ({ repository: repository(name), path: `/t/${name}` })) ??
              null,
          ),
        tidy: (threadId: ThreadId) =>
          Effect.sync(() => {
            seen.removed.push(`folder of ${threadId}`);
            return git.kept === undefined
              ? { removed: true, reasons: [] }
              : { removed: false, reasons: git.kept };
          }),
      } as unknown as TicketCopies["Service"]),
      Layer.succeed(
        ProjectService.ProjectService,
        ProjectService.ProjectService.of({
          getById: () => Effect.succeedSome({ workspaceRoot: "/repo" } as never),
        } as unknown as ProjectService.ProjectService["Service"]),
      ),
      Layer.succeed(
        UnitBoard,
        UnitBoard.of({
          threadResumed: (threadId: string) =>
            Effect.sync(() => void seen.board.push(`resumed ${threadId}`)),
          threadArchived: (threadId: string) =>
            Effect.sync(() => void seen.board.push(`archived ${threadId}`)),
        } as unknown as UnitBoard["Service"]),
      ),
      NodeCrypto.layer,
      Path.layer,
      Layer.succeed(FileSystem.FileSystem, {
        realPath: (folder: string) =>
          Effect.succeed(folder === "/repo-link" ? "/repo" : folder.replace(/\/$/u, "")),
      } as unknown as FileSystem.FileSystem),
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
  const cards = yield* HarnessCards.HarnessCards.pipe(Effect.provideContext(context));
  const startForOwner = (
    input: Parameters<StartSession.SubSessions["Service"]["startForOwner"]>[0],
  ) =>
    StartSession.SubSessions.pipe(
      Effect.flatMap((subSessions) => subSessions.startForOwner(input)),
      Effect.provide(StartSession.layer),
      Effect.provideContext(context),
    );
  return { call, seen, engine, cards, startForOwner };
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
        background: "Ticket JKLM-595-2 makes Resolver run Parts like desktop.",
        branch_name: "feature/JKLM-595-2-u2",
        source_branch: "feature/JKLM-595-2",
      });
      assert.strictEqual(result.session_id, "thread-new-child");
      assert.strictEqual(result.title, "U2 ccd tools (2)", "the name its chat got");
      assert.deepStrictEqual(seen.delegated, [
        {
          input: {
            task: "Ticket JKLM-595-2 makes Resolver run Parts like desktop.\n\nBuild U2.",
            title: "U2 ccd tools",
            isolation: "worktree",
            mode: "async",
          },
          worktree: { branch: "feature/JKLM-595-2-u2", baseRef: "feature/JKLM-595-2" },
        },
      ]);
      // Without a worktree it still tells delegateTask that start_session called.
      const shared = yield* call("session", "start_session", {
        prompt: "Read only.",
        use_worktree: false,
        effort: "high",
        wake_when_done: true,
      });
      assert.deepStrictEqual(seen.delegated[1]?.worktree, {});
      assert.include(String(shared.note), "effort is not supported");
      assert.include(String(shared.note), "wake_when_done is not supported");
    }),
  );

  it.effect("start_session takes only valid, new branch names", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      for (const params of [
        { branch_name: "-D" },
        { source_branch: "--orphan" },
        { branch_name: "feature/a..b" },
        { branch_name: "feature/x@{1}" },
        { source_branch: "main@{yesterday}" },
        { branch_name: "feature/JKLM-595-2" },
      ]) {
        const result = yield* call("session", "start_session", { prompt: "x", ...params });
        assert.isNotNull(refusal(result), JSON.stringify(params));
      }
      assert.deepStrictEqual(seen.delegated, []);
      // The source branch itself may be named as the branch to work on.
      yield* call("session", "start_session", {
        prompt: "x",
        branch_name: "feature/JKLM-595-2",
        source_branch: "feature/JKLM-595-2",
      });
      assert.lengthOf(seen.delegated, 1);
    }),
  );

  it.effect("start_session refuses nesting, offers, forks and other places", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      const brief = { prompt: "x" };
      for (const [params, caller] of [
        [brief, CHILD_A],
        [{ ...brief, initiation: "offer" }, COORD],
        [{ ...brief, proposal_id: "card" }, COORD],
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

  it.effect("start_session refuses an own copy it can't place, before anything starts", () =>
    Effect.gen(function* () {
      const inFolder = { status: "", merged: true, several: ["api"] };
      const NAME_IT =
        "This project has several repositories. Name the one the session works on with cwd, one of: api.";
      for (const [git, params, sentence] of [
        [inFolder, {}, NAME_IT],
        [inFolder, { cwd: "apii" }, '"apii" is not here: api, web.'],
        [
          inFolder,
          { cwd: "web" },
          "This ticket has no copy of web yet. Call add_repository first.",
        ],
        [
          { ...inFolder, several: [] },
          {},
          "This ticket has no copy of a repository yet. Call add_repository first.",
        ],
        [
          inFolder,
          { cwd: "api", source_branch: "feature/typo" },
          "source_branch feature/typo does not exist in api.",
        ],
        [
          inFolder,
          { cwd: "api", branch_name: "feature/JKLM-595-2" },
          "Branch feature/JKLM-595-2 already exists. Name a new branch, or leave branch_name out.",
        ],
        ...[{}, { cwd: "api" }].map(
          (params) =>
            [
              { ...inFolder, several: null },
              params,
              "This chat works in the project's main folder, so it can't have copies. Archive it and start JKLM-595 again.",
            ] as const,
        ),
      ] as const) {
        const { call, seen } = yield* makeCcd(git);
        const result = yield* call("session", "start_session", { prompt: "x", ...params });
        assert.strictEqual(refusal(result), sentence);
        assert.deepStrictEqual(seen.delegated, []);
      }
    }),
  );

  it.effect("start_session's own copy is cut from the ticket's branch or the one it names", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true, several: ["api", "web"] });
      const repository = { name: "api", path: "/repo/api", copy: "/t/api" };
      for (const cwd of ["api", "/t/api"]) {
        yield* call("session", "start_session", { prompt: "x", cwd, branch_name: "unit/one" });
      }
      assert.deepStrictEqual(
        seen.delegated.map(({ worktree }) => worktree),
        Array.from({ length: 2 }, () => ({
          branch: "unit/one",
          baseRef: "feature/JKLM-595-2",
          repository,
        })),
      );
      // Names are checked where the copy is, and the task itself stays as it was written.
      assert.include(seen.git, "/t/api check-ref-format --branch unit/one");
      assert.isFalse(seen.git.some((line) => line.startsWith("/repo ")));
      assert.strictEqual(seen.delegated[0]?.input.task, "x");
    }),
  );

  it.effect("a coordinator without a branch has to name the one to cut from", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true, several: ["api"] });
      const start = (params: object) =>
        call("session", "start_session", { prompt: "x", cwd: "api", ...params }, NO_BRANCH);
      assert.strictEqual(
        refusal(yield* start({})),
        "Your chat has no branch to cut from. Name one with source_branch.",
      );
      yield* start({ source_branch: "feature/JKLM-595-2" });
      assert.lengthOf(seen.delegated, 1);
    }),
  );

  it.effect("a session that shares the folder needs no cwd, and is told of the one it gets", () =>
    Effect.gen(function* () {
      const shared = { prompt: "Read only.", use_worktree: false };
      const inFolder = yield* makeCcd({ status: "", merged: true, several: ["api"] });
      yield* inFolder.call("session", "start_session", shared);
      yield* inFolder.call("session", "start_session", { ...shared, cwd: "api" });
      yield* inFolder.call("session", "start_session", { ...shared, cwd: "web" });
      assert.deepStrictEqual(
        inFolder.seen.delegated.map(({ input, worktree }) => [
          input.task,
          input.isolation,
          worktree,
        ]),
        [
          ["Read only.", "shared", {}],
          ["Work on api, in /t/api.\n\nRead only.", "shared", {}],
          ["Look at web, in /repo/web: read it, never change it.\n\nRead only.", "shared", {}],
        ],
      );
      assert.strictEqual(
        refusal(yield* inFolder.call("session", "start_session", { ...shared, cwd: "apii" })),
        '"apii" is not here: api, web.',
      );
    }),
  );

  it.effect("with one repository cwd may name the project itself and nothing else", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      for (const cwd of [".", "/repo", "/repo/", "repo"]) {
        yield* call("session", "start_session", { prompt: "x", cwd });
      }
      assert.deepStrictEqual(
        seen.delegated.map(({ worktree }) => worktree),
        Array.from({ length: 4 }, () => ({ branch: undefined, baseRef: undefined })),
      );
      for (const cwd of ["/elsewhere", "src", "/repo/src"]) {
        assert.strictEqual(
          refusal(yield* call("session", "start_session", { prompt: "x", cwd })),
          "Resolver starts sessions only in this project on this computer; cwd is not supported. Leave it out.",
        );
      }
      assert.lengthOf(seen.delegated, 4);
    }),
  );

  it.effect("PushNotification notifies the owner as the session's words", () =>
    Effect.gen(function* () {
      const { call, engine } = yield* makeCcd({ status: "", merged: true });
      const result = yield* call("session", "PushNotification", { message: "ready for Part 3" });
      assert.deepStrictEqual(result.event, { type: "owner.notify", message: "ready for Part 3" });
      assert.strictEqual(engine.notified[0]?.title, "JKLM-595: ready for Part 3");
      assert.strictEqual(engine.notified[0]?.threadId, COORD);
      assert.match(engine.notified[0]!.body, /^From the session “[^“”]+”\.$/u);
      const chapter = yield* call("session", "mark_chapter", { title: "Coding" });
      assert.deepStrictEqual(chapter.event, { type: "turn.chapter", title: "Coding" });
    }),
  );

  const idea = {
    initiation: "own_initiative",
    title: "Speed up the seller list",
    prompt: "Load the list page by page.",
    background: "It loads in 6 seconds with 400 sellers. Seen while testing the import.",
  };

  it.effect("start_session suggests a session as a card and starts nothing", () =>
    Effect.gen(function* () {
      const { call, seen, cards } = yield* makeCcd({ status: "", merged: true });
      const part = yield* call("session", "start_session", idea);
      const own = yield* call("session", "start_session", {
        ...idea,
        title: "Warn before a smoke test of smoked fish is deleted",
        why: "Nobody can bring it back.",
        place: "newTicket",
      });
      const [first, second] = yield* cards.list;
      assert.strictEqual(part.task_id, first?.id);
      assert.strictEqual(own.task_id, second?.id);
      assert.isUndefined(part.session_id);
      assert.include(String(part.note), "Nothing runs until they start it");
      assert.deepInclude(first, { threadId: COORD, ticketCode: "JKLM-595" });
      assert.strictEqual(first?.runId, SHELLS[COORD]!.activeRunId ?? "");
      assert.deepStrictEqual(first?.proposal, {
        kind: "session",
        title: "Speed up the seller list",
        why: "It loads in 6 seconds with 400 sellers.",
        prompt: `${idea.background}\n\n${idea.prompt}`,
        place: "ticket",
        project: { id: 15, name: "Shop" },
        repository: null,
      });
      assert.deepInclude(second?.proposal, {
        title: "Warn before a test of smoked fish is deleted",
        why: "Nobody can bring it back.",
        place: "newTicket",
      });
      assert.deepStrictEqual(seen.delegated, []);
    }),
  );

  it.effect("start_session refuses a suggestion it can't keep, and says why", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeCcd({ status: "", merged: true });
      const { title: _title, ...untitled } = idea;
      const { background: _background, ...unreasoned } = idea;
      for (const [params, caller, says] of [
        [idea, CHILD_B, "sub-session"],
        [idea, STRANGER, "task code"],
        [untitled, COORD, "title"],
        [{ ...idea, title: "x".repeat(81) }, COORD, "80"],
        [unreasoned, COORD, "why"],
        [{ ...idea, model: "opus" }, COORD, "model"],
        [{ ...idea, branch_name: "feature/x" }, COORD, "branch_name"],
        [{ ...idea, use_worktree: false }, COORD, "use_worktree"],
        [{ ...idea, place: "newTicket", cwd: "repo" }, COORD, "cwd"],
        [{ ...idea, prompt: "x".repeat(20_001) }, COORD, "20000"],
        [{ ...idea, target: "cloud" }, COORD, "target"],
      ] as const) {
        const said = refusal(yield* call("session", "start_session", params, caller));
        assert.include(said ?? "", says, JSON.stringify(params).slice(0, 200));
      }
      assert.deepStrictEqual(yield* cards.list, []);
    }),
  );

  it.effect("start_session keeps three open suggestions and forgets no answer of the owner", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeCcd({ status: "", merged: true });
      const suggest = (title: string) => call("session", "start_session", { ...idea, title });
      yield* suggest("One");
      yield* suggest("Two");
      yield* suggest("Three");
      assert.include(refusal(yield* suggest("Four")) ?? "", "3 suggestions");
      const [one] = yield* cards.list;
      yield* cards.changeSuggestion(one!.id, { seen: HarnessCards.cardDigest(one!) }, (card) => ({
        ...card,
        status: "dismissed",
      }));
      assert.include(refusal(yield* suggest("One")) ?? "", "The owner dismissed this");
      assert.include(refusal(yield* suggest("Two")) ?? "", "already");
    }),
  );

  it.effect("a suggested part is checked like a start: its repository has to be there", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeCcd({ status: "", merged: true, several: ["api"] });
      assert.include(refusal(yield* call("session", "start_session", idea)) ?? "", "cwd");
      const missing = yield* call("session", "start_session", { ...idea, cwd: "web" });
      assert.include(refusal(missing) ?? "", "add_repository");
      yield* call("session", "start_session", { ...idea, cwd: "/repo/api" });
      const [card] = yield* cards.list;
      assert.strictEqual(card?.proposal.kind === "session" && card.proposal.repository, "api");
      // A ticket of its own takes in its repositories itself.
      yield* call("session", "start_session", { ...idea, title: "Own", place: "newTicket" });
      assert.lengthOf(yield* cards.list, 2);
    }),
  );

  it.effect("dismiss_task takes back an open card of the same chat, and no other", () =>
    Effect.gen(function* () {
      const { call, cards } = yield* makeCcd({ status: "", merged: true });
      const { task_id } = yield* call("session", "start_session", idea);
      const others = yield* call("session", "dismiss_task", { task_id }, NO_BRANCH);
      assert.include(refusal(others) ?? "", "no open suggestion");
      assert.lengthOf(yield* cards.list, 1);
      const own = yield* call("session", "dismiss_task", { task_id, reason: "Done here." });
      assert.isTrue(own.dismissed);
      assert.deepStrictEqual(yield* cards.list, []);
      assert.isNotNull(refusal(yield* call("session", "dismiss_task", { task_id })));
      // Taken back is not dismissed by the owner: it may be suggested again, better.
      assert.isNull(refusal(yield* call("session", "start_session", idea)));
    }),
  );

  it.effect("a start the engine refused can be tried again, and an accepted one never twice", () =>
    Effect.gen(function* () {
      const idea = { title: "List", prompt: "Do it.", repository: null, key: "card-1" };
      const keyAfter = Effect.fnUntraced(function* (
        answered: Readonly<Record<string, "accepted" | "rejected">>,
      ) {
        const { seen, startForOwner } = yield* makeCcd({ status: "", merged: true, answered });
        yield* startForOwner({ parent: SHELLS[COORD]!, ...idea });
        return seen.delegated.map(({ input }) => input.clientRequestId);
      });
      assert.deepStrictEqual(yield* keyAfter({ "card-1": "accepted" }), ["card-1"]);
      // The engine would answer the same key with the same refusal for ever.
      assert.deepStrictEqual(yield* keyAfter({ "card-1": "rejected" }), ["card-1 again 1"]);
      assert.deepStrictEqual(
        yield* keyAfter({ "card-1": "rejected", "card-1 again 1": "accepted" }),
        ["card-1 again 1"],
      );
    }),
  );

  it.effect("a card's start keeps its name when its ticket's chat changed since", () =>
    Effect.gen(function* () {
      const { seen, startForOwner } = yield* makeCcd({ status: "", merged: true });
      const idea = { title: "List", prompt: "Do it.", repository: null, key: "card-1" };
      yield* startForOwner({ parent: SHELLS[COORD]!, ...idea });
      yield* startForOwner({ parent: SHELLS[NO_BRANCH]!, ...idea });
      // The engine takes one command of a name, whichever chat it is for: no second sub-session.
      const [first, second] = seen.commands;
      assert.strictEqual(first, second);
    }),
  );

  it.effect("the owner's Start delegates outside a turn, once per card", () =>
    Effect.gen(function* () {
      const { seen, startForOwner } = yield* makeCcd({ status: "", merged: true });
      const child = yield* startForOwner({
        parent: SHELLS[COORD]!,
        title: "Speed up the seller list",
        prompt: "Load the list page by page.",
        repository: null,
        key: "card-1",
      });
      assert.strictEqual(child, "thread-new-child");
      assert.deepStrictEqual(seen.delegated, [
        {
          input: {
            task: "Load the list page by page.",
            title: "Speed up the seller list",
            isolation: "worktree",
            mode: "async",
            clientRequestId: "card-1",
          },
          worktree: { branch: undefined, baseRef: undefined, byOwner: true },
        },
      ]);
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
      // A sent message works the receiver's board unit again.
      assert.deepStrictEqual(seen.board, [
        `resumed ${CHILD_A}`,
        `resumed ${COORD}`,
        `resumed ${CHILD_A}`,
      ]);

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
          [ASKING, "needs_input", COORD],
          [IN_MY_FOLDER, "idle", COORD],
        ],
      );
      const own = yield* call("mgmt", "get_session", { session_id: "self" }, CHILD_B);
      assert.strictEqual(own.branch, "feature/JKLM-595-2-u1");
      const events = yield* call("mgmt", "list_events", { session_id: CHILD_A });
      assert.strictEqual(events.transcript, "[error] Cut: Limit\n\n[agent] Brief\n\n[agent] Done.");
      assert.strictEqual(events.before_uuid, "5");
    }),
  );

  it.effect("archive_session removes a clean merged worktree and keeps the branch", () =>
    Effect.gen(function* () {
      const { call, seen } = yield* makeCcd({ status: "!! node_modules/\n", merged: true });
      const result = yield* call("mgmt", "archive_session", { session_id: CHILD_A });
      // Ignored build output alone does not keep it.
      assert.strictEqual(result.worktree, "removed");
      assert.deepStrictEqual(
        seen.dispatched.map(({ type, threadId }) => ({ type, threadId })),
        [{ type: "thread.archive", threadId: CHILD_A }],
      );
      assert.deepStrictEqual(seen.removed, ["/wt/a"]);
      // The coordinator reads the result here: the watch of the archive leaves this chat alone.
      assert.deepStrictEqual(seen.claimed, [`${CHILD_A} before 1`]);
      // The coordinator's branch is read from git in its folder, not from its stale shell.
      assert.include(seen.git, "/repo rev-parse --abbrev-ref HEAD");
      assert.include(
        seen.git,
        "/wt/a status --porcelain --untracked-files=normal --ignored=matching",
      );
      assert.include(
        seen.git,
        "/wt/a merge-base --is-ancestor HEAD refs/heads/feature/JKLM-595-2-renamed",
      );
      assert.deepStrictEqual(seen.board, [`archived ${CHILD_A}`]);
      assert.isFalse(seen.git.some((line) => line.includes("branch -d") || line.includes("-D")));
    }),
  );

  it.effect("archive_session lets tool caches go with a worktree, and no other dotfile", () =>
    Effect.gen(function* () {
      const caches = "!! .phpunit.result.cache\n!! packages/a/.playwright-mcp/\n";
      for (const [status, worktree] of [
        [caches, "removed"],
        [`${caches}!! .env.testing\n`, "kept"],
      ] as const) {
        const { call } = yield* makeCcd({ status, merged: true });
        const result = yield* call("mgmt", "archive_session", { session_id: CHILD_A });
        assert.strictEqual(result.worktree, worktree);
        if (worktree === "kept") {
          assert.strictEqual(
            result.note,
            "Its worktree at /wt/a was kept: ignored files: .env.testing.",
          );
        }
      }
    }),
  );

  it.effect("archive_session tidies the whole folder of a session with a ticket's copy", () =>
    Effect.gen(function* () {
      const several = { status: " M ignored here\n", merged: false, several: ["api"] };
      for (const [git, worktree, note] of [
        [several, "removed", "Its worktree was removed; its branch feature/JKLM-595-2-u2 is kept."],
        [
          { ...several, kept: ["api has changes that are not committed", "it has files"] },
          "kept",
          "Its folder at /wt/a was kept: api has changes that are not committed; it has files.",
        ],
        [
          { ...several, kept: [] },
          "kept",
          "Its folder at /wt/a was kept: another chat works in it, or it is gone already.",
        ],
      ] as const) {
        const { call, seen } = yield* makeCcd(git);
        const result = yield* call("mgmt", "archive_session", { session_id: CHILD_A });
        assert.deepStrictEqual([result.worktree, result.note], [worktree, note]);
        assert.isTrue(result.archived);
        assert.deepStrictEqual(seen.removed, [`folder of ${CHILD_A}`]);
        assert.deepStrictEqual(seen.board, [`archived ${CHILD_A}`]);
      }
      const { call } = yield* makeCcd(several);
      const unnamed = yield* call(
        "mgmt",
        "archive_session",
        { session_id: CHILD_NO_BRANCH },
        NO_BRANCH,
      );
      assert.strictEqual(unnamed.note, "Its worktree was removed.");
    }),
  );

  it.effect("archive_session keeps a dirty or unmerged worktree and refuses a working one", () =>
    Effect.gen(function* () {
      for (const git of [
        { status: " M src/a.ts\n", merged: true },
        { status: "?? new.ts\n", merged: true },
        { status: "", merged: false },
        { status: "!! node_modules/\n!! .env.local\n", merged: true },
        // The coordinator's folder is on a detached HEAD: its branch is unknown.
        { status: "", merged: true, head: "HEAD" },
      ]) {
        const { call, seen } = yield* makeCcd(git);
        const result = yield* call("mgmt", "archive_session", { session_id: CHILD_A });
        assert.strictEqual(result.worktree, "kept", JSON.stringify(git));
        assert.isTrue(result.archived);
        assert.deepStrictEqual(seen.removed, []);
      }
      const { call, seen } = yield* makeCcd({ status: "", merged: true });
      assert.isNotNull(refusal(yield* call("mgmt", "archive_session", { session_id: CHILD_B })));
      // One waiting for an answer is not idle either.
      assert.include(
        refusal(yield* call("mgmt", "archive_session", { session_id: ASKING })),
        "waiting for an answer",
      );
      // One working in the coordinator's own folder (through a symlink, here) is archived; the
      // folder stays.
      const mine = yield* call("mgmt", "archive_session", { session_id: IN_MY_FOLDER });
      assert.strictEqual(mine.worktree, "kept");
      assert.include(String(mine.note), "it is your folder");
      assert.deepStrictEqual(seen.removed, []);
      // A child archives no parent or sibling.
      assert.isNotNull(
        refusal(yield* call("mgmt", "archive_session", { session_id: "parent" }, CHILD_B)),
      );
      // Only the session in the coordinator's folder was archived.
      assert.deepStrictEqual(
        seen.dispatched.map(({ threadId }) => threadId),
        [IN_MY_FOLDER],
      );
    }),
  );
});

describe("ccd_turn", () => {
  it.effect("wrap_up asks nothing in which the owner would not see all of it", () =>
    Effect.gen(function* () {
      const { call } = yield* makeCcd({ status: "", merged: true });
      const hidden = "smoke-pass 3f9a2c1d";
      for (const over of [
        { ask: `Tidy the changelog? ${hidden}` },
        { actions: [{ label: `Yes ${hidden}` }] },
      ]) {
        const refused = yield* call("turn", "wrap_up", { recap: "Done.", ask: "Go on?", ...over });
        assert.include(JSON.stringify(refused), "test_record.py question", JSON.stringify(over));
      }
    }),
  );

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
      let own = true;
      const dispose = () =>
        CcdHandlers.disposeWorktree({
          run,
          remove,
          worktreePath: worktree,
          own: () => Effect.succeed(own),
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
      own = false;
      assert.deepStrictEqual(yield* dispose(), {
        worktree: "kept",
        note: `What is at ${worktree} is not the worktree that was made there, so it was kept.`,
      });
      own = true;
      assert.strictEqual((yield* dispose()).worktree, "removed");
      assert.isFalse(NodeFS.existsSync(worktree));
      assert.include(git(repo, "branch", "--list", "unit"), "unit");
      NodeFS.rmSync(root, { recursive: true, force: true });
    }),
  );

  it.effect("on a real repository: an own .env keeps the worktree wherever it lies", () =>
    Effect.gen(function* () {
      const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ccd-")));
      const repo = NodePath.join(root, "repo");
      const worktree = NodePath.join(root, "wt");
      NodeFS.mkdirSync(repo);
      const as = ["-c", "user.email=t@t", "-c", "user.name=t"];
      git(repo, "init", "-q", "-b", "main");
      NodeFS.writeFileSync(NodePath.join(repo, ".gitignore"), ".env\n/vendor\n");
      git(repo, "add", ".gitignore");
      git(repo, ...as, "commit", "-q", "-m", "a");
      git(repo, "worktree", "add", "-q", "-b", "unit", worktree);
      let broken: GitCommandError | null = null;
      const removed: Array<string> = [];
      const dispose = CcdHandlers.disposeWorktree({
        run: (cwd, args) =>
          Effect.suspend(() => {
            if (broken !== null) return Effect.fail(broken);
            const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
            return Effect.succeed({ exitCode: result.status ?? 1, stdout: result.stdout });
          }),
        remove: (_cwd, path) => Effect.sync(() => void removed.push(path)),
        worktreePath: worktree,
        own: () => Effect.succeed(true),
        branch: "unit",
        parentBranch: "main",
      });
      const write = (file: string) => {
        NodeFS.mkdirSync(NodePath.dirname(NodePath.join(worktree, file)), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(worktree, file), "x");
      };
      // Build output is never a reason, whatever lies in it.
      write("vendor/package/.env");
      // In a folder that holds only ignored files; in the root; and with untracked files hidden.
      for (const [file, setting] of [
        ["docker/local/.env", "normal"],
        [".env", "normal"],
        [".env", "no"],
      ] as const) {
        write(file);
        git(repo, "config", "status.showUntrackedFiles", setting);
        const { worktree: became, note } = yield* dispose;
        assert.deepStrictEqual(
          [became, note],
          ["kept", `Its worktree at ${worktree} was kept: ignored files: ${file}.`],
        );
        NodeFS.rmSync(NodePath.join(worktree, file));
      }
      // Claude Code's sandbox makes this in every repository an agent writes in, also where a rule
      // names the whole folder. An own file beside it still keeps the worktree.
      const rules = NodePath.join(repo, ".git", "info", "exclude");
      const local = ".claude/settings.local.json";
      NodeFS.mkdirSync(NodePath.join(worktree, ".claude", ".cc-writes"), { recursive: true });
      for (const [rule, named] of [
        [`**/.claude/.cc-writes/\n${local}\n`, local],
        [".claude/\n", ".claude"],
      ] as const) {
        NodeFS.writeFileSync(rules, rule);
        write(local);
        assert.strictEqual(
          (yield* dispose).note,
          `Its worktree at ${worktree} was kept: ignored files: ${named}.`,
        );
        NodeFS.rmSync(NodePath.join(worktree, local));
        assert.strictEqual((yield* dispose).worktree, "removed");
        assert.deepStrictEqual(removed.splice(0), [worktree]);
      }
      // Every reason is said, the commits that would be lost first.
      write("b.txt");
      git(worktree, "add", "b.txt");
      git(worktree, ...as, "commit", "-q", "-m", "b");
      write("draft.txt");
      write(".env");
      assert.strictEqual(
        (yield* dispose).note,
        `What its worktree at ${worktree} has checked out is not merged into main, so it was kept. ` +
          `Its worktree at ${worktree} has changes that are not committed, so it was kept. ` +
          `Its worktree at ${worktree} was kept: ignored files: .env.`,
      );
      for (const file of ["draft.txt", ".env"]) NodeFS.rmSync(NodePath.join(worktree, file));
      git(repo, "merge", "-q", "--ff-only", "unit");
      // An answer git's driver cut off or gave up on never lets a worktree go.
      broken = new GitCommandError({
        operation: "t",
        command: "git",
        cwd: worktree,
        detail: "Git output exceeded 1000000 bytes and was truncated.",
      });
      assert.strictEqual(
        (yield* dispose).note,
        `Its worktree at ${worktree} could not be read, so it was kept.`,
      );
      assert.deepStrictEqual(removed, []);
      broken = null;
      assert.strictEqual((yield* dispose).worktree, "removed");
      assert.deepStrictEqual(removed, [worktree]);
      NodeFS.rmSync(root, { recursive: true, force: true });
    }),
  );

  it.effect(
    "on a real repository: judges what is checked out, ignored files, the live branch",
    () =>
      Effect.gen(function* () {
        const root = NodeFS.realpathSync(
          NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ccd-")),
        );
        const repo = NodePath.join(root, "repo");
        NodeFS.mkdirSync(repo);
        const commit = (cwd: string, message: string) =>
          git(
            cwd,
            "-c",
            "user.email=t@t",
            "-c",
            "user.name=t",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            message,
          );
        git(repo, "init", "-q", "-b", "main");
        NodeFS.writeFileSync(NodePath.join(repo, ".gitignore"), "node_modules/\n.env\n.DS_Store\n");
        git(repo, "add", ".gitignore");
        commit(repo, "a");
        const worktree = NodePath.join(root, "wt");
        git(repo, "worktree", "add", "-q", "-b", "unit", worktree);
        const run: CcdHandlers.GitRun = (cwd, args) =>
          Effect.sync(() => {
            const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
            return { exitCode: result.status ?? 1, stdout: result.stdout };
          });
        const dispose = (parentBranch: string | null) =>
          CcdHandlers.disposeWorktree({
            run,
            remove: (cwd, path) => Effect.sync(() => void git(cwd, "worktree", "remove", path)),
            worktreePath: worktree,
            own: () => Effect.succeed(true),
            branch: "unit",
            parentBranch,
          });

        // The recorded branch is merged, but the worktree switched to unmerged work.
        git(worktree, "switch", "-q", "-c", "other");
        commit(worktree, "other work");
        assert.strictEqual((yield* dispose("main")).worktree, "kept");
        // Detached on that unmerged commit: still kept.
        git(worktree, "switch", "-q", "--detach");
        assert.strictEqual((yield* dispose("main")).worktree, "kept");
        git(worktree, "switch", "-q", "unit");
        // An ignored dotfile such as .env lives only in the worktree: kept, and the note says why.
        NodeFS.writeFileSync(NodePath.join(worktree, ".env"), "SECRET=x");
        const withEnv = yield* dispose("main");
        assert.strictEqual(withEnv.worktree, "kept");
        assert.include(withEnv.note, "ignored files: .env");
        assert.notInclude(withEnv.note, "not committed");
        NodeFS.rmSync(NodePath.join(worktree, ".env"));
        // Build output and .DS_Store alone do not keep it.
        NodeFS.mkdirSync(NodePath.join(worktree, "node_modules", "pkg"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(worktree, "node_modules", "pkg", "index.js"), "x");
        NodeFS.writeFileSync(NodePath.join(worktree, ".DS_Store"), "x");

        // The coordinator's branch is the one checked out now; detached reads as unknown.
        assert.strictEqual(yield* CcdHandlers.checkedOutBranch(run, repo), "main");
        git(repo, "switch", "-q", "--detach");
        assert.isNull(yield* CcdHandlers.checkedOutBranch(run, repo));
        git(repo, "switch", "-q", "main");
        assert.strictEqual((yield* dispose("main")).worktree, "removed");

        // start_session's branch names, as git itself judges them.
        const refusalOf = (branch: string, source?: string) =>
          CcdHandlers.branchRefusal(run, repo, { branch, source });
        assert.isNotNull(yield* refusalOf("a..b"));
        assert.isNotNull(yield* refusalOf("unit"));
        assert.isNull(yield* refusalOf("unit", "unit"));
        assert.isNull(yield* refusalOf("feature/new-unit", "main"));
        // Without the caller's folder no name can be checked, so none is taken.
        assert.include(
          yield* CcdHandlers.branchRefusal(run, undefined, {
            branch: "feature/x",
            source: undefined,
          }),
          "could not be read",
        );
        assert.isNotNull(
          yield* CcdHandlers.branchRefusal(run, undefined, { branch: undefined, source: "main" }),
        );
        assert.isNull(
          yield* CcdHandlers.branchRefusal(run, undefined, {
            branch: undefined,
            source: undefined,
          }),
        );
        NodeFS.rmSync(root, { recursive: true, force: true });
      }),
  );
});
